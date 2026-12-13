/**
 * The single No-Limit Hold'em rules engine. Hand entry, replay, and (later)
 * simulated play all derive turn order, legal actions, street transitions,
 * committed chips, pots, and stacks from the action history via replayHand().
 */
import { boardCardsForStreet, isCard } from './cards.ts';
import { bbSeat, positionNames, sbSeat, seatAfter } from './positions.ts';
import type { HandAction, HandRecord, MaybeCard, Street, Units } from './types.ts';
import { contributions, outcomeSummary, resolveOutcome, type HandOutcome } from './showdown.ts';

export type Phase = Street | 'showdown' | 'complete';

export interface SeatState {
  seat: number;
  name: string;
  position: string;
  /** Starting stack, or null when unknown. */
  startStack: Units | null;
  /** Chips behind, or null when the starting stack is unknown. */
  stack: Units | null;
  /** Committed on the current street (blinds count; antes do not). */
  street: Units;
  /** Live contributions for pot layering (blinds, bets, per-player antes). */
  total: Units;
  /** Ante posted, informational. */
  ante: Units;
  folded: boolean;
  allIn: boolean;
  acted: boolean;
  /** Value of `raiseCount` when this player last acted on this street. */
  actedAtRaise: number;
}

export interface TableState {
  phase: Phase;
  seats: SeatState[];
  /** Highest commitment on this street. */
  currentBet: Units;
  /** Size of the last full bet or raise on this street. */
  lastRaise: Units;
  /** Number of full bets/raises on this street (reopens raising). */
  raiseCount: number;
  toAct: number | null;
  /** Dead money not attributed to a player (big-blind antes). */
  dead: Units;
  /** Seat that won uncontested, if the hand ended by folds. */
  winner: number | null;
}

export interface LegalOptions {
  seat: number;
  position: string;
  /** Bet level faced on this street. */
  facing: Units;
  /** Chips needed to call (capped by the stack when known). */
  toCall: Units;
  canFold: boolean;
  canCheck: boolean;
  canCall: boolean;
  callIsAllIn: boolean;
  /** 'bet' when nobody has bet this street, otherwise 'raise'. */
  aggressive: 'bet' | 'raise';
  canAggress: boolean;
  aggressBlockedReason: string | null;
  /** Smallest legal "to" amount (an all-in may be smaller). */
  minTo: Units | null;
  /** Largest legal "to" amount; null when the stack is unknown. */
  maxTo: Units | null;
}

export interface Pot {
  amount: Units;
  eligible: number[];
}

export type ActionStatus = 'ok' | 'invalid' | 'blocked';

export interface ActionResult {
  index: number;
  action: HandAction;
  status: ActionStatus;
  message: string | null;
  street: Street | null;
  /** State the player faced before acting (null when blocked). */
  before: TableState | null;
  legal: LegalOptions | null;
  /** Chips put in by this action. */
  added: Units;
  /** Street commitment after the action. */
  to: Units;
  allIn: boolean;
}

export type FrameKind = 'start' | 'action' | 'street' | 'end';

export interface Frame {
  kind: FrameKind;
  label: string;
  actionIndex: number | null;
  state: TableState;
  legal: LegalOptions | null;
  boardVisible: number;
  pots: Pot[];
  potTotal: Units;
}

export interface Issue {
  level: 'error' | 'warning';
  message: string;
  actionIndex?: number;
}

export type HandStatus = 'complete' | 'partial' | 'invalid';

export interface Replay {
  ok: boolean;
  setupErrors: string[];
  issues: Issue[];
  positions: Record<number, string>;
  /** Chips each seat posted before any action or uncalled return. */
  forcedPosts: Record<number, Units>;
  frames: Frame[];
  actions: ActionResult[];
  /** State after the last valid action. */
  final: TableState | null;
  /** Options for the next player to act, if the recorded hand is unfinished. */
  next: LegalOptions | null;
  /** Board cards the current street needs but that were not entered yet. */
  boardMissing: number;
  status: HandStatus;
  /** True when the hand reached the street/decision but later play was not recorded. */
  unrecordedRemainder: boolean;
  /** Who won and each seat's net result, once the hand is over. */
  outcome: HandOutcome | null;
}

const STREETS: Street[] = ['preflop', 'flop', 'turn', 'river'];

function clone(state: TableState): TableState {
  return { ...state, seats: state.seats.map((s) => ({ ...s })) };
}

function seatOf(state: TableState, seat: number): SeatState {
  const s = state.seats.find((x) => x.seat === seat);
  if (!s) throw new Error(`No seat ${seat}`);
  return s;
}

function canAct(s: SeatState): boolean {
  return !s.folded && !s.allIn;
}

function post(s: SeatState, amount: Units, kind: 'blind' | 'ante' | 'deadAnte'): Units {
  const paid = s.stack === null ? amount : Math.min(amount, s.stack);
  if (s.stack !== null) {
    s.stack -= paid;
    if (s.stack === 0) s.allIn = true;
  }
  if (kind === 'blind') {
    s.street += paid;
    s.total += paid;
  } else {
    s.ante += paid;
    if (kind === 'ante') s.total += paid;
  }
  return paid;
}

/** With only one stack left to act, only live opponents' actual bets can be called. */
function facingBet(state: TableState, seat: number): Units {
  const opponents = state.seats.filter((s) => s.seat !== seat && !s.folded);
  return opponents.some(canAct) ? state.currentBet : Math.max(0, ...opponents.map((s) => s.street));
}

/** Next seat clockwise from `from` that must act, or null when betting is closed. */
export function nextToAct(state: TableState, from: number): number | null {
  const size = state.seats.length;
  const live = state.seats.filter((s) => !s.folded);
  if (live.length <= 1) return null;
  for (let i = 1; i <= size; i++) {
    const s = seatOf(state, seatAfter(from, i, size));
    if (!canAct(s)) continue;
    const owes = s.street < facingBet(state, s.seat);
    if (s.acted && !owes) continue;
    if (!owes) {
      // Nobody else can respond to a bet, so no action is needed.
      const others = state.seats.filter((o) => o.seat !== s.seat && canAct(o));
      if (others.length === 0) continue;
    }
    return s.seat;
  }
  return null;
}

export function legalOptions(state: TableState, bb: Units): LegalOptions | null {
  if (state.toAct === null) return null;
  const s = seatOf(state, state.toAct);
  const facing = facingBet(state, s.seat);
  const owed = Math.max(0, facing - s.street);
  const toCall = s.stack === null ? owed : Math.min(owed, s.stack);
  const maxTo = s.stack === null ? null : s.street + s.stack;
  const aggressive = state.currentBet === 0 ? 'bet' : 'raise';
  const othersCanRespond = state.seats.some((o) => o.seat !== s.seat && canAct(o));
  const hasRaiseRights = !s.acted || s.actedAtRaise < state.raiseCount || owed >= state.lastRaise;
  let reason: string | null = null;
  if (!othersCanRespond) reason = 'No opponent has chips left to respond';
  else if (!hasRaiseRights) reason = 'Action was not reopened: the last raise was an incomplete all-in';
  else if (s.stack !== null && s.stack <= owed) reason = 'Only enough chips to call';
  const fullMin = state.currentBet === 0 ? bb : state.currentBet + state.lastRaise;
  const minTo = reason ? null : maxTo === null ? fullMin : Math.min(fullMin, maxTo);
  return {
    seat: s.seat,
    position: s.position,
    facing,
    toCall,
    canFold: owed > 0,
    canCheck: owed === 0,
    canCall: owed > 0,
    callIsAllIn: s.stack !== null && owed > 0 && toCall === s.stack,
    aggressive,
    canAggress: reason === null,
    aggressBlockedReason: reason,
    minTo,
    maxTo: reason ? null : maxTo,
  };
}

/** Returns an error message when the action is not legal in this state. */
export function checkAction(state: TableState, legal: LegalOptions | null, action: HandAction, fmt: (u: Units) => string): string | null {
  if (state.toAct === null || !legal) return 'No one can act here: betting is closed or the hand is over';
  if (action.seat !== state.toAct) return `Out of turn: ${legal.position} (seat ${legal.seat}) acts next`;
  switch (action.type) {
    case 'fold':
      return legal.canFold ? null : 'Cannot fold when checking is free';
    case 'check':
      return legal.canCheck ? null : `Cannot check facing a bet; ${fmt(legal.toCall)} to call`;
    case 'call':
      return legal.canCall ? null : 'Nothing to call; check instead';
    case 'bet':
    case 'raise': {
      if (action.type === 'bet' && legal.aggressive === 'raise') return 'There is already a bet this street; use raise';
      if (action.type === 'raise' && legal.aggressive === 'bet') return 'No bet to raise this street; use bet';
      if (!legal.canAggress) return legal.aggressBlockedReason;
      const to = action.to;
      if (to === undefined || !Number.isInteger(to) || to <= 0) return 'Enter a whole amount';
      if (to <= legal.facing) return `${action.type === 'bet' ? 'Bet' : 'Raise'} must be more than ${fmt(legal.facing)}`;
      if (legal.maxTo !== null && to > legal.maxTo) return `Exceeds the stack: the most is ${fmt(legal.maxTo)} (all-in)`;
      const isAllIn = legal.maxTo !== null && to === legal.maxTo;
      if (legal.minTo !== null && to < legal.minTo && !isAllIn) {
        return `Minimum ${action.type} is to ${fmt(legal.minTo)}`;
      }
      return null;
    }
    default:
      return 'Unknown action';
  }
}

function applyAction(state: TableState, action: HandAction): { added: Units; to: Units; allIn: boolean } {
  const s = seatOf(state, action.seat);
  let added = 0;
  if (action.type === 'fold') {
    s.folded = true;
  } else if (action.type === 'call') {
    const owed = facingBet(state, s.seat) - s.street;
    added = s.stack === null ? owed : Math.min(owed, s.stack);
  } else if (action.type === 'bet' || action.type === 'raise') {
    const to = action.to as Units;
    added = to - s.street;
    const raiseSize = to - state.currentBet;
    if (raiseSize >= state.lastRaise) {
      state.lastRaise = raiseSize;
      state.raiseCount += 1;
    } else if (state.currentBet === 0) {
      // A short all-in opening bet still lets earlier checkers raise; the
      // minimum raise stays one big blind above it.
      state.raiseCount += 1;
    }
    state.currentBet = to;
  }
  s.street += added;
  s.total += added;
  if (s.stack !== null) {
    s.stack -= added;
    if (s.stack === 0 && added > 0) s.allIn = true;
  }
  s.acted = true;
  s.actedAtRaise = state.raiseCount;
  return { added, to: s.street, allIn: s.allIn && added > 0 };
}

/** Returns the uncalled part of the largest street commitment. */
function returnUncalled(state: TableState): { seat: number; amount: Units } | null {
  const sorted = [...state.seats].sort((a, b) => b.street - a.street);
  const top = sorted[0];
  const second = sorted[1]?.street ?? 0;
  if (!top || top.street <= second) return null;
  const amount = top.street - second;
  top.street -= amount;
  top.total -= amount;
  if (top.stack !== null) {
    top.stack += amount;
    if (top.stack > 0) top.allIn = false;
  }
  return { seat: top.seat, amount };
}

export function computePots(state: TableState): Pot[] {
  const live = state.seats.filter((s) => !s.folded);
  const levels = [...new Set(live.filter((s) => s.allIn).map((s) => s.total))].sort((a, b) => a - b);
  const maxTotal = Math.max(0, ...state.seats.map((s) => s.total));
  if (levels.length === 0 || levels[levels.length - 1] < maxTotal) levels.push(maxTotal);
  const pots: Pot[] = [];
  let prev = 0;
  for (const level of levels) {
    const amount = state.seats.reduce((sum, s) => sum + Math.max(0, Math.min(s.total, level) - prev), 0);
    // Live players who still have chips can match any level, so they stay eligible.
    const eligible = live.filter((s) => s.total >= level || !s.allIn).map((s) => s.seat);
    if (amount > 0) {
      const last = pots[pots.length - 1];
      if (last && last.eligible.join() === eligible.join()) last.amount += amount;
      else pots.push({ amount, eligible });
    }
    prev = level;
  }
  if (pots.length === 0) pots.push({ amount: 0, eligible: live.map((s) => s.seat) });
  pots[0].amount += state.dead;
  return pots;
}

export function potTotal(state: TableState): Units {
  return state.dead + state.seats.reduce((sum, s) => sum + s.total, 0);
}

/** Smaller of the seat's chips and the largest live opponent's chips (behind + this street). */
export function effectiveStack(state: TableState, seat: number): Units | null {
  const me = seatOf(state, seat);
  if (me.stack === null) return null;
  const opp = state.seats.filter((s) => s.seat !== seat && !s.folded);
  if (opp.some((s) => s.stack === null)) return null;
  const mine = me.stack + me.street;
  const theirs = Math.max(0, ...opp.map((s) => (s.stack as number) + s.street));
  return Math.min(mine, theirs);
}

/**
 * The most any other live player could have committed on this street once they call or shove: their chips behind
 * plus what they already put in. Null when a stack is unknown.
 */
export function largestOtherCommitment(state: TableState, seat: number): Units | null {
  const others = state.seats.filter((s) => s.seat !== seat && !s.folded);
  if (others.some((s) => s.stack === null)) return null;
  return Math.max(0, ...others.map((s) => (s.stack as number) + s.street));
}

export function startingEffectiveStack(hand: HandRecord, seat: number): Units | null {
  const me = hand.seats.find((s) => s.seat === seat);
  if (!me || me.stack === null) return null;
  const others = hand.seats.filter((s) => s.seat !== seat);
  if (others.some((s) => s.stack === null)) return null;
  return Math.min(me.stack, Math.max(0, ...others.map((s) => s.stack as number)));
}

function validateSetup(hand: HandRecord): string[] {
  const errors: string[] = [];
  const { tableSize, blinds } = hand.settings;
  if (!Number.isInteger(tableSize) || tableSize < 2 || tableSize > 10) errors.push('Table size must be 2–10 players');
  if (hand.seats.length !== tableSize) errors.push('Every seat at the table needs an entry');
  hand.seats.forEach((s, i) => {
    if (s.seat !== i + 1) errors.push('Seats must be numbered 1..table size in order');
    if (s.stack !== null && (!Number.isInteger(s.stack) || s.stack <= 0)) errors.push(`Seat ${s.seat}: stack must be a positive whole amount or unknown`);
  });
  if (!Number.isInteger(hand.buttonSeat) || hand.buttonSeat < 1 || hand.buttonSeat > tableSize) errors.push('Choose the button seat');
  if (hand.vacantPositions && (hand.settings.game.type !== 'tournament' || tableSize < 3 ||
      tableSize + Number(hand.vacantPositions.deadButton) + Number(hand.vacantPositions.deadSmallBlind) > 10)) {
    errors.push('Vacant button and blind positions require a multiway tournament table');
  }
  if (!Number.isInteger(hand.heroSeat) || hand.heroSeat < 1 || hand.heroSeat > tableSize) errors.push('Choose the hero seat');
  for (const [k, v] of Object.entries({ 'Small blind': blinds.sb, 'Big blind': blinds.bb, Ante: blinds.ante })) {
    if (!Number.isInteger(v) || v < 0) errors.push(`${k} must be a whole, non-negative amount`);
  }
  if (blinds.bb <= 0) errors.push('Big blind must be more than zero');
  if (blinds.sb > blinds.bb) errors.push('Small blind cannot exceed the big blind');
  return [...new Set(errors)];
}

function validateCards(hand: HandRecord): Issue[] {
  const issues: Issue[] = [];
  const seen = new Map<string, string>();
  const note = (card: MaybeCard, where: string) => {
    if (card === null) return;
    if (!isCard(card)) {
      issues.push({ level: 'error', message: `${where}: "${card}" is not a card` });
      return;
    }
    const prior = seen.get(card);
    if (prior) issues.push({ level: 'error', message: `${card} appears twice (${prior} and ${where})` });
    else seen.set(card, where);
  };
  for (const [seat, cards] of Object.entries(hand.holeCards)) {
    const n = Number(seat);
    if (!hand.seats.some((s) => s.seat === n)) {
      issues.push({ level: 'error', message: `Hole cards recorded for missing seat ${seat}` });
      continue;
    }
    cards.forEach((c) => note(c, `seat ${seat}`));
  }
  if (hand.board.length > 5) issues.push({ level: 'error', message: 'The board has more than five cards' });
  hand.board.forEach((c, i) => note(c, `board card ${i + 1}`));
  const hero = hand.holeCards[String(hand.heroSeat)];
  if (!hero || hero.some((c) => c === null)) issues.push({ level: 'warning', message: "Hero's hole cards are not fully known" });
  return issues;
}

export function replayHand(hand: HandRecord, fmt: (u: Units) => string = String): Replay {
  const setupErrors = validateSetup(hand);
  const size = hand.settings.tableSize;
  const positions = setupErrors.length ? {} : positionNames(hand.buttonSeat, size, hand.vacantPositions);
  const empty: Replay = {
    ok: false,
    setupErrors,
    issues: [],
    positions,
    forcedPosts: {},
    frames: [],
    actions: hand.actions.map((action, index) => ({
      index, action, status: 'blocked', message: 'Fix the table setup first', street: null, before: null, legal: null, added: 0, to: 0, allIn: false,
    })),
    final: null,
    next: null,
    boardMissing: 0,
    status: 'invalid',
    unrecordedRemainder: false,
    outcome: null,
  };
  if (setupErrors.length) return empty;

  const issues = validateCards(hand);
  const { sb, bb, ante, anteType } = hand.settings.blinds;
  const state: TableState = {
    phase: 'preflop',
    seats: hand.seats.map((s) => ({
      seat: s.seat, name: s.name, position: positions[s.seat], startStack: s.stack, stack: s.stack,
      street: 0, total: 0, ante: 0, folded: false, allIn: false, acted: false, actedAtRaise: 0,
    })),
    currentBet: bb,
    lastRaise: bb,
    raiseCount: 0,
    toAct: null,
    dead: 0,
    winner: null,
  };

  // Forced bets: per-player antes first; a big-blind ante comes after the blind.
  const sbS = sbSeat(hand.buttonSeat, size);
  const bbS = bbSeat(hand.buttonSeat, size, hand.vacantPositions);
  if (anteType === 'each' && ante > 0) state.seats.forEach((s) => post(s, ante, 'ante'));
  if (!hand.vacantPositions?.deadSmallBlind) post(seatOf(state, sbS), sb, 'blind');
  post(seatOf(state, bbS), bb, 'blind');
  if (anteType === 'bb' && ante > 0) state.dead += post(seatOf(state, bbS), ante, 'deadAnte');
  const forcedPosts = contributions(state, hand);
  state.toAct = nextToAct(state, bbS);

  const frames: Frame[] = [];
  const pushFrame = (kind: FrameKind, label: string, actionIndex: number | null) => {
    const snap = clone(state);
    frames.push({
      kind, label, actionIndex, state: snap, legal: legalOptions(snap, bb),
      boardVisible: boardCardsForStreet(snap.phase === 'complete' ? lastStreetPhase : snap.phase),
      pots: computePots(snap), potTotal: potTotal(snap),
    });
  };
  let lastStreetPhase: Phase = 'preflop';
  const forcedText = [
    anteType !== 'none' && ante > 0 ? (anteType === 'bb' ? `BB ante ${fmt(ante)}` : `antes ${fmt(ante)} each`) : null,
    hand.vacantPositions?.deadSmallBlind ? `big blind ${fmt(bb)}` : `blinds ${fmt(sb)}/${fmt(bb)}`,
  ].filter(Boolean).join(', ');
  pushFrame('start', `Preflop — ${forcedText} posted${hand.vacantPositions?.deadSmallBlind ? ' · no small blind' : ''}${hand.vacantPositions?.deadButton ? ' · dead button' : ''}`, null);

  const advanceIfClosed = () => {
    while (state.toAct === null && state.phase !== 'complete' && state.phase !== 'showdown') {
      const returned = returnUncalled(state);
      if (returned) {
        frames[frames.length - 1].label += ` · ${fmt(returned.amount)} uncalled returned to ${positions[returned.seat]}`;
        const last = frames[frames.length - 1];
        last.state = clone(state);
        last.pots = computePots(last.state);
        last.potTotal = potTotal(last.state);
        last.legal = null;
      }
      const live = state.seats.filter((s) => !s.folded);
      if (live.length === 1) {
        lastStreetPhase = state.phase;
        state.phase = 'complete';
        state.winner = live[0].seat;
        pushFrame('end', `${positions[live[0].seat]} wins ${fmt(potTotal(state))} uncontested`, null);
        return;
      }
      const idx = STREETS.indexOf(state.phase as Street);
      if (idx === STREETS.length - 1) {
        state.phase = 'showdown';
        lastStreetPhase = 'river';
        pushFrame('end', `Showdown for ${fmt(potTotal(state))}`, null);
        return;
      }
      state.phase = STREETS[idx + 1];
      lastStreetPhase = state.phase;
      state.currentBet = 0;
      state.lastRaise = bb;
      state.raiseCount = 0;
      state.seats.forEach((s) => {
        s.street = 0;
        s.acted = false;
        s.actedAtRaise = 0;
      });
      state.toAct = nextToAct(state, hand.buttonSeat);
      const need = boardCardsForStreet(state.phase);
      const cards = hand.board.slice(need === 3 ? 0 : need - 1, need);
      const runout = state.toAct === null ? ' (no betting: players all-in)' : '';
      const cardText = hand.board.length >= need ? cards.map((c) => c ?? '??').join(' ') : 'cards not entered';
      pushFrame('street', `${state.phase[0].toUpperCase()}${state.phase.slice(1)}: ${cardText}${runout}`, null);
    }
  };
  advanceIfClosed();

  const results: ActionResult[] = [];
  let failed = false;
  hand.actions.forEach((action, index) => {
    if (failed) {
      results.push({ index, action, status: 'blocked', message: 'Depends on an earlier action that is no longer possible', street: null, before: null, legal: null, added: 0, to: 0, allIn: false });
      return;
    }
    const street = STREETS.includes(state.phase as Street) ? (state.phase as Street) : null;
    const before = clone(state);
    const legal = legalOptions(state, bb);
    const error = checkAction(state, legal, action, fmt);
    if (error) {
      failed = true;
      results.push({ index, action, status: 'invalid', message: error, street, before, legal, added: 0, to: 0, allIn: false });
      issues.push({ level: 'error', message: `Action ${index + 1}: ${error}`, actionIndex: index });
      return;
    }
    if (street && street !== 'preflop' && hand.board.length < boardCardsForStreet(street)) {
      issues.push({ level: 'warning', message: `Action ${index + 1}: ${street} cards were not entered`, actionIndex: index });
    }
    const applied = applyAction(state, action);
    state.toAct = nextToAct(state, action.seat);
    results.push({ index, action, status: 'ok', message: null, street, before, legal, ...applied });
    pushFrame('action', describeAction(positions[action.seat], action, applied, fmt), index);
    advanceIfClosed();
  });

  const reachedStreet = state.phase === 'complete' ? lastStreetPhase : state.phase;
  const boardNeed = boardCardsForStreet(reachedStreet);
  const boardMissing = Math.max(0, boardNeed - hand.board.length);
  if (!failed && hand.board.length > boardNeed) {
    issues.push({ level: 'warning', message: `The board has ${hand.board.length} cards but the hand only reached the ${reachedStreet}` });
  }
  if (hand.decisionPoint !== null) {
    const r = results[hand.decisionPoint];
    const dpState = r ? r.before : !failed ? state : null;
    if (hand.decisionPoint > hand.actions.length || (dpState && dpState.toAct !== hand.heroSeat)) {
      issues.push({ level: 'error', message: 'The decision point is not a spot where the hero acts' });
    }
  }
  const finished = state.phase === 'complete' || state.phase === 'showdown';
  const hasErrors = issues.some((i) => i.level === 'error');
  const outcome = hasErrors ? null : resolveOutcome(hand, state);
  if (outcome?.kind === 'showdown') frames[frames.length - 1].label = outcomeSummary(outcome, positions, fmt);
  return {
    ok: !hasErrors,
    setupErrors,
    issues,
    positions,
    forcedPosts,
    frames,
    actions: results,
    final: clone(state),
    next: failed ? null : legalOptions(state, bb),
    boardMissing: failed ? 0 : boardMissing,
    status: hasErrors ? 'invalid' : finished ? 'complete' : 'partial',
    unrecordedRemainder: !failed && !finished,
    outcome,
  };
}

export function describeAction(position: string, action: HandAction, applied: { added: Units; to: Units; allIn: boolean }, fmt: (u: Units) => string): string {
  const allIn = applied.allIn ? ' (all-in)' : '';
  switch (action.type) {
    case 'fold':
      return `${position} folds`;
    case 'check':
      return `${position} checks`;
    case 'call':
      return `${position} calls ${fmt(applied.added)}${allIn}`;
    case 'bet':
      return `${position} bets ${fmt(applied.to)}${allIn}`;
    case 'raise':
      return `${position} raises to ${fmt(applied.to)}${allIn}`;
  }
}
