import { useEffect, useMemo, useRef, useState } from 'react';
import { boardCardsForStreet } from '../engine/cards.ts';
import { BUILT_IN_PRESETS, CASH_STAKES, TOURNAMENT_BUY_INS, newHand, resizeTable } from '../engine/hand.ts';
import { bbNumber, cashSmallBlindUnits, formatBB, formatDollars, parseBigBlinds, parseDollars, stakesLabel, stakesText } from '../engine/money.ts';
import { checkAction, describeAction, replayHand, type ActionResult, type LegalOptions, type Replay } from '../engine/replay.ts';
import { OPPONENT_TYPES, TOURNAMENT_FORMAT_LABELS, type ActionType, type AnteType, type CashStakes, type GameSettings, type HandAction, type HandRecord, type LoggedSelection, type MaybeCard, type OpponentType, type Preset, type TournamentFormat, type Units } from '../engine/types.ts';
import { OPPONENT_LABEL } from '../engine/sim.ts';
import { api } from './api.ts';
import { CardSlot } from './components/CardPicker.tsx';
import { Table } from './components/Table.tsx';
import { decisionFacts, fmtFor, rawActionText } from './format.ts';
import { navigate } from './App.tsx';
import { blockingDrafts, DraftScope, useDraftReport, useFieldDrafts } from './fieldDrafts.tsx';

function usedCards(hand: HandRecord): Set<string> {
  const used = new Set<string>();
  Object.values(hand.holeCards).forEach((cs) => cs.forEach((c) => c && used.add(c)));
  hand.board.forEach((c) => c && used.add(c));
  return used;
}

/** Text input for an exact amount in big blinds, committed on blur/Enter. */
function AmountInput({ value, settings, onCommit, allowEmpty = false, ariaLabel, width = 70 }: {
  value: Units | null;
  settings: GameSettings;
  onCommit: (u: Units | null) => void;
  allowEmpty?: boolean;
  ariaLabel: string;
  width?: number;
}) {
  const shown = value === null ? '' : bbNumber(value, settings.blinds.bb);
  const [text, setText] = useState(shown);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setText(shown), [shown]);
  // A rejected or unapplied amount blocks saving, so the record never keeps the old value while the field shows another.
  useDraftReport(ariaLabel, text, shown, error, input);
  const revert = () => {
    setText(shown);
    setError(null);
  };
  const commit = () => {
    if (text.trim() === '') {
      if (allowEmpty) {
        setError(null);
        onCommit(null);
      } else setError('Required');
      return;
    }
    const r = parseBigBlinds(text, settings.blinds.bb);
    if (!r.ok) return setError(r.error);
    setError(null);
    if (r.units !== value) onCommit(r.units);
  };
  return (
    <span className="amount-input">
      <input ref={input} aria-label={ariaLabel} style={{ width }} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') revert(); }} aria-invalid={!!error} />
      <span className="unit">BB</span>
      {error && <span className="field-error">{error}</span>}
    </span>
  );
}

function SetupPanel({ hand, update, rep, presets, blocked }: {
  hand: HandRecord; update: (fn: (h: HandRecord) => void) => void; rep: Replay; presets: Preset[];
  /** Explains a pending or rejected field that must be fixed first, or null. */
  blocked: () => string | null;
}) {
  const { settings } = hand;
  const game = settings.game;
  const used = usedCards(hand);
  const bb = settings.blinds.bb;
  const setGameType = (type: 'cash' | 'tournament') => {
    if (type === game.type) return;
    if (hand.actions.length && !confirm('Switching the game type resets stacks, blinds, and antes to the defaults for that game. Recorded actions will be re-checked. Continue?')) return;
    const base = BUILT_IN_PRESETS.find((p) => p.id === (type === 'cash' ? 'builtin-cash' : 'builtin-tournament'))!.settings;
    update((h) => {
      h.settings = { ...structuredClone(base), tableSize: h.settings.tableSize };
      delete h.vacantPositions;
      h.seats.forEach((s) => (s.stack = base.defaultStack));
    });
  };
  const savePreset = async () => {
    const problem = blocked();
    if (problem) return alert(problem.replace('Not saved.', 'Preset not saved.'));
    const name = prompt('Name for this preset', stakesLabel(settings));
    if (!name) return;
    await api.savePreset({ id: crypto.randomUUID(), name, builtIn: false, settings: { ...settings, defaultStack: hand.seats.find((s) => s.seat === hand.heroSeat)?.stack ?? settings.defaultStack } });
    alert(`Saved preset "${name}"`);
  };
  return (
    <section className="panel">
      <h2>Game setup</h2>
      <div className="form-grid">
        <label>
          Label
          <input value={hand.label} placeholder="e.g. BTN 3-bet vs HJ" onChange={(e) => update((h) => void (h.label = e.target.value))} />
        </label>
        <label>
          Played on
          <input type="date" value={hand.playedAt ?? ''} onChange={(e) => update((h) => void (h.playedAt = e.target.value || null))} />
        </label>
        {hand.origin.kind === 'real' && (
          <label title="A hand picked for review stays out of leak trends and session stats, because a sample of chosen hands (usually losses) overstates mistakes.">
            Why logged
            <select aria-label="Why this hand was logged" value={hand.origin.selection ?? 'picked'}
              onChange={(e) => update((h) => void (h.origin = { kind: 'real', selection: e.target.value as LoggedSelection }))}>
              <option value="picked">Picked for review</option>
              <option value="session">Part of a full session</option>
            </select>
          </label>
        )}
        <label>
          Game type
          <select value={game.type} onChange={(e) => setGameType(e.target.value as 'cash' | 'tournament')}>
            <option value="cash">Cash</option>
            <option value="tournament">Tournament</option>
          </select>
        </label>
        {game.type === 'cash' && (
          <label>
            Stakes
            <StakesPicker stakes={game.stakes} onCommit={(stakes, sb) => update((h) => {
              h.settings.game = { type: 'cash', stakes };
              h.settings.blinds.sb = sb;
            })} />
          </label>
        )}
        {game.type === 'tournament' && (
          <>
            <label>
              Buy-in
              <BuyInInput cents={game.buyIn} onCommit={(c) => update((h) => void ((h.settings.game as typeof game).buyIn = c))} />
            </label>
            <label>
              Tournament name
              <input value={game.name} placeholder="optional" onChange={(e) => update((h) => void ((h.settings.game as typeof game).name = e.target.value))} />
            </label>
            <label>
              Format
              <select value={game.format ?? 'unknown'} onChange={(e) => update((h) => {
                const value = e.target.value;
                (h.settings.game as typeof game).format = value === 'unknown' ? null : value as TournamentFormat;
              })}>
                <option value="unknown">Unknown</option>
                {Object.entries(TOURNAMENT_FORMAT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>
              Blind level
              <input type="number" min={1} value={game.level ?? ''} placeholder="unknown" onChange={(e) => update((h) => void ((h.settings.game as typeof game).level = e.target.value ? Number(e.target.value) : null))} />
            </label>
            <label>
              Players remaining
              <input type="number" min={2} value={game.playersRemaining ?? ''} placeholder="unknown" onChange={(e) => update((h) => void ((h.settings.game as typeof game).playersRemaining = e.target.value ? Number(e.target.value) : null))} />
            </label>
          </>
        )}
        <label>
          Small blind
          {game.type === 'cash' ? (
            <span className="readonly-value" title="Set by the stakes">{formatBB(settings.blinds.sb, bb)}</span>
          ) : (
            <AmountInput ariaLabel="Small blind" value={settings.blinds.sb} settings={settings} onCommit={(u) => update((h) => void (h.settings.blinds.sb = u ?? 0))} />
          )}
        </label>
        <label>
          Big blind
          <span className="readonly-value" title="Every hand is recorded in big blinds">1 BB</span>
        </label>
        {(game.type === 'tournament' || settings.blinds.anteType !== 'none') && <label>
          Ante
          <select value={settings.blinds.anteType} onChange={(e) => update((h) => {
            const t = e.target.value as AnteType;
            h.settings.blinds.anteType = t;
            if (t === 'none') h.settings.blinds.ante = 0;
            else if (h.settings.blinds.ante === 0) h.settings.blinds.ante = t === 'bb' ? h.settings.blinds.bb : Math.max(1, Math.round(h.settings.blinds.bb / 10));
          })}>
            <option value="none">No ante</option>
            <option value="bb">Big-blind ante</option>
            <option value="each">Ante from every player</option>
          </select>
        </label>}
        {settings.blinds.anteType !== 'none' && (
          <label>
            {settings.blinds.anteType === 'bb' ? 'BB ante (total)' : 'Ante each'}
            <AmountInput ariaLabel="Ante" value={settings.blinds.ante} settings={settings} onCommit={(u) => update((h) => void (h.settings.blinds.ante = u ?? 0))} />
          </label>
        )}
        <label>
          Players dealt in
          <select value={settings.tableSize} onChange={(e) => {
            const n = Number(e.target.value);
            if (n < settings.tableSize && hand.actions.length && !confirm('Removing seats will re-check every recorded action. Continue?')) return;
            update((h) => { Object.assign(h, resizeTable(h, n)); delete h.vacantPositions; });
          }}>
            {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
      {rep.setupErrors.map((e) => <div key={e} className="alert error">{e}</div>)}
      {hand.vacantPositions?.deadButton && <p className="small muted">Dealer button at a vacant seat.</p>}
      {hand.vacantPositions?.deadSmallBlind && <p className="small muted">No small blind was posted.</p>}

      <table className="seats">
        <thead>
          <tr><th>Seat</th><th>Position</th><th>Button</th><th>Hero</th><th>Name</th><th>Opponent type</th><th>Starting stack</th><th>Hole cards</th></tr>
        </thead>
        <tbody>
          {hand.seats.map((s) => {
            const cards = hand.holeCards[String(s.seat)];
            const setCard = (i: 0 | 1, c: MaybeCard | undefined) => update((h) => {
              const cur: [MaybeCard, MaybeCard] = h.holeCards[String(s.seat)] ?? [null, null];
              cur[i] = c ?? null;
              if (cur[0] === null && cur[1] === null) delete h.holeCards[String(s.seat)];
              else h.holeCards[String(s.seat)] = cur;
            });
            return (
              <tr key={s.seat} className={s.seat === hand.heroSeat ? 'hero-row' : ''}>
                <td>{s.seat}</td>
                <td><strong>{rep.positions[s.seat] ?? '—'}</strong></td>
                <td><input type="radio" name="button" aria-label={`Button on seat ${s.seat}`}
                  checked={!hand.vacantPositions?.deadButton && hand.buttonSeat === s.seat}
                  onChange={() => update((h) => {
                    h.buttonSeat = s.seat;
                    if (h.vacantPositions?.deadSmallBlind) h.vacantPositions.deadButton = false;
                    else delete h.vacantPositions;
                  })} /></td>
                <td><input type="radio" name="hero" aria-label={`Hero in seat ${s.seat}`} checked={hand.heroSeat === s.seat} onChange={() => update((h) => void (h.heroSeat = s.seat))} /></td>
                <td><input value={s.name} placeholder={s.seat === hand.heroSeat ? 'Hero' : 'optional'} style={{ width: 100 }} onChange={(e) => update((h) => void (h.seats[s.seat - 1].name = e.target.value))} /></td>
                <td>
                  {s.seat === hand.heroSeat ? <span className="muted">Hero</span> : (
                    <select aria-label={`Seat ${s.seat} opponent type`} value={s.type} onChange={(e) => update((h) => void (h.seats[s.seat - 1].type = e.target.value as OpponentType))}>
                      {OPPONENT_TYPES.map((t) => <option key={t} value={t}>{OPPONENT_LABEL[t]}</option>)}
                    </select>
                  )}
                </td>
                <td className="nowrap">
                  {s.stack === null ? (
                    <span className="unknown-pill">Unknown</span>
                  ) : (
                    <>
                      <AmountInput ariaLabel={`Seat ${s.seat} stack`} value={s.stack} settings={settings} onCommit={(u) => update((h) => void (h.seats[s.seat - 1].stack = u))} />
                    </>
                  )}{' '}
                  <label className="inline">
                    <input type="checkbox" checked={s.stack === null} onChange={(e) => update((h) => void (h.seats[s.seat - 1].stack = e.target.checked ? null : h.settings.defaultStack ?? h.settings.blinds.bb * 100))} />
                    unknown
                  </label>
                </td>
                <td>
                  <CardSlot label={`Seat ${s.seat} card 1`} value={cards ? cards[0] : undefined} used={used} onChange={(c) => setCard(0, c)} />
                  <CardSlot label={`Seat ${s.seat} card 2`} value={cards ? cards[1] : undefined} used={used} onChange={(c) => setCard(1, c)} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted small">Cards left blank are unknown. Only the hero's cards are shown during replay until a showdown.</p>
      <div className="row">
        <button type="button" onClick={savePreset}>Save these settings as a preset</button>
        <span className="muted small">{presets.filter((p) => !p.builtIn).length} saved presets</span>
      </div>
    </section>
  );
}

/** Dollar text input committed on blur/Enter. */
function DollarInput({ cents, onCommit, ariaLabel }: { cents: number | null; onCommit: (c: number) => void; ariaLabel: string }) {
  const display = cents === null ? '' : (cents / 100).toFixed(2);
  const [text, setText] = useState(display);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setText(display), [display]);
  useDraftReport(ariaLabel, text, display, err, input);
  const commit = () => {
    const r = parseDollars(text);
    if (!r.ok || r.units <= 0) return setErr(r.ok ? 'Must be more than $0' : r.error);
    setErr(null);
    if (r.units !== cents) onCommit(r.units);
  };
  return (
    <span className="amount-input">
      <span className="unit">$</span>
      <input ref={input} aria-label={ariaLabel} style={{ width: 60 }} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} aria-invalid={!!err}
        onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setText(display); setErr(null); } }} />
      {err && <span className="field-error">{err}</span>}
    </span>
  );
}

function BuyInInput({ cents, onCommit }: { cents: number | null; onCommit: (c: number | null) => void }) {
  const [editingCustom, setEditingCustom] = useState(false);
  const custom = editingCustom || (cents !== null && !TOURNAMENT_BUY_INS.includes(cents));
  return (
    <span className="stack-fields">
      <select aria-label="Buy-in" value={custom ? 'other' : cents ?? 'unknown'} onChange={(e) => {
        const value = e.target.value;
        setEditingCustom(value === 'other');
        if (value !== 'other') onCommit(value === 'unknown' ? null : Number(value));
      }}>
        <option value="unknown">Unknown</option>
        {TOURNAMENT_BUY_INS.map((c) => <option key={c} value={c}>{formatDollars(c)}</option>)}
        <option value="other">Other…</option>
      </select>
      {custom && <DollarInput ariaLabel="Custom buy-in" cents={cents} onCommit={onCommit} />}
    </span>
  );
}

/** Picks the cash stakes; the small blind in BB follows from them. */
function StakesPicker({ stakes, onCommit }: { stakes: CashStakes; onCommit: (s: CashStakes, sbUnits: Units) => void }) {
  const key = (s: CashStakes) => `${s.sb}/${s.bb}`;
  const [custom, setCustom] = useState(!CASH_STAKES.some((s) => key(s) === key(stakes)));
  const [error, setError] = useState<string | null>(null);
  const commit = (s: CashStakes) => {
    if (s.sb > s.bb) return setError('Small blind cannot exceed the big blind');
    const sb = cashSmallBlindUnits(s);
    if (sb === null) return setError(`${stakesText(s)} gives a small blind that is not a whole 0.01 BB`);
    setError(null);
    onCommit(s, sb);
  };
  return (
    <span className="stack-fields">
      <select aria-label="Stakes" value={custom ? 'other' : key(stakes)} onChange={(e) => {
        if (e.target.value === 'other') return setCustom(true);
        setCustom(false);
        commit(CASH_STAKES.find((s) => key(s) === e.target.value)!);
      }}>
        {CASH_STAKES.map((s) => <option key={key(s)} value={key(s)}>{stakesText(s)}</option>)}
        <option value="other">Other…</option>
      </select>
      {custom && (
        <span className="inline">
          <DollarInput ariaLabel="Custom small blind" cents={stakes.sb} onCommit={(c) => commit({ ...stakes, sb: c })} />/
          <DollarInput ariaLabel="Custom big blind" cents={stakes.bb} onCommit={(c) => commit({ ...stakes, bb: c })} />
        </span>
      )}
      {error && <span className="field-error">{error}</span>}
    </span>
  );
}

function BoardEntry({ hand, need, update }: { hand: HandRecord; need: number; update: (fn: (h: HandRecord) => void) => void }) {
  const start = hand.board.length;
  const [draft, setDraft] = useState<(MaybeCard | undefined)[]>(() => Array(need - start).fill(undefined));
  useEffect(() => setDraft(Array(need - start).fill(undefined)), [need, start]);
  const used = usedCards(hand);
  draft.forEach((c) => c && used.add(c));
  const street = need - start > 1 && need > 3 ? 'board' : need === 3 ? 'flop' : need === 4 ? 'turn' : 'river';
  const commit = (cards: MaybeCard[]) => update((h) => void h.board.push(...cards));
  return (
    <div className="board-entry">
      <strong>Deal the {street}:</strong>{' '}
      {draft.map((c, i) => (
        <CardSlot key={i} label={`${street} card ${i + 1}`} value={c} used={used} onChange={(v) => setDraft((d) => d.map((x, j) => (j === i ? v : x)))} />
      ))}
      <button type="button" className="primary" disabled={draft.some((c) => c === undefined)} onClick={() => commit(draft as MaybeCard[])}>
        Confirm {street}
      </button>
      <button type="button" onClick={() => commit(Array(need - start).fill(null))}>I don't remember the {street}</button>
    </div>
  );
}

function ActionPanel({ hand, rep, update }: { hand: HandRecord; rep: Replay; update: (fn: (h: HandRecord) => void) => void }) {
  const { settings } = hand;
  const legal = rep.next as LegalOptions;
  const frame = rep.frames[rep.frames.length - 1];
  const bb = settings.blinds.bb;
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setText('');
    setError(null);
  }, [hand.actions.length]);

  const add = (a: HandAction) => update((h) => void h.actions.push(a));
  const parsed = text.trim() ? parseBigBlinds(text, bb) : null;
  const confirmAggress = () => {
    if (!parsed) return setError('Enter an amount first');
    if (!parsed.ok) return setError(parsed.error);
    const action: HandAction = { seat: legal.seat, type: legal.aggressive, to: parsed.units };
    // Refuse an illegal size here instead of recording it and flagging it afterwards.
    const problem = checkAction(frame.state, legal, action, (u) => formatBB(u, bb));
    if (problem) return setError(problem);
    add(action);
  };
  const fill = (u: Units) => {
    setText(bbNumber(u, bb));
    setError(null);
    inputRef.current?.focus();
  };

  const isHero = legal.seat === hand.heroSeat;
  const foldToHero = () => {
    let h = structuredClone(hand);
    for (let i = 0; i < settings.tableSize; i++) {
      const r = replayHand(h);
      if (!r.next || r.next.seat === h.heroSeat || !r.next.canFold) break;
      h.actions.push({ seat: r.next.seat, type: 'fold' });
    }
    update((d) => void (d.actions = h.actions));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'f' && legal.canFold) add({ seat: legal.seat, type: 'fold' });
      else if (k === 'x' && legal.canCheck) add({ seat: legal.seat, type: 'check' });
      else if (k === 'c' && legal.canCall) add({ seat: legal.seat, type: 'call' });
      else if ((k === 'r' || k === 'b') && legal.canAggress) {
        e.preventDefault();
        inputRef.current?.focus();
      } else return;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const potAfterCall = frame.potTotal + legal.toCall;
  const quick: { label: string; to: Units }[] = [];
  if (legal.canAggress && legal.minTo !== null) {
    quick.push({ label: 'Min', to: legal.minTo });
    if (frame.state.phase === 'preflop') {
      const mults = legal.facing <= bb ? [2, 2.5, 3] : [3];
      mults.forEach((m) => quick.push({ label: `${m}×`, to: Math.round(legal.facing * m) }));
    } else {
      [0.33, 0.5, 0.75, 1].forEach((p) => quick.push({ label: p === 1 ? 'Pot' : `${Math.round(p * 100)}%`, to: legal.facing + Math.round(potAfterCall * p) }));
    }
    if (legal.maxTo !== null) quick.push({ label: 'All-in', to: legal.maxTo });
  }
  const validQuick = quick.filter((q) => q.to >= (legal.minTo ?? 0) && (legal.maxTo === null || q.to <= legal.maxTo));

  return (
    <div className="action-panel">
      <div className="facts">
        {decisionFacts(frame.state, legal, settings, frame.potTotal).map((f) => (
          <div key={f.label} className="fact"><span className="fact-label">{f.label}</span><span className="fact-value">{f.value}</span></div>
        ))}
      </div>
      {isHero && hand.decisionPoint === null && (
        <div className="decision-prompt">
          <span>The hero acts here.</span>
          <button type="button" className="decision-btn" onClick={() => update((h) => void (h.decisionPoint = h.actions.length))}>◆ Mark as decision point</button>
          <span className="muted small">Then record what you did, or save and stop here.</span>
        </div>
      )}
      {hand.decisionPoint === hand.actions.length && (
        <div className="decision-prompt"><span>◆ Decision point marked. Record the hero's action (optional) or save the hand.</span></div>
      )}
      <div className="action-buttons">
        {legal.canFold && <button type="button" className="act fold" onClick={() => add({ seat: legal.seat, type: 'fold' })}><kbd>F</kbd> Fold</button>}
        {legal.canCheck && <button type="button" className="act check" onClick={() => add({ seat: legal.seat, type: 'check' })}><kbd>X</kbd> Check</button>}
        {legal.canCall && (
          <button type="button" className="act call" onClick={() => add({ seat: legal.seat, type: 'call' })}>
            <kbd>C</kbd> Call {formatBB(legal.toCall, bb)}{legal.callIsAllIn ? ' all-in' : ''}
          </button>
        )}
        {!isHero && frame.state.phase === 'preflop' && legal.canFold && hand.actions.every((a) => a.seat !== hand.heroSeat) && (
          <button type="button" onClick={foldToHero}>Fold around to hero</button>
        )}
      </div>
      {legal.canAggress ? (
        <div className="aggress">
          <label className="aggress-label">
            <kbd>{legal.aggressive === 'bet' ? 'B' : 'R'}</kbd> {legal.aggressive === 'bet' ? 'Bet' : 'Raise to'}
            <input ref={inputRef} aria-label={legal.aggressive === 'bet' ? 'Bet amount' : 'Raise to amount'} value={text} style={{ width: 90 }}
              onChange={(e) => { setText(e.target.value); setError(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') confirmAggress(); if (e.key === 'Escape') (e.target as HTMLInputElement).blur(); }} />
          </label>
          <span className="unit">BB</span>
          {validQuick.map((q) => <button key={q.label} type="button" className="quick" onClick={() => fill(q.to)}>{q.label}</button>)}
          <button type="button" className="act raise" disabled={!parsed?.ok} onClick={confirmAggress}>
            Confirm {legal.aggressive} {parsed?.ok ? `to ${formatBB(parsed.units, bb)}` : ''}
          </button>
          <div className="muted small">
            Min {legal.aggressive} to {formatBB(legal.minTo ?? 0, bb)}
            {legal.maxTo !== null ? ` · all-in is ${formatBB(legal.maxTo, bb)}` : ' · stack unknown, no cap'}
          </div>
          {error && <div className="field-error">{error}</div>}
        </div>
      ) : (
        <div className="muted small">{legal.aggressBlockedReason}</div>
      )}
    </div>
  );
}

function ActionRow({ hand, result, rep, update, positionOf }: {
  hand: HandRecord; result: ActionResult; rep: Replay; update: (fn: (h: HandRecord) => void) => void; positionOf: (s: number) => string;
}) {
  const { settings } = hand;
  const [editing, setEditing] = useState(false);
  const [type, setType] = useState<ActionType>(result.action.type);
  const [to, setTo] = useState<Units | null>(result.action.to ?? null);
  const a = result.action;
  const fmt = fmtFor(settings);
  const text = result.status === 'ok' ? describeAction(positionOf(a.seat), a, result, fmt) : rawActionText(positionOf(a.seat), a, settings);
  const save = () => {
    update((h) => {
      h.actions[result.index] = type === 'bet' || type === 'raise' ? { seat: a.seat, type, to: to ?? 0 } : { seat: a.seat, type };
    });
    setEditing(false);
  };
  const removeFrom = () => {
    if (!confirm(`Remove action ${result.index + 1} and every later action?`)) return;
    update((h) => {
      h.actions = h.actions.slice(0, result.index);
      if (h.decisionPoint !== null && h.decisionPoint > result.index) h.decisionPoint = null;
    });
  };
  return (
    <li className={`action-row status-${result.status} ${a.seat === hand.heroSeat ? 'hero-action' : ''}`}>
      <span className="idx">{result.index + 1}</span>
      {editing ? (
        <span className="edit-row">
          <strong>{positionOf(a.seat)}</strong>
          <select aria-label="Action type" value={type} onChange={(e) => setType(e.target.value as ActionType)}>
            {(['fold', 'check', 'call', 'bet', 'raise'] as ActionType[]).map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          {(type === 'bet' || type === 'raise') && (
            <>to <AmountInput ariaLabel="Edited amount" value={to} settings={settings} onCommit={setTo} /></>
          )}
          <button type="button" className="primary" onClick={save}>Apply</button>
          <button type="button" onClick={() => setEditing(false)}>Cancel</button>
        </span>
      ) : (
        <>
          <span className="action-text">{text}</span>
          {result.status !== 'ok' && (
            <span className={`badge badge-${result.status}`}>{result.status === 'invalid' ? '✖ Impossible' : '⏸ Blocked'}</span>
          )}
          <span className="row-buttons">
            <button type="button" onClick={() => { setType(a.type); setTo(a.to ?? null); setEditing(true); }} aria-label={`Edit action ${result.index + 1}`}>Edit</button>
            <button type="button" onClick={removeFrom} aria-label={`Remove action ${result.index + 1} and later`}>Remove from here</button>
          </span>
          {result.message && <div className="row-message">{result.message}</div>}
        </>
      )}
    </li>
  );
}

function ActionList({ hand, rep, update }: { hand: HandRecord; rep: Replay; update: (fn: (h: HandRecord) => void) => void }) {
  const positionOf = (s: number) => rep.positions[s] ?? `Seat ${s}`;
  const groups: { street: string; items: ActionResult[] }[] = [];
  rep.actions.forEach((r) => {
    const street = r.street ?? 'after an impossible action';
    const last = groups[groups.length - 1];
    if (last && last.street === street) last.items.push(r);
    else groups.push({ street, items: [r] });
  });
  const dp = hand.decisionPoint;
  const boardFor = (street: string) => {
    const n = boardCardsForStreet(street);
    if (!n) return '';
    const cards = hand.board.slice(n === 3 ? 0 : n - 1, n);
    return cards.length ? `  ${cards.map((c) => c ?? '??').join(' ')}` : '';
  };
  const dpMarker = (
    <li className="dp-marker" key="dp">
      ◆ Decision point — hero to act
      <button type="button" onClick={() => update((h) => void (h.decisionPoint = null))}>Clear</button>
    </li>
  );
  return (
    <section className="panel">
      <h2>Actions</h2>
      {rep.actions.length === 0 && <p className="muted">No actions yet. Record preflop action starting with {rep.next ? positionOf(rep.next.seat) : 'the first player'}.</p>}
      {groups.map((g) => (
        <div key={g.street + g.items[0].index}>
          <h3 className="street-heading">{g.street}{boardFor(g.street)}</h3>
          <ol className="action-list">
            {g.items.map((r) => (
              <FragmentWithMarker key={r.index} marker={dp === r.index ? dpMarker : null}>
                <ActionRow hand={hand} result={r} rep={rep} update={update} positionOf={positionOf} />
              </FragmentWithMarker>
            ))}
          </ol>
        </div>
      ))}
      {dp !== null && dp === hand.actions.length && <ol className="action-list">{dpMarker}</ol>}
    </section>
  );
}

function FragmentWithMarker({ marker, children }: { marker: React.ReactNode; children: React.ReactNode }) {
  return (
    <>
      {marker}
      {children}
    </>
  );
}

export function HandEditor({ handId, presetId }: { handId?: string; presetId?: string }) {
  const [hand, setHand] = useState<HandRecord | null>(null);
  const [presets, setPresets] = useState<Preset[]>(BUILT_IN_PRESETS);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const savedRoute = useRef(false);
  const [status, setStatus] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isNew, setIsNew] = useState(!handId);
  const drafts = useFieldDrafts();
  const unsaved = dirty || drafts.count > 0;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const ps = await api.listPresets();
        if (cancelled) return;
        setPresets(ps);
        if (handId) {
          const { hand: h, revision } = await api.getHand(handId);
          if (cancelled) return;
          setHand(h);
          setIsNew(false);
          setStatus(`Revision ${revision} loaded`);
        } else {
          const preset = ps.find((p) => p.id === presetId) ?? ps[0];
          setHand(newHand(preset.settings, crypto.randomUUID()));
          setIsNew(true);
        }
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [handId, presetId]);

  useEffect(() => {
    if (!unsaved) return;
    const editorUrl = location.href;
    const leave = (event: Event) => {
      if (savedRoute.current || location.href === editorUrl) return;
      if (saving || !confirm('Discard unsaved changes?')) {
        event.preventDefault();
        history.replaceState(null, '', editorUrl);
      }
    };
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    window.addEventListener('poker-route-change', leave);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('poker-route-change', leave);
    };
  }, [unsaved, saving]);

  const fmt = useMemo(() => (hand ? fmtFor(hand.settings) : String), [hand]);
  const rep = useMemo(() => (hand ? replayHand(hand, fmt) : null), [hand, fmt]);

  if (loadError) return <div className="alert error">Could not load: {loadError}</div>;
  if (!hand || !rep) return <p>Loading…</p>;

  const update = (fn: (h: HandRecord) => void) => {
    if (saving) return;
    setHand((prev) => {
      if (!prev) return prev;
      const next = structuredClone(prev);
      fn(next);
      if (next.decisionReviews?.length || (next.origin.kind === 'simulated' && next.origin.opponentChartActions?.length)) {
        const comparable = (h: HandRecord) => [h.settings, h.seats, h.heroSeat, h.buttonSeat, h.vacantPositions, h.holeCards, h.board, h.actions];
        if (JSON.stringify(comparable(next)) !== JSON.stringify(comparable(prev))) {
          delete next.decisionReviews;
          if (next.origin.kind === 'simulated') delete next.origin.opponentChartActions;
        }
      }
      return next;
    });
    setDirty(true);
    setStatus(null);
  };

  const save = async () => {
    if (saving) return;
    const problem = blockingDrafts(drafts.list());
    if (problem) return setStatus(problem);
    setSaving(true);
    try {
      const { hand: saved, revision } = await api.saveHand(hand);
      setHand(saved);
      setDirty(false);
      setStatus(`Saved revision ${revision}`);
      if (isNew) {
        savedRoute.current = true;
        setIsNew(false);
        navigate(`/hand/${saved.id}/edit`, true);
      }
    } catch (e) {
      setStatus(`Save failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const last = rep.frames[rep.frames.length - 1];
  const invalid = rep.actions.find((a) => a.status === 'invalid');
  const cashOrTourney = stakesLabel(hand.settings);

  return (
    <div className="editor" inert={saving} aria-busy={saving}>
      <div className="toolbar">
        <h1>{isNew ? 'Log a hand' : 'Edit hand'} <span className="muted">· {cashOrTourney}</span></h1>
        <span className="spacer" />
        {status && <span className="status-msg" role="status">{status}</span>}
        {unsaved && <span className="unsaved">Unsaved changes</span>}
        {!isNew && <button type="button" onClick={() => navigate(`/hand/${hand.id}`)}>Replay</button>}
        <button type="button" className="primary" onClick={save} disabled={!unsaved && !isNew}>Save hand</button>
      </div>
      <DraftScope report={drafts.report}>

      <div className="editor-grid">
        <div>
          <SetupPanel hand={hand} update={update} rep={rep} presets={presets} blocked={() => blockingDrafts(drafts.list())} />
          <section className="panel">
            <h2>Notes</h2>
            <textarea rows={3} value={hand.notes} placeholder="What made this spot hard?" onChange={(e) => update((h) => void (h.notes = e.target.value))} />
          </section>
        </div>
        <div>
          {last && (
            <Table state={last.state} settings={hand.settings} buttonSeat={hand.buttonSeat} deadButton={hand.vacantPositions?.deadButton} heroSeat={hand.heroSeat} board={hand.board} boardVisible={last.boardVisible}
              holeCards={hand.holeCards} revealOpponents pots={last.pots} potTotal={last.potTotal} />
          )}
          <section className="panel">
            <h2>Next action</h2>
            {rep.setupErrors.length > 0 && <div className="alert error">Fix the game setup before recording actions.</div>}
            {invalid && (
              <div className="alert error">
                Action {invalid.index + 1} is no longer possible: {invalid.message}. Edit it, or remove it and the actions after it.
              </div>
            )}
            {!invalid && rep.boardMissing > 0 && <BoardEntry hand={hand} need={hand.board.length + rep.boardMissing} update={update} />}
            {!invalid && rep.boardMissing === 0 && rep.next && <ActionPanel hand={hand} rep={rep} update={update} />}
            {!invalid && rep.status === 'complete' && <div className="alert ok">Hand complete — {last.label}.</div>}
            {hand.actions.length > 0 && (
              <button type="button" onClick={() => update((h) => {
                h.actions.pop();
                if (h.decisionPoint !== null && h.decisionPoint > h.actions.length) h.decisionPoint = null;
              })}>Undo last action</button>
            )}
            {rep.unrecordedRemainder && hand.actions.length > 0 && (
              <p className="muted small">If you stop here, the hand is saved as partial and later play is marked as not recorded.</p>
            )}
            {rep.issues.filter((i) => i.actionIndex === undefined || i.level === 'warning').map((i, n) => (
              <div key={n} className={`alert ${i.level}`}>{i.message}</div>
            ))}
          </section>
          <ActionList hand={hand} rep={rep} update={update} />
        </div>
      </div>
      </DraftScope>
    </div>
  );
}
