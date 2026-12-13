import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cardLabel } from '../engine/cards.ts';
import { spotLabel, type ChartRevision } from '../engine/charts.ts';
import { randomSeed } from '../engine/drill.ts';
import { BUILT_IN_PRESETS } from '../engine/hand.ts';
import { parseBigBlinds } from '../engine/money.ts';
import type { ProfileRevision } from '../engine/opponents.ts';
import { preflopOrder } from '../engine/positions.ts';
import { reviewPracticeDecision } from '../engine/practiceReview.ts';
import { replayHand } from '../engine/replay.ts';
import { outcomeSummary } from '../engine/showdown.ts';
import {
  advance, chartSpotConfig, createSimulation, freshDealConfig, handDecisionConfig, heroAct, OPPONENT_LABEL, RANDOM_STACK_BB,
  randomDealConfig, type SimConfig, type Simulation,
} from '../engine/sim.ts';
import { OPPONENT_TYPES, type GameSettings, type HandAction, type HandRecord, type OpponentType, type PracticeOpponentCards, type RandomOpponentChoice } from '../engine/types.ts';
import { api } from './api.ts';
import { navigate } from './App.tsx';
import { Table } from './components/Table.tsx';
import { HeroActions } from './components/HeroActions.tsx';
import { PracticeFeedback } from './components/PracticeFeedback.tsx';
import { fmtFor } from './format.ts';
import { useHandPresentation } from './useHandPresentation.ts';

type Profiles = Record<OpponentType, ProfileRevision>;
type Game = GameSettings['game']['type'];
type OpponentChoice = RandomOpponentChoice | 'recorded';
type Start =
  | { kind: 'fresh' }
  | { kind: 'chart'; chart: ChartRevision }
  | { kind: 'hand'; source: HandRecord; actionIndex: number };

interface Running {
  sim: Simulation;
  done: boolean;
  firstStep: number;
}

function hashParams(): URLSearchParams {
  return new URLSearchParams(location.hash.split('?')[1] ?? '');
}

const typeChoice = (t: OpponentChoice) => t === 'recorded' ? 'As recorded for each seat' : t === 'mixed' ? 'Random mix' : `All ${OPPONENT_LABEL[t]}`;

export function PlayPage() {
  const params = useMemo(hashParams, []);
  const [profiles, setProfiles] = useState<Profiles | null>(null);
  const [charts, setCharts] = useState<ChartRevision[]>([]);
  const [usePreflopCharts, setUsePreflopCharts] = useState(true);
  const [start, setStart] = useState<Start | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Fresh-deal settings
  const [gameType, setGameType] = useState<Game>('cash');
  const [randomMode, setRandomMode] = useState<Game | null>(() => {
    const mode = params.get('random');
    return mode === 'cash' || mode === 'tournament' ? mode : null;
  });
  const [tableSize, setTableSize] = useState(6);
  const [heroPosition, setHeroPosition] = useState('BTN');
  const [stackText, setStackText] = useState('100');
  const [opponents, setOpponents] = useState<OpponentType | 'recorded'>(() => {
    const t = params.get('type');
    return OPPONENT_TYPES.includes(t as OpponentType) ? (t as OpponentType) : params.get('hand') ? 'recorded' : 'unknown';
  });
  const [randomOpponents, setRandomOpponents] = useState<RandomOpponentChoice>(() => {
    const type = params.get('type') as OpponentType;
    return OPPONENT_TYPES.includes(type) ? type : 'mixed';
  });
  const [opponentCards, setOpponentCards] = useState<PracticeOpponentCards>(() => params.get('cards') === 'shown' ? 'shown' : 'sampled');
  const [running, setRunning] = useState<Running | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [saved, setSaved] = useState<{ id: string; error?: string } | null>(null);
  const randomGame = start?.kind === 'fresh' ? randomMode : null;
  const selectedOpponents = randomGame ? randomOpponents : opponents;
  const currentHand = running?.sim.hand;
  const replay = useMemo(() => {
    const hand = running?.sim.hand;
    return hand ? replayHand(hand, fmtFor(hand.settings)) : null;
  }, [running]);
  const { frame, step, caughtUp } = useHandPresentation(currentHand?.id, replay?.frames, running?.firstStep);

  function chooseOpponents(type: OpponentChoice) {
    if (randomGame && type !== 'recorded') setRandomOpponents(type);
    else if (type !== 'mixed') setOpponents(type);
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [list, references] = await Promise.all([api.listProfiles(), api.listCharts()]);
        const handId = params.get('hand');
        const chartId = params.get('chart');
        let s: Start = { kind: 'fresh' };
        if (handId) {
          const { hand } = await api.getHand(handId);
          s = { kind: 'hand', source: hand, actionIndex: Number(params.get('action') ?? hand.decisionPoint ?? 0) };
        } else if (chartId) {
          s = { kind: 'chart', chart: await api.getChart(chartId) };
        }
        if (cancelled) return;
        setProfiles(Object.fromEntries(list.map((p) => [p.profile.id, p])) as Profiles);
        setCharts(references);
        setStart(s);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [params]);

  // Leaving mid-hand loses it, so ask first.
  useEffect(() => {
    if (!running || running.done) return;
    const url = location.href;
    const leave = (event: Event) => {
      if (location.href === url) return;
      if (!confirm('Leave this hand? It has not been saved.')) {
        event.preventDefault();
        history.replaceState(null, '', url);
      }
    };
    window.addEventListener('poker-route-change', leave);
    return () => window.removeEventListener('poker-route-change', leave);
  }, [running]);

  const configFor = (s: Start, p: Profiles, type: OpponentChoice, seed: number): { config: SimConfig; notes: string[] } => {
    const common = { id: crypto.randomUUID(), seed, profiles: p, defaultType: type === 'recorded' || type === 'mixed' ? 'unknown' as const : type };
    if (s.kind === 'hand') {
      const types = type === 'recorded' ? undefined : Object.fromEntries(s.source.seats.map((x) => [String(x.seat), common.defaultType]));
      return handDecisionConfig({ ...common, types, source: s.source, actionIndex: s.actionIndex, opponentCards });
    }
    if (s.kind === 'chart') {
      return { config: chartSpotConfig({ ...common, spot: s.chart.chart.spot, chartId: s.chart.chart.id, chartRevision: s.chart.revision, label: s.chart.chart.name }), notes: [] };
    }
    if (randomGame) {
      return { config: randomDealConfig({ ...common, gameType: randomGame, opponents: type === 'recorded' ? 'mixed' : type }), notes: [] };
    }
    const stack = parseBigBlinds(stackText);
    if (!stack.ok || stack.units <= 0) throw new Error('Enter a starting stack in BB');
    const settings = { ...BUILT_IN_PRESETS.find((x) => x.settings.game.type === gameType)!.settings, tableSize };
    return { config: freshDealConfig({ ...common, settings, heroPosition, stack: stack.units }), notes: [] };
  };

  const begin = (type: OpponentChoice) => {
    if (!profiles || !start) return;
    try {
      const { config, notes: setupNotes } = configFor(start, profiles, type, randomSeed());
      const sim = createSimulation({ ...config, preflopCharts: usePreflopCharts ? charts : undefined });
      const firstStep = config.prior.length ? replayHand(sim.hand).frames.length - 1 : 0;
      const status = advance(sim, profiles);
      const label = new Set(Object.values(config.types)).size === 1 ? ` vs ${OPPONENT_LABEL[Object.values(config.types)[0]]}` : ' vs mixed types';
      sim.hand.label = `${config.label}${label}`;
      setNotes([...setupNotes, ...sim.notes]);
      setSaved(null);
      setError(null);
      setRunning({ sim, done: status.kind === 'done', firstStep });
      chooseOpponents(type);
      if (status.kind === 'done') void save(sim.hand, [...setupNotes, ...sim.notes]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  /** Saves the practice hand, keeping the notes on how hidden cards were chosen. */
  const save = async (hand: HandRecord, dealNotes: string[]) => {
    try {
      const res = await api.saveHand({ ...hand, notes: [hand.notes, ...dealNotes].filter(Boolean).join('\n') });
      setSaved({ id: res.hand.id });
    } catch (e) {
      setSaved({ id: hand.id, error: e instanceof Error ? e.message : String(e) });
    }
  };
  const act = (action: HandAction): string | null => {
    if (!running || running.done || !profiles) return 'The hand is over';
    const { hand } = running.sim;
    const review = reviewPracticeDecision(hand, replayHand(hand), action, { charts, profiles, startingChart: start?.kind === 'chart' ? start.chart : undefined });
    const res = heroAct(running.sim, action, profiles);
    if ('error' in res) return res.error;
    if (review) (hand.decisionReviews ??= []).push(review);
    const done = res.kind === 'done';
    setRunning({ ...running, done });
    if (done) void save(running.sim.hand, notes);
    return null;
  };

  if (!profiles || !start) return error ? <div className="alert error">{error}</div> : <p>Loading…</p>;

  if (!running || !replay || !frame) {
    const order = preflopOrder(tableSize);
    const choices: OpponentChoice[] = randomGame ? ['mixed', ...OPPONENT_TYPES] : start.kind === 'hand' ? ['recorded', ...OPPONENT_TYPES] : OPPONENT_TYPES;
    return (
      <div>
        <div className="toolbar"><h1>Play a hand</h1></div>
        <section className="panel">
          <h2>Starting point</h2>
          {start.kind === 'fresh' && (
            <label className="inline">Mode
              <select value={randomMode ?? 'custom'} onChange={(e) => setRandomMode(e.target.value === 'custom' ? null : e.target.value as Game)}>
                <option value="custom">Custom table</option>
                <option value="cash">Random Cash</option>
                <option value="tournament">Random Tournament</option>
              </select>
            </label>
          )}
          {randomGame && <p>Each deal picks 2–6 players, your position, and individual stacks of {RANDOM_STACK_BB[randomGame].join('–')} BB.</p>}
          {start.kind === 'fresh' && !randomGame && (
            <div className="form-grid">
              <label>Game
                <select value={gameType} onChange={(e) => { const g = e.target.value as Game; setGameType(g); setStackText(g === 'cash' ? '100' : '25'); }}>
                  <option value="cash">Cash</option><option value="tournament">Tournament</option>
                </select>
              </label>
              <label>Players
                <select value={tableSize} onChange={(e) => { const n = Number(e.target.value); setTableSize(n); setHeroPosition(preflopOrder(n).at(-3) ?? preflopOrder(n)[0]); }}>
                  {[2, 3, 4, 5, 6, 7, 8, 9].map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
              </label>
              <label>Your position
                <select value={heroPosition} onChange={(e) => setHeroPosition(e.target.value)}>
                  {order.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </label>
              <label>Everyone's stack (BB)<input value={stackText} onChange={(e) => setStackText(e.target.value)} /></label>
            </div>
          )}
          {start.kind === 'chart' && <p>{spotLabel(start.chart.chart.spot)}. Play starts at the chart’s decision with your cards dealt at random.</p>}
          {start.kind === 'hand' && (() => {
            const shown = Object.entries(start.source.holeCards).filter(([seat, cards]) => Number(seat) !== start.source.heroSeat && cards.some((card) => card !== null)).length;
            return <>
              <p>
                From <a href={`#/hand/${start.source.id}`}>{start.source.label || 'a logged hand'}</a>, at action {start.actionIndex + 1}. Everything before
                that stays as recorded, including your cards and the board so far. The rest of the board is dealt again each time.
              </p>
              <div className="row wrap" role="radiogroup" aria-label="Opponent cards">
                <label className="inline"><input type="radio" name="opponent-cards" checked={opponentCards === 'sampled'} onChange={() => setOpponentCards('sampled')} />
                  {' '}Draw new opponent cards from their ranges</label>
                <label className="inline"><input type="radio" name="opponent-cards" checked={opponentCards === 'shown'} disabled={shown === 0} onChange={() => setOpponentCards('shown')} />
                  {' '}Keep the cards they showed{shown === 0 ? ' (none recorded)' : ''}</label>
              </div>
              <p className="muted small">New cards follow each opponent&apos;s recorded actions under its assumed type, so you don&apos;t replay against a hand you already know.
                {opponentCards === 'shown' && shown > 0 ? ' Opponents whose cards were not recorded still get cards drawn from their ranges.' : ''}</p>
            </>;
          })()}
          {start.kind === 'fresh' && (
            <p className="muted small">Or start from a <a href="#/charts">chart spot</a> or a logged hand's decision (use "Practice from here" in a replay).</p>
          )}
        </section>
        <section className="panel">
          <h2>Opponents</h2>
          <div className="row wrap" role="radiogroup" aria-label="Opponent types">
            {choices.map((t) => (
              <label key={t} className="inline"><input type="radio" name="opponent-types" checked={selectedOpponents === t} onChange={() => chooseOpponents(t)} /> {typeChoice(t)}</label>
            ))}
          </div>
          <label className="inline">
            <input type="checkbox" checked={usePreflopCharts} onChange={(e) => setUsePreflopCharts(e.target.checked)} />
            Use preflop charts
          </label>
          <details className="compact-details">
            <summary>About these opponents</summary>
            <p className="muted small">Opponents use matching charts in heads-up games and tournaments with up to seven players. Three- to five-player tournaments can use six-max references. The selected profile handles other spots and postflop.</p>
            <ul className="muted small">
              {OPPONENT_TYPES.map((t) => <li key={t}><strong>{OPPONENT_LABEL[t]}</strong> (rev {profiles[t].revision}): {profiles[t].profile.description}</li>)}
            </ul>
            <p className="small"><a href="#/opponents">View or edit their assumptions</a></p>
          </details>
          <div className="row wrap"><button type="button" className="primary" onClick={() => begin(selectedOpponents)}>Deal</button></div>
          {error && <div className="alert error">{error}</div>}
        </section>
      </div>
    );
  }

  const { sim, done } = running;
  const hand = sim.hand;
  const fmt = fmtFor(hand.settings);
  const settled = done && caughtUp;
  const outcome = replay.outcome;
  const reveal = settled && outcome?.kind === 'showdown';
  const heroNet = outcome?.net?.[hand.heroSeat] ?? null;
  const origin = hand.origin.kind === 'simulated' ? hand.origin : null;
  const chartActions = new Map(origin?.opponentChartActions?.map((entry) => [entry.actionIndex, entry]));
  const heroStartStack = hand.seats.find(({ seat }) => seat === hand.heroSeat)?.stack;
  const reviews = hand.decisionReviews ?? [];

  return (
    <div className="play">
      <div className="toolbar">
        <h1>{hand.label}</h1>
        <span className="spacer" />
        {!done && caughtUp && <button type="button" onClick={() => { if (confirm('Stop here and save the hand as it stands?')) { setRunning({ ...running, done: true }); void save(hand, notes); } }}>Stop and save</button>}
      </div>
      {randomGame && heroStartStack != null && (
        <p className="muted">{hand.settings.tableSize} players · Hero {replay.positions[hand.heroSeat]} · {fmt(heroStartStack)} starting stack</p>
      )}
      <div className="replay-grid">
        <div>
          <Table state={frame.state} settings={hand.settings} buttonSeat={hand.buttonSeat} deadButton={hand.vacantPositions?.deadButton} heroSeat={hand.heroSeat} board={hand.board} boardVisible={frame.boardVisible}
            holeCards={hand.holeCards} revealOpponents={reveal} pots={frame.pots} potTotal={frame.potTotal}
            motion={{ id: hand.id, step }} awards={settled ? outcome?.won : null} />
          <section className="panel">
            <h2>Opponents</h2>
            <ul className="opponent-list">
              {origin?.opponents.map((o) => (
                <li key={o.seat}>
                  <strong>{replay.positions[o.seat]}</strong> {OPPONENT_LABEL[o.type]}
                  {randomGame && <> · {fmt(hand.seats[o.seat - 1].stack!)} starting stack</>}
                  {' '}<span className="muted">(assumptions rev {o.profileRevision})</span>
                </li>
              ))}
            </ul>
            {notes.length > 0 && <ul className="muted small">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          </section>
        </div>
        <div>
          {caughtUp && !done && replay.next && <HeroActions hand={hand} replay={replay} legal={replay.next} onAct={act} />}
          {caughtUp && !done && <PracticeFeedback reviews={reviews} latestOnly />}
          {settled && (
            <section className="panel">
              <h2>Result</h2>
              {outcome ? (
                <>
                  <div className={`alert ${heroNet !== null && heroNet > 0 ? 'ok' : heroNet !== null && heroNet < 0 ? 'error' : 'warning'}`}>
                    {outcomeSummary(outcome, replay.positions, fmt)}.
                    {heroNet !== null && <> You {heroNet >= 0 ? 'won' : 'lost'} <strong>{fmt(Math.abs(heroNet))}</strong> on this hand.</>}
                  </div>
                  {outcome.kind === 'showdown' && (
                    <ul>
                      {Object.entries(outcome.hands).map(([seat, v]) => (
                        <li key={seat}>{replay.positions[Number(seat)]}: {(hand.holeCards[seat] ?? []).map((c) => cardLabel(c)).join(' ')} — {v.label}</li>
                      ))}
                    </ul>
                  )}
                </>
              ) : <p>Stopped before the end of the hand.</p>}
              <p className="small">
                {saved === null ? 'Saving…' : saved.error ? <span className="field-error">Not saved: {saved.error}</span> : <>Saved as a practice hand. <a href={`#/hand/${saved.id}`}>Replay it</a></>}
              </p>
              {saved?.error && <button type="button" onClick={() => { setSaved(null); void save(hand, notes); }}>Retry save</button>}
              <div className="row wrap">
                {randomGame ? (
                  <button type="button" className="primary" disabled={saved === null || !!saved.error} onClick={() => begin(randomOpponents)}>
                    Deal another random {randomGame} hand
                  </button>
                ) : (
                  <>
                    <span className="muted">Same spot, new deal vs:</span>
                    {(start.kind === 'hand' ? ['recorded' as const, ...OPPONENT_TYPES] : OPPONENT_TYPES).map((t) => (
                      <button key={t} type="button" disabled={saved === null} onClick={() => begin(t)}>{t === 'recorded' ? 'Recorded types' : OPPONENT_LABEL[t]}</button>
                    ))}
                  </>
                )}
                <button type="button" disabled={saved === null} onClick={() => setRunning(null)}>Change setup</button>
              </div>
            </section>
          )}
          {caughtUp && <PracticeFeedback reviews={done ? reviews : reviews.slice(0, -1)} />}
          <section className="panel">
            <h2>Action</h2>
            <ol className="frame-list">
              {replay.frames.slice(0, step + 1).map((f, i) => {
                const reference = f.actionIndex === null ? undefined : chartActions.get(f.actionIndex);
                return <li key={i} className={`kind-${f.kind}`} aria-current={i === step ? 'step' : undefined}>{f.label} <span className="muted">· pot {fmt(f.potTotal)}
                  {reference && <> · {reference.referenceTableSize ? `${reference.referenceTableSize}-max chart` : 'Chart'} rev {reference.chartRevision}</>}</span></li>;
              })}
            </ol>
          </section>
        </div>
      </div>
    </div>
  );
}
