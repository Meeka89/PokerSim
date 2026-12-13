import { chartActionAmount, classFrequencies, matchChart, uncoveredReason, type ChartRevision } from './charts.ts';
import { preflopDecisions, type PreflopDecision } from './decisions.ts';
import { formatBB } from './money.ts';
import { describeAction, replayHand, type ActionResult } from './replay.ts';
import { UNITS_PER_BB, type HandRecord, type Units } from './types.ts';

export const STAT_NAMES = {
  vpip: 'VPIP', pfr: 'PFR', threeBet: '3-bet', foldToThreeBet: 'Fold to 3-bet', flopCBet: 'Flop c-bet',
} as const;
export type Stat = keyof typeof STAT_NAMES;
/**
 * Real: logged hands from a fully recorded session. Picked: logged hands chosen for review, usually losses, which describe
 * only what was picked. Fresh and targeted: simulated practice.
 */
export type HandSample = 'real' | 'picked' | 'fresh' | 'targeted';

export interface StatOpportunity {
  stat: Stat;
  counted: boolean;
  actionIndex: number;
  action: string;
  /** Starting effective stack at the opportunity. */
  depth: Units | null;
}

export interface ObservedDecision extends PreflopDecision {
  legalRaise: { min: Units; max: Units | null } | null;
}

export interface ObservedHand {
  id: string;
  label: string;
  sample: HandSample;
  playedAt: string | null;
  createdAt: string;
  gameType: HandRecord['settings']['game']['type'];
  heroPosition: string;
  decisions: ObservedDecision[];
  opportunities: StatOpportunity[];
}

function effectiveDepth(result: ActionResult, opponent?: number): Units | null {
  const seats = result.before!.seats;
  const hero = seats.find((seat) => seat.seat === result.action.seat)!;
  const opponents = seats.filter((seat) => !seat.folded && seat.seat !== hero.seat && (opponent === undefined || seat.seat === opponent));
  if (hero.startStack === null || !opponents.length || opponents.some((seat) => seat.startStack === null)) return null;
  return Math.min(hero.startStack, Math.max(...opponents.map((seat) => seat.startStack!)));
}

function knownAggressionOpportunity(result: ActionResult | undefined): result is ActionResult {
  return !!result?.legal?.canAggress && result.legal.maxTo !== null &&
    !!result.before?.seats.some((seat) => seat.seat !== result.action.seat && !seat.folded && !seat.allIn && seat.stack !== null);
}

/** Uses replay-validated actions and only the player-controlled part of a practice hand. */
export function observeHand(hand: HandRecord): ObservedHand | null {
  if (hand.origin.kind === 'simulated' && hand.origin.start.kind === 'tournament') return null;
  const { origin, heroSeat } = hand;
  const sample: HandSample = origin.kind === 'real' ? origin.selection === 'session' ? 'real' : 'picked'
    : origin.kind === 'simulated' && origin.start.kind === 'fresh' ? 'fresh' : 'targeted';
  const start = origin.kind === 'real' ? 0 : origin.kind === 'practice' ? origin.sourceActionIndex
    : origin.firstHeroAction !== null && origin.start.kind === 'hand' ? Math.max(origin.firstHeroAction, origin.start.sourceActionIndex)
    : origin.firstHeroAction;
  if (start === null || !Number.isInteger(start) || start < 0 || start >= hand.actions.length) return null;
  const replay = replayHand(hand);
  if (!replay.final) return null;
  const opportunities: StatOpportunity[] = [];
  const validActions = replay.actions.filter((result) => result.status === 'ok');
  const preflop = validActions.filter((result) => result.street === 'preflop');
  const heroPreflop = preflop.filter(({ index, action }) => index >= start && action.seat === heroSeat);
  const firstHero = heroPreflop[0];
  const lastHero = heroPreflop.at(-1);
  const position = replay.positions[heroSeat];
  const add = (stat: Stat, result: ActionResult, counted: boolean, depth: Units | null) => {
    const action = describeAction(position, result.action, result, (amount) => formatBB(amount, hand.settings.blinds.bb));
    opportunities.push({ stat, counted, depth, actionIndex: result.index, action });
  };
  if (firstHero && lastHero) {
    const entry = heroPreflop.find((result) => result.added > 0);
    const raise = heroPreflop.find(({ action }) => action.type === 'raise');
    // An unresolved call or check still leaves open the possibility of a later raise.
    if (raise || lastHero.allIn || lastHero.action.type === 'fold' || replay.final.phase !== 'preflop') {
      const depth = effectiveDepth(firstHero);
      add('vpip', entry ?? lastHero, !!entry, depth);
      add('pfr', raise ?? lastHero, !!raise, depth);
    }
  }

  const raises = preflop.filter(({ action }) => action.type === 'raise');
  const [opener, threeBettor] = raises;
  if (opener && opener.action.seat !== heroSeat) {
    const opportunity = heroPreflop.find((result) => result.index > opener.index && (!threeBettor || result.index <= threeBettor.index));
    if (knownAggressionOpportunity(opportunity)) {
      add('threeBet', opportunity, opportunity.action.type === 'raise', effectiveDepth(opportunity, opener.action.seat));
    }
  }
  if (opener?.action.seat === heroSeat && threeBettor && !preflop.some(({ index, action }) => index < opener.index && action.type === 'call')) {
    const fourBettor = raises[2];
    const response = heroPreflop.find(({ index }) => index > threeBettor.index && (!fourBettor || index <= fourBettor.index));
    if (response?.legal?.canFold) add('foldToThreeBet', response, response.action.type === 'fold', effectiveDepth(response, threeBettor.action.seat));
  }
  if (raises.at(-1)?.action.seat === heroSeat) {
    const flop = validActions.filter((result) => result.street === 'flop');
    const firstBet = flop.find(({ action }) => action.type === 'bet');
    const opportunity = flop.find(({ index, action }) => index >= start && action.seat === heroSeat && (!firstBet || index <= firstBet.index));
    if (knownAggressionOpportunity(opportunity)) {
      add('flopCBet', opportunity, opportunity.action.type === 'bet', effectiveDepth(opportunity));
    }
  }

  const decisions = preflopDecisions(hand, replay).filter((decision) => decision.actionIndex >= start).map((decision): ObservedDecision => {
    const legal = replay.actions[decision.actionIndex].legal;
    const normalized = (amount: Units) => amount * UNITS_PER_BB / hand.settings.blinds.bb;
    const legalRaise = legal?.minTo == null ? null : { min: normalized(legal.minTo), max: legal.maxTo === null ? null : normalized(legal.maxTo) };
    return { ...decision, legalRaise };
  });
  if (!opportunities.length && !decisions.length) return null;
  return { id: hand.id, label: hand.label, sample, playedAt: hand.playedAt, createdAt: hand.createdAt,
    gameType: hand.settings.game.type, heroPosition: position, decisions, opportunities };
}

export interface BlindDefenseReview {
  decision: ObservedDecision;
  chartFold: number;
}

/** Compares recorded hands with the selected current chart. The chart's fold mix is weighted by the actual hands dealt. */
export function blindDefense(decisions: ObservedDecision[], revisions: ChartRevision[]) {
  const charts = revisions.map(({ chart }) => chart);
  const byChart = new Map(revisions.map((entry) => [entry.chart.id, entry]));
  const groups = new Map<string, { reference: ChartRevision; reviews: BlindDefenseReview[]; folds: number; chartFoldTotal: number }>();
  const uncovered: { decision: ObservedDecision; reason: string }[] = [];
  for (const decision of decisions) {
    const { spot, handClass, legalRaise } = decision;
    if (spot?.scenario !== 'vs-open' || spot.heroPosition !== 'BB' || spot.villainPosition !== 'BTN') continue;
    if (!handClass) {
      uncovered.push({ decision, reason: 'Hero cards missing or invalid' });
      continue;
    }
    const match = matchChart(charts, spot, (chart, depthDifference) => {
      const mix = classFrequencies(chart, handClass);
      return chart.options.every((option) => {
        if (option.to === null || mix[option.key] <= 0) return true;
        const to = chartActionAmount(option, chart.spot, legalRaise?.max ?? null, undefined, depthDifference);
        return !!legalRaise && to !== null && to >= legalRaise.min && (legalRaise.max === null || to <= legalRaise.max);
      });
    });
    if (!match) {
      const reason = matchChart(charts, spot) ? 'Chart suggests a raise unavailable at this decision' : uncoveredReason(charts, spot);
      uncovered.push({ decision, reason });
      continue;
    }
    const chartFold = classFrequencies(match.chart, handClass).fold ?? 0;
    const id = match.chart.id;
    let group = groups.get(id);
    if (!group) {
      group = { reference: byChart.get(id)!, reviews: [], folds: 0, chartFoldTotal: 0 };
      groups.set(id, group);
    }
    group.reviews.push({ decision, chartFold });
    if (decision.action.kind === 'fold') group.folds += 1;
    group.chartFoldTotal += chartFold;
  }
  return { groups: [...groups.values()], uncovered };
}
