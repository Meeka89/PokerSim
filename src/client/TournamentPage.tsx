import { useEffect, useMemo, useRef, useState } from 'react';
import { formatBB, formatDollars, parseDollars } from '../engine/money.ts';
import { replayHand } from '../engine/replay.ts';
import { outcomeSummary } from '../engine/showdown.ts';
import { OPPONENT_LABEL } from '../engine/sim.ts';
import {
  fieldMix, MAX_FIELD, presetLevels, STRUCTURE_PRESETS, tournamentConfigProblem, type StructurePreset, type TournamentConfig, type TournamentSummary, type TournamentView,
} from '../engine/tournament.ts';
import { PAID_PERCENT, paidPlaces, standardPayouts } from '../engine/tournamentRegistration.ts';
import { physicalSeatNumbers, TABLE_CAPACITY } from '../engine/tournamentTables.ts';
import { OPPONENT_TYPES, type AnteType, type HandAction } from '../engine/types.ts';
import { api } from './api.ts';
import { navigate } from './App.tsx';
import { HeroActions } from './components/HeroActions.tsx';
import { PracticeFeedback } from './components/PracticeFeedback.tsx';
import { Table } from './components/Table.tsx';
import { fmtFor } from './format.ts';
import { useHandPresentation } from './useHandPresentation.ts';
import { TournamentBankroll } from './components/TournamentBankroll.tsx';
import { TournamentReviewPanel } from './components/TournamentReviewPanel.tsx';
import { TournamentRegistrationPage } from './TournamentRegistrationPage.tsx';

const ordinal = (place: number) => `${place}${place % 100 >= 11 && place % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[place % 10] ?? 'th'}`;
const chipText = (chips: number) => chips.toLocaleString();
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const whole = (text: string) => /^\d+$/.test(text.trim()) ? Number(text) : NaN;
const cents = (text: string) => {
  const parsed = parseDollars(text);
  return parsed.ok ? parsed.units : NaN;
};

const presetName = (preset: StructurePreset, players: string) => `${STRUCTURE_PRESETS[preset].label} · ${players} players`;

function presetDraftLevels(preset: StructurePreset) {
  return presetLevels(preset).map(({ sb, bb, ante, hands, anteType }) => ({ sb: String(sb), bb: String(bb), ante: String(ante), hands: String(hands), anteType }));
}

function defaultDraft(preset: StructurePreset = 'regular') {
  const players = '21';
  return {
    preset, name: presetName(preset, players), players, stack: String(STRUCTURE_PRESETS[preset].stack), buyIn: '2.00',
    opponents: 'mixed' as TournamentConfig['opponents'],
    lateRegistration: true, entry: 'regular' as 'regular' | 'late', lateMin: '5', lateMax: '15', lateLevels: '4',
    /** Fee as a percent of the buy-in, so it scales when the buy-in changes. */
    feePercent: String(DEFAULT_FEE_PERCENT), guarantee: '',
    levels: presetDraftLevels(preset),
  };
}
type Draft = ReturnType<typeof defaultDraft>;

/** A typical online fee for low buy-ins. Editable per event. */
const DEFAULT_FEE_PERCENT = 10;

/** The fee in cents for the draft's buy-in, rounded to the nearest cent, or NaN when either field is invalid. */
function draftFee(draft: Draft): number {
  const buyIn = cents(draft.buyIn);
  const percent = Number(draft.feePercent.trim());
  if (!Number.isSafeInteger(buyIn) || draft.feePercent.trim() === '' || !Number.isFinite(percent) || percent < 0 || percent > 100) return NaN;
  return Math.round(buyIn * percent / 100);
}

/** Each entry's addition to the prize pool, and the guarantee if one is set (NaN when invalid). */
function poolTerms(draft: Draft) {
  const fee = draftFee(draft);
  const guarantee = draft.guarantee.trim() === '' ? null : cents(draft.guarantee);
  return { fee, perEntry: cents(draft.buyIn) - fee, guarantee };
}

const poolFor = (entries: number, perEntry: number, guarantee: number | null) => Math.max(guarantee ?? 0, entries * perEntry);

/** Buy-in breakdown shown beside the buy-in: fee, contribution to the pool and any guarantee. */
function BuyInBreakdown({ draft }: { draft: Draft }) {
  const buyIn = cents(draft.buyIn);
  const { fee, perEntry, guarantee } = poolTerms(draft);
  if (!Number.isSafeInteger(buyIn) || !Number.isSafeInteger(fee)) return <p className="small field-error">Enter a buy-in and a fee from 0% to 100%.</p>;
  if (guarantee !== null && !(Number.isSafeInteger(guarantee) && guarantee > 0)) return <p className="small field-error">Enter a guaranteed prize pool above $0, or leave it empty.</p>;
  const pool = `${formatDollars(Math.max(0, perEntry))} of each ${formatDollars(buyIn)} entry goes to the prize pool and ${formatDollars(fee)} is the fee`;
  const problem = buyIn === 0 ? guarantee === null ? 'A free event needs a guaranteed prize pool.' : null
    : perEntry <= 0 && guarantee === null ? 'The fee takes the whole buy-in, so the prize pool would be $0.' : null;
  return <p className={`small ${problem ? 'field-error' : 'muted'}`}>{buyIn === 0 ? 'Free entry' : pool}{guarantee !== null ? ` · ${formatDollars(guarantee)} guaranteed` : ''}.{problem ? ` ${problem}` : ''}</p>;
}

/** Expected field make-up for the buy-in. Each opponent is drawn independently, so a table can differ. */
function MixSummary({ buyIn }: { buyIn: number }) {
  if (!Number.isSafeInteger(buyIn) || buyIn <= 0) return null;
  const mix = fieldMix(buyIn);
  return <p className="small muted">At {formatDollars(buyIn)}, opponents are drawn as about {mix.rookie}% rookies, {mix.maniac}% maniacs, {mix.unknown}% unknowns and {mix.regular}% regulars.
    Higher buy-ins draw more regulars. Regulars follow the study charts before the flop, unknowns half the time, and rookies and maniacs play their own ranges.</p>;
}

/** One line describing the event the form will start: seating, depth, late registration and what it pays. */
function EventSummary({ draft }: { draft: Draft }) {
  const players = whole(draft.players);
  const stack = whole(draft.stack);
  const firstBB = whole(draft.levels[0]?.bb ?? '');
  const { perEntry, guarantee } = poolTerms(draft);
  if (!Number.isSafeInteger(players) || players < 2 || players > MAX_FIELD || !Number.isSafeInteger(stack) || stack <= 0) {
    return <p className="small muted">Enter 2 to {MAX_FIELD} players and a starting stack.</p>;
  }
  const tables = Math.ceil(players / TABLE_CAPACITY);
  const parts = [
    `${players} players ${tables === 1 ? 'at one table' : `at ${tables} tables`}`,
    `${chipText(stack)} chips${Number.isSafeInteger(firstBB) && firstBB > 0 ? ` (${formatBB(stack, firstBB)})` : ''}`,
  ];
  const fewest = whole(draft.lateMin);
  const most = whole(draft.lateMax);
  if (draft.lateRegistration) {
    const range = Number.isSafeInteger(fewest) && Number.isSafeInteger(most) ? fewest === most ? `${fewest}` : `${fewest}–${most}` : 'some';
    parts.push(`late registration through level ${draft.lateLevels}, ${range} more entries${draft.entry === 'late' ? ', you register late' : ''}`);
  } else parts.push('no late registration');
  // Payouts follow the final field; with late registration this is the opening field's minimum.
  const entries = players - Number(draft.lateRegistration && draft.entry === 'late');
  if (Number.isSafeInteger(perEntry) && poolFor(entries, perEntry, guarantee) > 0) {
    parts.push(`pays ${paidPlaces(entries)}${draft.lateRegistration ? '+' : ''} places from ${formatDollars(poolFor(entries, perEntry, guarantee))}${draft.lateRegistration ? '+' : ''}`);
  }
  return <p className="muted">{parts.join(' · ')}</p>;
}

/** Payouts follow the final field. Shows the opening field and, with late registration, the fewest and most entries. */
function StandardPayoutPreview({ draft }: { draft: Draft }) {
  const players = whole(draft.players);
  const { perEntry, guarantee } = poolTerms(draft);
  if (!Number.isSafeInteger(players) || players < 2 || players > MAX_FIELD) return <p className="small muted">Enter 2 to {MAX_FIELD} players to preview the payouts.</p>;
  if (!Number.isSafeInteger(perEntry) || poolFor(players, perEntry, guarantee) <= 0) return <p className="small muted">Enter a buy-in larger than the fee, or a guarantee, to preview the payouts.</p>;
  // The hero is in the opening field unless they choose to register late; the late rows assume the hero enters.
  const rows: [string, number][] = [['Opening field', players - Number(draft.lateRegistration && draft.entry === 'late')]];
  if (draft.lateRegistration) {
    const fewest = whole(draft.lateMin);
    const most = whole(draft.lateMax);
    if (Number.isSafeInteger(fewest)) rows.push(['Fewest late entries', players + fewest]);
    if (Number.isSafeInteger(most) && most !== fewest) rows.push(['Most late entries', players + most]);
  }
  return <>
    <p className="small muted">
      Paid places follow the field, as in real tournaments: {PAID_PERCENT}% of entries, rounded up, and at least two places
      from 6 entries and three from 9.{draft.lateRegistration ? ' The places and amounts grow with late entries and lock when registration closes.' : ''}{' '}
      Each place’s share falls steeply at the top and flattens toward the minimum cash.
    </p>
    <table className="library">
      <thead><tr><th>Field</th><th>Entries</th><th>Prize pool</th><th>Places paid</th><th>Payouts</th></tr></thead>
      <tbody>{rows.map(([label, entries]) => <tr key={label}><td>{label}</td><td>{entries}</td>
        <td>{formatDollars(poolFor(entries, perEntry, guarantee))}</td><td>{paidPlaces(entries)}</td>
        <td>{standardPayouts(entries, poolFor(entries, perEntry, guarantee)).map((prize, i) => `${ordinal(i + 1)} ${formatDollars(prize)}`).join(' · ')}</td></tr>)}</tbody>
    </table>
  </>;
}

function finishText(finish: NonNullable<TournamentSummary['finish']>) {
  return `${finish.tied > 1 ? 'Tied for ' : ''}${ordinal(finish.place)} · ${formatDollars(finish.prize)} prize`;
}

function statusText(entry: TournamentSummary) {
  if (entry.finish) return finishText(entry.finish);
  if (entry.entryStatus === 'waiting') return 'Watching · registration open';
  if (entry.entryStatus === 'missed') return 'Entry closed';
  if (entry.entryStatus === 'eliminated') return 'Eliminated · registration open';
  return `${entry.remaining} of ${entry.fieldSize} players left`;
}

const RECENT_ROWS = 8;

/** Unfinished events to resume first, then finished ones, newest first, with older rows behind "Show all". */
function SavedTournaments({ list }: { list: TournamentSummary[] }) {
  const [showAll, setShowAll] = useState(false);
  const open = list.filter((entry) => !entry.finish && entry.entryStatus !== 'missed');
  const past = list.filter((entry) => !open.includes(entry));
  const shown = showAll ? past : past.slice(0, RECENT_ROWS);
  const row = (entry: TournamentSummary) => <tr key={entry.id}>
    <th scope="row"><a href={`#/play/tournaments/${entry.id}`}>{entry.name}</a>{entry.randomized && <span className="badge">Random stacks</span>}</th>
    <td>{new Date(entry.createdAt).toLocaleDateString()}</td><td>{entry.completed}</td><td>{formatDollars(entry.buyIn)}</td>
    <td>{statusText(entry)}</td><td>{entry.finish ? formatDollars(entry.finish.prize - entry.buyIn) : '—'}</td>
  </tr>;
  const head = <thead><tr><th>Tournament</th><th>Started</th><th>Hands</th><th>Buy-in</th><th>Status</th><th>Profit</th></tr></thead>;
  return <>
    {!!open.length && <section className="panel">
      <h2>In progress</h2>
      <table className="library">{head}<tbody>{open.map(row)}</tbody></table>
    </section>}
    {!!past.length && <section className="panel">
      <h2>Past tournaments</h2>
      <table className="library">{head}<tbody>{shown.map(row)}</tbody></table>
      {past.length > RECENT_ROWS && <button type="button" className="link-button" onClick={() => setShowAll(!showAll)}>
        {showAll ? 'Show recent only' : `Show all ${past.length}`}
      </button>}
    </section>}
  </>;
}

function TournamentLobby() {
  const [draft, setDraft] = useState(defaultDraft);
  const [randomStacks, setRandomStacks] = useState(false);
  const [list, setList] = useState<TournamentSummary[] | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ id: string; config: string } | null>(null);
  const submitting = useRef(false);
  useEffect(() => {
    let active = true;
    api.listTournaments().then((rows) => { if (active) setList(rows); })
      .catch((err: unknown) => { if (active) setHistoryError(errorText(err)); });
    return () => { active = false; };
  }, []);

  /** Keeps a generated name in step with the preset and field size, and leaves a custom name alone. */
  function changeSetup(change: Partial<Draft>) {
    setDraft((current) => {
      const next = { ...current, ...change };
      if (current.name === presetName(current.preset, current.players)) next.name = presetName(next.preset, next.players);
      return next;
    });
  }

  function choosePreset(preset: StructurePreset) {
    setError('');
    changeSetup({ preset, stack: String(STRUCTURE_PRESETS[preset].stack), levels: presetDraftLevels(preset) });
  }

  function editLevel(index: number, change: Partial<(typeof draft.levels)[number]>) {
    setDraft((current) => ({ ...current, levels: current.levels.map((level, i) => i === index ? { ...level, ...change } : level) }));
  }

  function addLevel() {
    const last = draft.levels.at(-1)!;
    const bb = whole(last.bb);
    if (!Number.isSafeInteger(bb) || bb <= 0) {
      setError('Enter a valid big blind for the last level.');
      return;
    }
    setDraft({ ...draft, levels: [...draft.levels, {
      ...last, sb: last.bb, bb: String(2 * bb), ante: String(2 * (whole(last.ante) || 0)),
    }] });
  }

  async function start(randomizeStacks: boolean) {
    if (submitting.current) return;
    const players = whole(draft.players);
    const stack = whole(draft.stack);
    const buyIn = cents(draft.buyIn);
    if (!Number.isSafeInteger(players) || players < 2 || players > MAX_FIELD) { setError(`Enter 2 to ${MAX_FIELD} players.`); return; }
    if (!Number.isSafeInteger(buyIn) || buyIn < 0) { setError('Enter a buy-in of $0 or more.'); return; }
    const { fee, perEntry, guarantee } = poolTerms(draft);
    if (!Number.isSafeInteger(fee)) { setError('Enter a fee from 0% to 100% of the buy-in.'); return; }
    if (guarantee !== null && !(Number.isSafeInteger(guarantee) && guarantee > 0)) { setError('Enter a guaranteed prize pool above $0, or leave it empty.'); return; }
    // A fixed field pays the standard structure for its size. With registration, payouts follow the final field.
    const standard = standardPayouts(players, poolFor(players, perEntry, guarantee));
    const config: TournamentConfig = {
      name: draft.name.trim(), buyIn, fee, ...(guarantee !== null ? { guarantee } : {}),
      opponents: draft.opponents, ...(draft.opponents === 'mixed' ? { opponentMix: 'buy-in' } : {}),
      stacks: Array<number>(players).fill(stack), payouts: Array.from({ length: players }, (_, i) => standard[i] ?? 0),
      format: STRUCTURE_PRESETS[draft.preset].format,
      ...(randomizeStacks ? { randomizeStacks: true } : {}),
      ...(draft.lateRegistration ? { registration: {
        entry: draft.entry, lateEntries: whole(draft.lateMin), lateEntriesMax: whole(draft.lateMax), lateLevels: whole(draft.lateLevels),
        lateStack: stack, fee, structure: 'standard',
      } } : {}),
      levels: draft.levels.map((level, index) => ({
        sb: whole(level.sb), bb: whole(level.bb), ante: level.anteType === 'none' ? 0 : whole(level.ante),
        anteType: level.anteType, hands: index === draft.levels.length - 1 ? 1 : whole(level.hands),
      })),
    };
    const problem = tournamentConfigProblem(config);
    if (problem) { setError(problem); return; }
    const key = JSON.stringify(config);
    if (pending.current?.config !== key) pending.current = { id: crypto.randomUUID(), config: key };
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const created = await api.startTournament(pending.current.id, config);
      navigate(`/play/tournaments/${created.id}?deal`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="play">
      <div className="toolbar"><h1>Tournaments</h1><span className="spacer" />
        <a href="#/play/tournaments/registration" className="small">MTT registration preview</a>
      </div>
      {historyError && <p className="field-error" role="alert">Could not load saved tournaments. {historyError}</p>}
      {list === null && !historyError && <p>Loading tournaments…</p>}
      {list && <TournamentBankroll entries={list} buyIn={cents(draft.buyIn)} />}
      <form className="panel" onSubmit={(event) => { event.preventDefault(); void start(randomStacks); }} aria-busy={busy}>
        <h2>New tournament</h2>
        <div className="form-grid">
          <label className="wide">Structure<select value={draft.preset} disabled={busy} onChange={(e) => choosePreset(e.target.value as StructurePreset)}>
            {(Object.keys(STRUCTURE_PRESETS) as StructurePreset[]).map((key) => {
              const { label, stack, handsPerLevel } = STRUCTURE_PRESETS[key];
              return <option key={key} value={key}>{label} · {stack / presetLevels(key)[0].bb} BB · {handsPerLevel} hands per level</option>;
            })}
          </select></label>
          <label>Players at the start<input inputMode="numeric" value={draft.players} disabled={busy} onChange={(e) => changeSetup({ players: e.target.value })} /></label>
          <label>Buy-in ($)<input inputMode="decimal" value={draft.buyIn} disabled={busy} onChange={(e) => setDraft({ ...draft, buyIn: e.target.value })} /></label>
          <label>Fee (% of buy-in)<input inputMode="decimal" value={draft.feePercent} disabled={busy} onChange={(e) => setDraft({ ...draft, feePercent: e.target.value })} /></label>
          <label>Guaranteed pool ($, optional)<input inputMode="decimal" value={draft.guarantee} disabled={busy} placeholder="None" onChange={(e) => setDraft({ ...draft, guarantee: e.target.value })} /></label>
          <label>Opponents<select value={draft.opponents} disabled={busy} onChange={(e) => setDraft({ ...draft, opponents: e.target.value as TournamentConfig['opponents'] })}>
            <option value="mixed">Mix for the buy-in</option>
            {OPPONENT_TYPES.map((type) => <option key={type} value={type}>All {OPPONENT_LABEL[type]}</option>)}
          </select></label>
        </div>
        <BuyInBreakdown draft={draft} />
        <EventSummary draft={draft} />
        <div className="row wrap">
          <label className="inline" title="Deals unequal stacks from the same chip total and picks a random opening button.">
            <input type="checkbox" checked={randomStacks} disabled={busy} onChange={(e) => setRandomStacks(e.target.checked)} /> Random stacks
          </label>
          <span className="spacer" />
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Starting…' : 'Start tournament'}</button>
        </div>
        {error && <p role="alert" className="field-error">{error}</p>}
        <details className="advanced">
          <summary>Customize name, stacks, late registration, payouts and blinds</summary>
          <div className="form-grid">
            <label>Tournament name<input maxLength={80} value={draft.name} disabled={busy} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            <label>Starting stack (chips)<input inputMode="numeric" value={draft.stack} disabled={busy} onChange={(e) => setDraft({ ...draft, stack: e.target.value })} /></label>
          </div>
          {draft.opponents === 'mixed' && <MixSummary buyIn={cents(draft.buyIn)} />}
          <h3>Late registration</h3>
          <label className="inline"><input type="checkbox" checked={draft.lateRegistration} disabled={busy}
            onChange={(e) => setDraft({ ...draft, lateRegistration: e.target.checked })} /> Allow late registration</label>
          {draft.lateRegistration && <>
            <div className="form-grid">
              <label className="wide">When to enter<select value={draft.entry} disabled={busy} onChange={(e) => setDraft({ ...draft, entry: e.target.value as Draft['entry'] })}>
                <option value="regular">Register before the first hand</option><option value="late">Watch first and register late</option>
              </select></label>
              <label>Fewest late entries<input inputMode="numeric" value={draft.lateMin} disabled={busy} onChange={(e) => setDraft({ ...draft, lateMin: e.target.value })} /></label>
              <label>Most late entries<input inputMode="numeric" value={draft.lateMax} disabled={busy} onChange={(e) => setDraft({ ...draft, lateMax: e.target.value })} /></label>
              <label>Last late-registration level<input inputMode="numeric" value={draft.lateLevels} disabled={busy} onChange={(e) => setDraft({ ...draft, lateLevels: e.target.value })} /></label>
            </div>
            <p className="small muted">The number of late opponents is drawn from this range when the event starts and stays hidden until they arrive.
              Late entrants get the full starting stack and pay the same buy-in and fee.</p>
          </>}
          <h3>Payouts</h3>
          <StandardPayoutPreview draft={draft} />
          <h3>Blind schedule · {draft.levels.length} {draft.levels.length === 1 ? 'level' : 'levels'}</h3>
          <details>
            <summary>Edit levels</summary>
          <table className="library tournament-levels">
            <thead><tr><th>Level</th><th>Small blind</th><th>Big blind</th><th>Ante type</th><th>Ante</th><th>Completed hands</th><th /></tr></thead>
            <tbody>{draft.levels.map((level, index) => <tr key={index}>
              <th scope="row">{index + 1}</th>
              <td><input aria-label={`Level ${index + 1} small blind`} inputMode="numeric" value={level.sb} disabled={busy} onChange={(e) => editLevel(index, { sb: e.target.value })} /></td>
              <td><input aria-label={`Level ${index + 1} big blind`} inputMode="numeric" value={level.bb} disabled={busy} onChange={(e) => editLevel(index, { bb: e.target.value })} /></td>
              <td><select aria-label={`Level ${index + 1} ante type`} value={level.anteType} disabled={busy}
                onChange={(e) => editLevel(index, { anteType: e.target.value as AnteType })}>
                <option value="bb">Big-blind ante</option><option value="each">Per player</option><option value="none">None</option>
              </select></td>
              <td><input aria-label={`Level ${index + 1} ante`} inputMode="numeric" value={level.anteType === 'none' ? '0' : level.ante}
                disabled={busy || level.anteType === 'none'} onChange={(e) => editLevel(index, { ante: e.target.value })} /></td>
              <td>{index === draft.levels.length - 1 ? 'Until finish' : <input aria-label={`Level ${index + 1} hands`} inputMode="numeric"
                value={level.hands} disabled={busy} onChange={(e) => editLevel(index, { hands: e.target.value })} />}</td>
              <td><button type="button" aria-label={`Remove level ${index + 1}`} disabled={busy || draft.levels.length === 1}
                onClick={() => setDraft({ ...draft, levels: draft.levels.filter((_, i) => i !== index) })}>Remove</button></td>
            </tr>)}</tbody>
          </table>
          <button type="button" disabled={busy} onClick={addLevel}>Add level</button>
          </details>
          <div className="row wrap">
            <button type="button" disabled={busy} onClick={() => { setError(''); setDraft(defaultDraft(draft.preset)); }}>Reset to the preset</button>
          </div>
        </details>
      </form>
      {list && <SavedTournaments list={list} />}
    </div>
  );
}

function RunningTournament({ id }: { id: string }) {
  const [run, setRun] = useState<TournamentView | null>(null);
  const [openingDeal] = useState(() => new URLSearchParams(location.hash.split('?')[1]).has('deal'));
  const [resumedHand, setResumedHand] = useState<string>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const playing = useRef(false);
  useEffect(() => {
    let active = true;
    api.getTournament(id).then((saved) => {
      if (!active) return;
      if (openingDeal) window.history.replaceState(window.history.state, '', `#/play/tournaments/${id}`);
      else setResumedHand(saved.table?.hand.id);
      setRun(saved);
    })
      .catch((err: unknown) => { if (active) setError(errorText(err)); });
    return () => { active = false; };
  }, [id, openingDeal]);

  const hand = run?.table?.hand;
  const replay = useMemo(() => hand ? replayHand(hand, fmtFor(hand.settings)) : null, [hand]);
  const firstStep = hand && hand.id === resumedHand ? (replay?.frames.length ?? 1) - 1 : 0;
  const { frame, step, caughtUp } = useHandPresentation(hand?.id, replay?.frames, firstStep);

  async function update(action: HandAction | null | 'enter' | 'simulate' | 'playout') {
    if (!run || playing.current) return null;
    playing.current = true;
    setBusy(true);
    setError('');
    try {
      setRun(await api.playTournament(id, run.revision, action));
      return null;
    } catch (err) {
      const message = errorText(err);
      setError(message);
      return message;
    } finally {
      playing.current = false;
      setBusy(false);
    }
  }

  async function refresh() {
    setBusy(true);
    try {
      setRun(await api.getTournament(id));
      setError('');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!run) return <div className="play"><a href="#/play/tournaments">← Tournaments</a><p role={error ? 'alert' : 'status'}>{error || 'Loading tournament…'}</p></div>;
  const { table, config, players, field, registration } = run;
  const watching = run.entryStatus === 'waiting' || run.entryStatus === 'missed';
  const registrationOpen = registration?.phase === 'late';
  const settling = !!table?.done && !caughtUp;
  const finish = settling ? null : run.finish;
  const last = run.history.at(-1);
  const history = settling ? run.history.slice(0, -1) : run.history;
  const settled = !!table?.done && caughtUp;
  const level = config.levels[run.level - 1];
  const next = config.levels[run.level];
  const standings = players.filter(({ seat }) => !(watching && seat === 1) && !(settling && table?.fieldStacks && seat > table.fieldStacks.length)).map((player) => {
    const starting = settling ? table?.fieldStacks?.[player.seat - 1] ?? hand?.seats[table?.lineup.indexOf(player.seat) ?? -1]?.stack : null;
    return starting == null || starting === 0 ? player : { ...player, stack: starting, finish: null };
  }).sort((a, b) => b.stack - a.stack || (a.finish?.place ?? 0) - (b.finish?.place ?? 0) || a.seat - b.seat);
  const active = standings.filter((player) => player.stack > 0);
  const remaining = active.length;
  const canDeal = !finish && !run.entryStatus && remaining > 1;
  const canSimulate = registrationOpen && !settling && (watching || run.entryStatus === 'eliminated' || (!canDeal && !finish));
  const heroOut = !!finish || run.entryStatus === 'eliminated' || run.entryStatus === 'missed';
  const canPlayOut = heroOut && !settling && (remaining > 1 || registrationOpen);
  const winner = heroOut && !canPlayOut ? players.find((player) => player.seat !== 1 && player.finish?.place === 1) : undefined;
  const placements = new Map(field?.tables.flatMap((item) => item.seats.flatMap((player, slot) =>
    player === null ? [] : [[player, { table: item.number, seat: slot + 1 }] as const])));
  const heroPlacement = placements.get(1);
  // The hand numbers only the players dealt in; show the physical table seat that "Your seat" and moves use.
  const dealtTable = table?.number === undefined ? undefined : field?.tables.find((item) => item.number === table.number);
  const physicalSeats = dealtTable && table ? physicalSeatNumbers(dealtTable.seats, table.lineup) : null;
  const tableSeat = (seat: number) => physicalSeats?.[seat] ?? seat;
  const total = active.reduce((sum, player) => sum + player.stack, 0);
  const average = active.length ? total / active.length : null;
  const smallest = active.at(-1)?.stack;
  const chartActions = new Map(hand?.origin.kind === 'simulated'
    ? hand.origin.opponentChartActions?.map((entry) => [entry.actionIndex, entry]) : undefined);
  const heroMoves = table?.moves?.filter((move) => move.player === 1) ?? [];
  const heroMoved = heroMoves.at(-1);
  const upcoming = finish || settling ? null : run.nextLevel > run.level
    ? `Next hand · Level ${run.nextLevel} · ${chipText(next.sb)}/${chipText(next.bb)}`
    : run.handsUntilIncrease === null ? 'Final level'
    : `${chipText(next.sb)}/${chipText(next.bb)} in ${run.handsUntilIncrease} ${run.handsUntilIncrease === 1 ? 'hand' : 'hands'}`;
  const heroRank = active.findIndex((player) => player.seat === 1);
  const heroStanding = heroRank < 0 ? null : active[heroRank];
  // Ties share the higher rank, as in the table below.
  const heroPosition = heroStanding ? 1 + active.findIndex((player) => player.stack === heroStanding.stack) : null;
  const leaderboard = <details className="panel" open={!hand || !!finish}>
    <summary>Chip leaderboard{heroStanding && heroPosition !== null && <span className="muted">
      {' · '}you’re {ordinal(heroPosition)} of {remaining} with {formatBB(heroStanding.stack, level.bb)}</span>}</summary>
    {hand && !settled && <p className="small muted">Stacks at the start of the hand</p>}
    <table className="library">
      <thead><tr><th>Rank</th><th>Player</th>{field && <th>Table · Seat</th>}<th>Chips</th><th>Stack in BB</th><th>Finish</th></tr></thead>
      <tbody>{standings.map((player) => {
        const location = player.stack > 0 ? placements.get(player.seat) : undefined;
        return <tr key={player.seat}>
          <td>{player.stack > 0 ? 1 + active.findIndex((entry) => entry.stack === player.stack) : '—'}</td>
          <th scope="row">{player.seat === 1 ? 'You' : `Player ${player.seat} · ${OPPONENT_LABEL[player.type]}`}</th>
          {field && <td>{location ? `${location.table} · ${location.seat}` : player.stack > 0 ? 'Seat pending' : '—'}</td>}
          <td>{chipText(player.stack)}</td><td>{formatBB(player.stack, level.bb)}</td>
          <td>{player.finish ? registrationOpen ? 'Eliminated' : finishText(player.finish) : '—'}</td>
        </tr>;
      })}</tbody>
    </table>
  </details>;

  const moveNotice = heroMoved ? <p role="status">
    {heroMoves[0].reason === 'break' ? `Table ${heroMoves[0].fromTable} broke.` : 'Tables balanced.'}{' '}
    You moved from Table {heroMoves[0].fromTable} · Seat {heroMoves[0].fromSeat} to Table {heroMoved.toTable} · Seat {heroMoved.toSeat}.
    {hand && replay?.positions[hand.heroSeat] === 'BB' && ' You post the big blind this hand.'}
  </p> : table?.number !== undefined && last?.tableNumber !== undefined && last.tableNumber !== table.number
    ? <p role="status">Moved from Table {last.tableNumber} to Table {table.number}.</p> : null;
  const canEnter = watching && registrationOpen;
  const canDealFirst = !hand && canDeal;
  const outText = run.entryStatus === 'eliminated'
    ? 'You’re out. Simulate the remaining registration rounds to confirm your finish and prize, or play out the rest of the field.'
    : run.entryStatus === 'missed' ? 'You didn’t enter this tournament.' : null;
  const showNotices = !!(moveNotice || finish || outText || canEnter || canSimulate || canDealFirst || canPlayOut || winner || error);
  const anteText = level.ante > 0 ? ` · ante ${chipText(level.ante)}${level.anteType === 'bb' ? ' (BB)' : level.anteType === 'each' ? ' each' : ''}` : '';

  return (
    <div className="play">
      <div className="toolbar"><a href="#/play/tournaments">← Tournaments</a><h1>{run.name}</h1>
        {run.randomized && <span className="badge">Random stacks</span>}
      </div>
      <section className="panel" aria-label="Tournament status">
        <div className="status-strip" aria-live="polite">
          <span><span className="strip-label">Level {run.level}</span><strong>{chipText(level.sb)}/{chipText(level.bb)}{anteText}</strong></span>
          {upcoming && <span><span className="strip-label">Next</span>{upcoming}</span>}
          <span><span className="strip-label">Players</span><strong>{remaining} of {run.fieldSize}</strong></span>
          <span><span className="strip-label">Average</span>{average === null ? '—' : formatBB(average, level.bb)}</span>
          {field && heroPlacement && heroStanding && <span><span className="strip-label">Your seat</span>Table {heroPlacement.table} · Seat {heroPlacement.seat}</span>}
          {registration && <span><span className="strip-label">{registrationOpen ? 'Late reg open' : 'Registration closed'}</span>
            {registrationOpen ? `to level ${registration.cutoff} · ` : ''}{formatDollars(registration.prizePool)} pool · {registration.placesPaid} paid</span>}
        </div>
        <details className="compact-details">
          <summary>Event details</summary>
          <div className="facts">
            <div className="fact"><span className="fact-label">Chips in play</span><strong>{chipText(total)}</strong></div>
            <div className="fact"><span className="fact-label">Average stack</span><strong>{average === null ? '—' : `${Number.isInteger(average) ? '' : '≈'}${chipText(Math.round(average))} chips · ${formatBB(average, level.bb)}`}</strong></div>
            <div className="fact"><span className="fact-label">Smallest stack</span><strong>{smallest === undefined ? '—' : `${chipText(smallest)} chips · ${formatBB(smallest, level.bb)}`}</strong></div>
            {field && <div className="fact"><span className="fact-label">Open tables</span><strong>{field.tables.filter((item) => active.some((player) => item.seats.includes(player.seat))).length}</strong></div>}
            {field && <div className="fact"><span className="fact-label">Hands at other tables</span><strong>{field.backgroundHands - (settling ? last?.backgroundTables?.length ?? 0 : 0)}</strong></div>}
            {registration && <>
              <div className="fact"><span className="fact-label">Regular entries</span><strong>{registration.regular}</strong></div>
              <div className="fact"><span className="fact-label">Late entries</span><strong>{registration.late}</strong></div>
              <div className="fact"><span className="fact-label">Total entries</span><strong>{registration.entries}</strong></div>
              <div className="fact"><span className="fact-label">{registrationOpen ? 'Current prize pool' : 'Final prize pool'}</span><strong>{formatDollars(registration.prizePool)}</strong></div>
              <div className="fact"><span className="fact-label">{registrationOpen ? 'Places paid so far' : 'Places paid'}</span><strong>{registration.placesPaid}</strong></div>
            </>}
          </div>
          {registration && <>
            <p className="small muted">{registrationOpen ? `Registration closes after level ${registration.cutoff}. Each entry adds ${formatDollars(registration.perEntry)} to the pool.`
              : 'The entry count and payouts are locked.'}
              {config.registration?.structure === 'standard' && ` ${PAID_PERCENT}% of entries are paid, rounded up${registrationOpen ? ', so more places pay as the field grows' : ''}.`}</p>
            <h3 className="small">{registrationOpen ? 'Projected payouts' : 'Final payouts'}</h3>
            <ol>{registration.payouts.filter((prize) => prize > 0).map((prize, i) => <li key={i}>{formatDollars(prize)}</li>)}</ol>
          </>}
        </details>
      </section>
      {showNotices && <section className="panel">
        {moveNotice}
        {finish && <h2>Tournament result · {finishText(finish)}</h2>}
        {outText && <p>{outText}</p>}
        {(canEnter || canSimulate || canDealFirst) && registration && <div className="row wrap">
          {canEnter && <button type="button" className="primary" disabled={busy} onClick={() => void update('enter')}>Register and play · {formatDollars(run.buyIn)}</button>}
          {canSimulate && <button type="button" disabled={busy} onClick={() => void update('simulate')}>
            Simulate {registration.batchRounds} {registration.batchRounds === 1 ? 'round' : 'rounds'}
          </button>}
          {canDealFirst && <button type="button" className="primary" disabled={busy} onClick={() => void update(null)}>Deal first hand</button>}
        </div>}
        {canDealFirst && !registration && <div className="row wrap">
          <button type="button" className="primary" disabled={busy} onClick={() => void update(null)}>Deal first hand</button>
        </div>}
        {canPlayOut && <div className="row wrap">
          <p>{remaining} {remaining === 1 ? 'player is' : 'players are'} still in{registrationOpen ? ' and registration is open' : ''}. Play out the rest of the field to settle every place and prize.</p>
          <button type="button" disabled={busy} onClick={() => void update('playout')}>{busy ? 'Playing out…' : 'Play out the rest of the field'}</button>
        </div>}
        {winner && <p role="status">Player {winner.seat} · {OPPONENT_LABEL[winner.type]} won the tournament{winner.finish!.prize > 0 ? ` and ${formatDollars(winner.finish!.prize)}` : ''}.</p>}
        {error && <div className="row wrap"><span className="field-error" role="alert">{error}</span>
          <button type="button" disabled={busy} onClick={() => void refresh()}>Reload tournament</button></div>}
      </section>}
      {finish && <TournamentReviewPanel id={id} />}
      {!hand && leaderboard}
      {hand && table && replay && frame && (
        <div className="replay-grid">
          <div>
            <Table state={frame.state} settings={hand.settings} buttonSeat={hand.buttonSeat} deadButton={hand.vacantPositions?.deadButton} heroSeat={hand.heroSeat}
              board={hand.board} boardVisible={frame.boardVisible} holeCards={hand.holeCards}
              revealOpponents={settled && replay.outcome?.kind === 'showdown'} pots={frame.pots} potTotal={frame.potTotal}
              motion={{ id: hand.id, step }} awards={settled ? replay.outcome?.won : null} seatNumber={tableSeat} />
            {leaderboard}
          </div>
          <div>
            {caughtUp && !table.done && replay.next && <HeroActions hand={hand} replay={replay} legal={replay.next} busy={busy} onAct={update} seatNumber={tableSeat} />}
            {settled && <section className="panel">
              <h2>Hand {history.at(-1)?.number} result</h2>
              {replay.outcome && <p>{outcomeSummary(replay.outcome, replay.positions, fmtFor(hand.settings))}.</p>}
              {!!last?.backgroundTables?.length && <p className="muted small">Tables {last.backgroundTables.join(', ')} also completed a hand this round.</p>}
              <div className="row wrap">
                <a href={`#/hand/${hand.id}`}>Replay hand</a>
                {canDeal && <button className="primary" type="button" disabled={busy} onClick={() => void update(null)}>Deal next hand</button>}
              </div>
            </section>}
            {caughtUp && <PracticeFeedback reviews={hand.decisionReviews ?? []} latestOnly={!table.done} />}
            <section className="panel">
              <h2>Action</h2>
              <ol className="frame-list">
                {replay.frames.slice(0, step + 1).map((entry, i) => {
                  const chart = entry.actionIndex === null ? undefined : chartActions.get(entry.actionIndex);
                  return <li key={i} className={`kind-${entry.kind}`} aria-current={i === step ? 'step' : undefined}>{entry.label}
                    <span className="muted"> · pot {formatBB(entry.potTotal, level.bb)}
                      {chart && <> · {chart.referenceTableSize ? `${chart.referenceTableSize}-max chart` : 'Chart'} rev {chart.chartRevision}</>}
                    </span></li>;
                })}
              </ol>
            </section>
          </div>
        </div>
      )}
      {!!history.length && <details className="panel">
        <summary>Tournament hands <span className="muted">· {history.length}</span></summary>
        <table className="library">
          <thead><tr><th>Replay</th>{field && <th>Table</th>}<th>Level</th><th>Your net (chips)</th><th>Eliminated</th>{field && <th>Moves before hand</th>}</tr></thead>
          <tbody>{[...history].reverse().map((entry) => <tr key={entry.id}>
            <td><a href={`#/hand/${entry.id}`}>Hand {entry.number}</a></td>{field && <td>{entry.tableNumber}</td>}<td>{entry.level}</td>
            <td>{entry.net > 0 ? '+' : ''}{chipText(entry.net)}</td>
            <td>{entry.eliminated.map((seat) => seat === 1 ? 'You' : `Player ${seat}`).join(', ') || '—'}</td>
            {field && <td>{entry.moves?.length ? <details><summary>{entry.moves.length} {entry.moves.length === 1 ? 'move' : 'moves'}</summary>
              <ul>{entry.moves.map((move, i) => <li key={i}>
                {move.player === 1 ? 'You' : `Player ${move.player}`} · Table {move.fromTable}, seat {move.fromSeat} → Table {move.toTable}, seat {move.toSeat}
                {' · '}{move.reason === 'balance' ? 'Balance' : 'Table broke'}
              </li>)}</ul></details> : '—'}</td>}
          </tr>)}</tbody>
        </table>
      </details>}
    </div>
  );
}

export default function TournamentPage({ id }: { id?: string }) {
  if (id === 'registration') return <TournamentRegistrationPage />;
  return id ? <RunningTournament id={id} /> : <TournamentLobby />;
}
