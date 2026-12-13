import type { RunoutCounts, RunoutInput } from './allInEquity.ts';
import { isCard } from './cards.ts';
import type { HandSample } from './observed.ts';
import { replayHand, type Replay } from './replay.ts';
import { contributions, splitPot } from './showdown.ts';
import type { HandRecord, Units } from './types.ts';

export interface AllInResult {
  cards: RunoutInput;
  street: 'preflop' | 'flop' | 'turn';
  contributed: Units;
  winAward: Units;
  lossAward: Units;
  tieAward: Units;
}

export interface PracticeResult {
  id: string;
  label: string;
  game: HandRecord['settings']['game']['type'];
  sample: Exclude<HandSample, 'real' | 'picked'>;
  tableSetup: 'random' | 'custom' | null;
  heroPosition: string;
  forcedPosts: Units;
  net: Units;
  bigBlind: Units;
  allIn: AllInResult | null;
}

function allInResult(hand: HandRecord, replay: Replay): AllInResult | null {
  if (replay.outcome?.kind !== 'showdown') return null;
  const close = replay.frames.find(({ state, boardVisible }) => {
    if (boardVisible === 5 || state.toAct !== null) return false;
    const live = state.seats.filter((seat) => !seat.folded);
    return live.length === 2 && live.some((seat) => seat.allIn) && live.some(({ seat }) => seat === hand.heroSeat);
  });
  if (!close) return null;
  const street = close.state.phase;
  if (street !== 'preflop' && street !== 'flop' && street !== 'turn') return null;
  const other = close.state.seats.find(({ seat, folded }) => !folded && seat !== hand.heroSeat)!.seat;
  const hero = hand.holeCards[hand.heroSeat];
  const opponent = hand.holeCards[other];
  const board = hand.board.slice(0, close.boardVisible);
  if (!hero || !isCard(hero[0]) || !isCard(hero[1]) || !opponent || !isCard(opponent[0]) || !isCard(opponent[1]) ||
      board.length !== close.boardVisible || !board.every(isCard)) return null;

  let winAward = 0;
  let lossAward = 0;
  let tieAward = 0;
  for (const { eligible, amount } of close.pots) {
    if (!eligible.includes(hand.heroSeat)) continue;
    winAward += amount;
    if (eligible.length === 1) lossAward += amount;
    tieAward += splitPot(amount, eligible, hand.buttonSeat, hand.settings.tableSize)[hand.heroSeat];
  }
  return { cards: { hero: [hero[0], hero[1]], opponent: [opponent[0], opponent[1]], board }, street,
    contributed: contributions(close.state, hand)[hand.heroSeat], winAward, lossAward, tieAward };
}

/** Whole-hand results, including the prefix of a targeted practice hand. */
export function practiceResult(hand: HandRecord): PracticeResult | null {
  if (hand.origin.kind === 'real') return null;
  if (hand.origin.kind === 'simulated' && hand.origin.start.kind === 'tournament') return null;
  const replay = replayHand(hand);
  const net = replay.outcome?.net?.[hand.heroSeat];
  if (net === undefined) return null;
  const fresh = hand.origin.kind === 'simulated' && hand.origin.start.kind === 'fresh' ? hand.origin.start : null;
  return { id: hand.id, label: hand.label, game: hand.settings.game.type, sample: fresh ? 'fresh' : 'targeted',
    tableSetup: fresh ? (fresh.random ? 'random' : 'custom') : null, heroPosition: replay.positions[hand.heroSeat],
    forcedPosts: replay.forcedPosts[hand.heroSeat], net,
    bigBlind: hand.settings.blinds.bb, allIn: allInResult(hand, replay) };
}

export type ResultsBasis = 'net' | 'after-posts';

/** After posting, the starting stack is smaller by exactly the amount paid. */
export function practiceResultBB({ forcedPosts, bigBlind }: PracticeResult, net: Units, basis: ResultsBasis): number {
  return (net + (basis === 'after-posts' ? forcedPosts : 0)) / bigBlind;
}

export function allInAdjustedNet({ contributed, winAward, lossAward, tieAward }: AllInResult, { boards, wins, ties }: RunoutCounts): Units {
  const losses = boards - wins - ties;
  return (winAward * wins + lossAward * losses + tieAward * ties) / boards - contributed;
}
