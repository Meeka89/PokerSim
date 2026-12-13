import { countRunouts, samplePreflopRunouts, type ShowdownProbabilities } from './allInEquity.ts';
import { ALL_CARDS, boardCardsForStreet } from './cards.ts';
import { classFrequencies, rangeOptionForAction, type ChartRevision } from './charts.ts';
import { seededRandom } from './drill.ts';
import { evaluate, rankValue } from './evaluator.ts';
import { formatBB } from './money.ts';
import { observedActionFrequency, profileActionFrequencies, type ProfileRevision } from './opponents.ts';
import { seatAfter } from './positions.ts';
import { cardsToClass } from './range.ts';
import { computePots, effectiveStack, largestOtherCommitment, potTotal, replayHand, type Replay } from './replay.ts';
import { splitPot } from './showdown.ts';
import { opponentView } from './sim.ts';
import { isClosingAllIn, tournamentIcmFacts, tournamentIcmProblem, type HeadsUpCall, type TournamentIcmContext } from './tournamentIcm.ts';
import type { Card, HandAction, HandRecord, OpponentType, PracticeDecisionReview, Street } from './types.ts';

export interface DecisionReferences {
  charts: ChartRevision[];
  profiles?: Partial<Record<OpponentType, ProfileRevision>>;
  opponentCharts?: ChartRevision[];
  startingChart?: ChartRevision;
  tournamentIcm?: TournamentIcmContext;
  /** Chart revisions that saved grades used, for recalculating them under the current rules. */
  gradedCharts?: ChartRevision[];
}

const percent = (value: number) => `${(100 * value).toFixed(1)}%`;

function texture(board: Card[]): string {
  const ranks = new Set(board.map(rankValue));
  const mostSuited = Math.max(...board.map((card) => board.filter((other) => other[1] === card[1]).length));
  return [
    ranks.size < board.length ? 'Paired' : 'Unpaired',
    mostSuited >= 3 ? `${mostSuited} cards of one suit` : mostSuited === 2 ? 'Two cards of one suit' : 'Rainbow',
  ].join(' · ');
}

/** Build hand likelihoods from public actions using the references that actually drove the opponent. */
function modeledRange(hand: HandRecord, before: Replay, seat: number, hero: [Card, Card], board: Card[], references: DecisionReferences) {
  const origin = hand.origin.kind === 'simulated' ? hand.origin : null;
  let profile: ProfileRevision | undefined;
  if (origin) {
    const opponent = origin.opponents.find((entry) => entry.seat === seat);
    profile = opponent && references.profiles?.[opponent.type];
    if (!opponent || !profile || profile.revision !== opponent.profileRevision) return null;
    if (origin.start.kind === 'hand' && hand.actions.length < origin.start.sourceActionIndex) return null;
  } else {
    // A logged hand: the real opponent is modeled by the type assigned to the seat, under the profile revision supplied.
    const type = hand.seats.find((entry) => entry.seat === seat)?.type;
    profile = type && references.profiles?.[type];
    if (!profile) return null;
  }
  const actions = before.actions.filter((row) => row.status === 'ok' && row.action.seat === seat);
  const weights: ((cards: [Card, Card]) => number)[] = [];
  const chartLabels = new Set<string>();
  let sized = false;
  for (const row of actions) {
    const snapshot = origin?.opponentChartActions?.find((entry) => entry.actionIndex === row.index);
    if (snapshot) {
      const chart = (references.opponentCharts ?? references.charts).find(({ chart, revision }) =>
        chart.id === snapshot.chartId && revision === snapshot.chartRevision)?.chart;
      const option = chart && row.legal && rangeOptionForAction(chart, row.legal, row.action, hand.settings.blinds.bb, snapshot.depthDifference,
        row.before ? largestOtherCommitment(row.before, seat) : null);
      if (!chart || !option) return null;
      chartLabels.add(`${chart.name} · rev ${snapshot.chartRevision}`);
      weights.push((cards) => (classFrequencies(chart, cardsToClass(...cards))[option.key] ?? 0) / 100);
      continue;
    }
    const historicalSpot = {
      ...hand, holeCards: { [seat]: hero }, board: board.slice(0, boardCardsForStreet(row.street!)),
      actions: hand.actions.slice(0, row.index),
    };
    const replay = replayHand(historicalSpot);
    if (!replay.next || replay.next.seat !== seat) return null;
    const view = opponentView(historicalSpot, replay, seat);
    // Weight by the chance of this exact action and amount: a profile that sizes bets by strength reveals that strength.
    // Actions copied from a logged hand were sized by a real player, and profile preflop sizes never depend on the hole
    // cards, so in those cases only the action type carries range information.
    const logged = !origin || (origin.start.kind === 'hand' && row.index < origin.start.sourceActionIndex) || row.street === 'preflop';
    // Compare the final amount after the rules engine capped it at the stack.
    const observed = row.action.type === 'bet' || row.action.type === 'raise' ? { ...row.action, to: row.to } : row.action;
    if (!logged && (observed.type === 'bet' || observed.type === 'raise')) sized = true;
    weights.push((cards) => {
      const choices = profileActionFrequencies(profile.profile, { ...view, holeCards: cards });
      return (logged ? choices.filter(({ action }) => action.type === row.action.type).reduce((sum, { frequency }) => sum + frequency, 0)
        : observedActionFrequency(choices, observed)) / 100;
    });
  }
  const known = new Set([...hero, ...board]);
  const deck = ALL_CARDS.filter((card) => !known.has(card));
  const combos: { cards: [Card, Card]; weight: number }[] = [];
  for (let i = 0; i < deck.length; i++) {
    for (let j = i + 1; j < deck.length; j++) {
      const cards: [Card, Card] = [deck[i], deck[j]];
      let weight = 1;
      for (const probability of weights) {
        weight *= probability(cards);
        if (weight === 0) break;
      }
      if (weight > 0) combos.push({ cards, weight });
    }
  }
  const assumed = profile;
  return combos.length ? { combos, profile: assumed, chartLabels: [...chartLabels], logged: !origin, sized, unexplained: undefined }
    : { unexplained: `No hand in the ${assumed.profile.name} model (revision ${assumed.revision}) takes the opponent’s recorded actions${origin ? ' at these sizes' : ''}, so no equity estimate is available.` };
}

type ModeledRange = Extract<NonNullable<ReturnType<typeof modeledRange>>, { combos: unknown }>;

const PREFLOP_TRIALS = 200_000;

function showdownProbabilities(hero: [Card, Card], board: Card[], range: ModeledRange): ShowdownProbabilities {
  if (board.length === 0) return samplePreflopRunouts([...hero].sort() as [Card, Card], range.combos, PREFLOP_TRIALS, seededRandom(4879));
  let samples = 0;
  let win = 0;
  let tie = 0;
  let lose = 0;
  for (const { cards, weight } of range.combos) {
    const runouts = countRunouts({ hero, opponent: cards, board });
    samples += weight * runouts.boards;
    win += weight * runouts.wins;
    tie += weight * runouts.ties;
    lose += weight * (runouts.boards - runouts.wins - runouts.ties);
  }
  return [win / samples, tie / samples, lose / samples];
}

interface CallEstimate {
  odds: number; ev: number; probabilities: ShowdownProbabilities; combos: number; chartLabels: string[]; source: string;
  /** A logged opponent: modeled by the seat's assigned type, with the recorded action types but not their sizes. */
  logged: boolean;
  /** Whether any of the opponent's bet or raise sizes narrowed the range (only sizes the model itself chose do). */
  sized: boolean;
  model: string;
}

function closingCallEquity(
  hand: HandRecord, before: Replay, hero: [Card, Card], board: Card[], opponent: number, pot: number,
  references: DecisionReferences,
): CallEstimate | { unexplained: string } | null {
  const range = modeledRange(hand, before, opponent, hero, board, references);
  if (!range) return null;
  if (range.unexplained !== undefined) return { unexplained: range.unexplained };
  const probabilities = showdownProbabilities(hero, board, range);
  const [win, tie] = probabilities;
  const tieAward = splitPot(pot, [hand.heroSeat, opponent], hand.buttonSeat, hand.settings.tableSize)[hand.heroSeat];
  const odds = win + tie / 2;
  const ev = win * pot + tie * tieAward - before.next!.toCall;
  return { odds, ev, probabilities, combos: range.combos.length, chartLabels: range.chartLabels, logged: range.logged, sized: range.sized, model: range.profile.profile.name,
    source: range.logged ? `Assumed ${range.profile.profile.name} opponent model (the seat's type) · revision ${range.profile.revision}`
      : `${range.profile.profile.name} opponent model · revision ${range.profile.revision}` };
}

function headsUpCall(hand: HandRecord, before: Replay, hero: [Card, Card], board: Card[]): HeadsUpCall | null {
  if (!before.next?.canCall) return null;
  const live = before.final!.seats.filter((player) => !player.folded);
  if (live.length !== 2 || live.some((player) => player.stack === null)) return null;
  const opponent = live.find((player) => player.seat !== hand.heroSeat)!.seat;
  const call = replayHand({ ...hand, board, holeCards: { [hand.heroSeat]: hero },
    actions: [...hand.actions, { seat: hand.heroSeat, type: 'call' }] });
  if (!call.final) return null;
  const pots = computePots(call.final);
  return pots.length === 1 && pots[0].amount > 0 && pots[0].eligible.includes(hand.heroSeat) && pots[0].eligible.includes(opponent)
    ? { state: call.final, pot: pots[0].amount, opponent } : null;
}

function chipEvFact(hand: HandRecord, ev: number) {
  return { label: 'Modeled call EV vs fold', value: `${ev > 0 ? '+' : ''}${formatBB(ev, hand.settings.blinds.bb)} before rake` };
}

export function preflopIcmFacts(hand: HandRecord, before: Replay, action: HandAction,
  hero: [Card, Card], references: DecisionReferences) {
  const context = references.tournamentIcm;
  if (!context || (action.type !== 'call' && action.type !== 'fold')) return;
  const call = headsUpCall(hand, before, hero, []);
  if (!call || !isClosingAllIn(call)) return;
  const modeled = tournamentIcmProblem(context) ? null : closingCallEquity(hand, before, hero, [], call.opponent, call.pot, references);
  const estimate = modeled && !('unexplained' in modeled) ? modeled : null;
  const facts = tournamentIcmFacts(hand, hero, [], call, estimate?.probabilities, context,
    estimate ? `${PREFLOP_TRIALS.toLocaleString()} sampled boards against ${estimate.combos} combos weighted by the opponent's prior actions · ${estimate.source}` : undefined);
  if (estimate) facts.unshift(chipEvFact(hand, estimate.ev), { label: 'Modeled showdown equity', value: percent(estimate.odds) });
  if (modeled && 'unexplained' in modeled) facts.unshift({ label: 'Modeled showdown equity', value: 'Unavailable' }, { label: 'Why', value: modeled.unexplained });
  if (estimate?.chartLabels.length) facts.push({ label: 'Opponent charts', value: estimate.chartLabels.join(' · ') });
  return facts;
}

export function reviewPostflop(
  hand: HandRecord, before: Replay, action: HandAction, hero: [Card, Card], board: Card[], references: DecisionReferences,
): Pick<PracticeDecisionReview, 'kind' | 'frequency' | 'alternatives' | 'reference' | 'explanation' | 'facts'> {
  const state = before.final!;
  const legal = before.next!;
  const bb = hand.settings.blinds.bb;
  const fmt = (units: number) => formatBB(units, bb);
  const street = state.phase as Street;
  const live = state.seats.filter((player) => !player.folded);
  const pot = potTotal(state);
  const effective = effectiveStack(state, hand.heroSeat);
  const made = evaluate([...hero, ...board]);
  const last = before.actions.findLast((row) => row.status === 'ok' && row.street === street && (row.action.type === 'bet' || row.action.type === 'raise'));
  const first = before.actions.find((row) => row.status === 'ok' && row.street === street)?.before ?? state;
  const startingPot = potTotal(first);
  const startingEffective = effectiveStack(first, hand.heroSeat);
  const order = Array.from({ length: state.seats.length }, (_, i) => seatAfter(hand.buttonSeat, i + 1, state.seats.length));
  const lastLive = order.findLast((seat) => live.some((player) => player.seat === seat && !player.allIn));
  const position = `${legal.position} · ${live.length === 2 ? 'Heads-up pot' : `${live.length}-way pot`}`;
  const facts = [
    { label: 'Hand on this street', value: made.label },
    { label: 'Board', value: texture(board) },
    { label: 'Position', value: lastLive === hand.heroSeat && live.some((player) => player.seat !== hand.heroSeat && !player.allIn)
      ? `${position} · acts last` : position },
    { label: 'Pot before decision', value: fmt(pot) },
  ];
  if (effective !== null) facts.push({ label: 'Effective stack this street', value: fmt(effective) });
  if (startingEffective !== null && startingPot > 0) {
    facts.push({ label: 'SPR at start of street', value: (startingEffective / startingPot).toFixed(2) });
  }
  if (last?.action.type === 'bet' && last.before && potTotal(last.before) > 0) {
    facts.push({ label: 'Bet faced', value: `${fmt(last.added)} · ${percent(last.added / potTotal(last.before))} pot` });
  }
  if (action.type === 'bet' && action.to !== undefined && pot > 0) {
    facts.push({ label: 'Your bet size', value: `${percent(action.to / pot)} pot` });
  }
  if (action.type === 'raise' && action.to !== undefined && pot + legal.toCall > 0) {
    facts.push({ label: 'Your raise above the call', value: `${percent((action.to - legal.facing) / (pot + legal.toCall))} of pot after matching` });
  }

  let explanation = 'Compare which worse hands can call and which better hands can fold at the chosen size. Use the board and remaining stacks when comparing bets and checks.';
  let reference = 'Postflop decision evidence';
  if (legal.toCall > 0) {
    facts.push({ label: 'Call cost', value: fmt(legal.toCall) });
    const call = headsUpCall(hand, before, hero, board);
    if (call) {
      facts.push({ label: 'Break-even pot share before rake', value: percent(legal.toCall / call.pot) });
      if (call.state.phase === 'showdown') {
        const modeled = closingCallEquity(hand, before, hero, board, call.opponent, call.pot, references);
        const estimate = modeled && !('unexplained' in modeled) ? modeled : null;
        explanation = 'A call closes the betting. Its value depends on your equity against the opponent’s range.';
        if (modeled && 'unexplained' in modeled) {
          facts.push({ label: 'Modeled showdown equity', value: 'Unavailable' });
          explanation = `A call closes the betting. ${modeled.unexplained}`;
        }
        if (estimate) {
          facts.push({ label: 'Modeled showdown equity', value: percent(estimate.odds) });
          facts.push(chipEvFact(hand, estimate.ev));
          if (estimate.chartLabels.length) facts.push({ label: 'Opponent charts', value: estimate.chartLabels.join(' · ') });
          reference = estimate.source;
          explanation = estimate.logged
            ? `The call closes the betting. The estimate enumerates every remaining runout against ${estimate.combos} unblocked combos weighted by how likely the ${estimate.model} model is to take each recorded action. A real player chose these sizes, so only the action types narrow the range. The opponent's type is an assumption you set on the seat; change it to see whether the verdict holds. Chip EV is shown in BB.`
            : `The call closes the betting. The estimate enumerates every remaining runout against ${estimate.combos} unblocked combos weighted by the likelihood of the opponent’s prior actions${estimate.sized ? ', including each bet size,' : ''} under the saved assumptions.${estimate.sized ? '' : ' The opponent’s bets were copied from a logged hand or made preflop, so only the action types narrow the range.'} Chip EV is shown in BB.`;
        }
        if (references.tournamentIcm && isClosingAllIn(call) && (action.type === 'call' || action.type === 'fold')) {
          facts.push(...tournamentIcmFacts(hand, hero, board, call, estimate?.probabilities, references.tournamentIcm,
            estimate ? `All remaining runouts against ${estimate.combos} combos weighted by the opponent's prior actions · ${estimate.source}` : undefined));
        }
      } else {
        explanation = 'The break-even share describes the immediate price in the pot. Future betting can change how much equity you realize.';
      }
    } else {
      explanation = 'Use the call cost and remaining stacks to assess the decision. A multiway pot, a side pot, or an unknown stack can change which chips you are eligible to win.';
    }
  }
  return { kind: 'postflop', frequency: null, alternatives: [], reference, explanation, facts };
}
