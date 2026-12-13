import { CURRENT_FORMAT_VERSION } from '../src/engine/hand.ts';
import type { DrillResultInput } from '../src/engine/attempts.ts';
import { isCard } from '../src/engine/cards.ts';
import { OPTION_KINDS, SCENARIOS, validateChart, type Chart, type OptionKind, type Scenario } from '../src/engine/charts.ts';
import { profileProblems, type OpponentProfile } from '../src/engine/opponents.ts';
import { OPPONENT_TYPES, TOURNAMENT_FORMAT_LABELS, UNITS_PER_BB, type GameSettings, type HandAction, type HandRecord, type OpponentType } from '../src/engine/types.ts';

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const integer = (v: unknown) => Number.isSafeInteger(v);
const optionalInteger = (v: unknown) => v === null || integer(v);
const optionalText = (v: unknown) => v === null || typeof v === 'string';

export function isSettings(value: unknown): value is GameSettings {
  if (!object(value) || !object(value.game) || !object(value.blinds)) return false;
  const { game, blinds } = value;
  const validBigBlind = game.type === 'tournament' && game.chipAmounts === true
    ? integer(blinds.bb) && Number(blinds.bb) > 0 : blinds.bb === UNITS_PER_BB;
  if (!integer(value.tableSize) || Number(value.tableSize) < 2 || Number(value.tableSize) > 10 ||
      !optionalInteger(value.defaultStack) || !integer(blinds.sb) || !validBigBlind ||
      !integer(blinds.ante) || typeof blinds.anteType !== 'string' || !['none', 'each', 'bb'].includes(blinds.anteType)) return false;
  if (game.type === 'cash') return object(game.stakes) && integer(game.stakes.sb) && integer(game.stakes.bb);
  return game.type === 'tournament' && (game.chipAmounts === undefined || game.chipAmounts === true) && optionalInteger(game.buyIn) && typeof game.name === 'string' &&
    (game.format === null || (typeof game.format === 'string' && Object.hasOwn(TOURNAMENT_FORMAT_LABELS, game.format))) &&
    optionalInteger(game.level) && optionalInteger(game.playersRemaining);
}

function isOrigin(origin: unknown): origin is HandRecord['origin'] {
  if (!object(origin)) return false;
  if (origin.kind === 'real') return origin.selection === undefined || origin.selection === 'picked' || origin.selection === 'session';
  if (origin.kind === 'practice') return typeof origin.sourceHandId === 'string' && integer(origin.sourceActionIndex);
  if (origin.kind !== 'simulated' || !integer(origin.seed) || !optionalInteger(origin.firstHeroAction) || !object(origin.start)) return false;
  const start = origin.start;
  const random = start.random;
  const freshStart = start.kind === 'fresh' && (random === undefined ||
    (object(random) && (random.opponents === 'mixed' || OPPONENT_TYPES.includes(random.opponents as OpponentType))));
  const startOk = freshStart ||
    (start.kind === 'tournament' && typeof start.tournamentId === 'string' && integer(start.handNumber) && Number(start.handNumber) > 0 &&
      (start.tableNumber === undefined || (integer(start.tableNumber) && Number(start.tableNumber) > 0))) ||
    (start.kind === 'chart' && typeof start.chartId === 'string' && integer(start.chartRevision)) ||
    (start.kind === 'hand' && typeof start.sourceHandId === 'string' && integer(start.sourceActionIndex) &&
      (start.opponentCards === undefined || start.opponentCards === 'sampled' || start.opponentCards === 'shown'));
  const unit = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= -1 && value <= 1;
  const traitsOk = (traits: unknown) => traits === undefined || (object(traits) && unit(traits.loose) && unit(traits.aggressive) && unit(traits.sticky));
  const pressure = origin.pressure;
  const pressureOk = pressure === undefined || (object(pressure) && integer(pressure.playersLeft) && Number(pressure.playersLeft) >= 1 &&
    Array.isArray(pressure.payouts) && pressure.payouts.every(integer) && integer(pressure.averageStack) && integer(pressure.shortestStack));
  return startOk && pressureOk && Array.isArray(origin.opponents) && origin.opponents.every((o) =>
    object(o) && integer(o.seat) && OPPONENT_TYPES.includes(o.type as OpponentType) && integer(o.profileRevision) && traitsOk(o.traits));
}

const frequency = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

function validOpponentChartActions(origin: HandRecord['origin'], actions: unknown[], heroSeat: unknown): boolean {
  if (origin.kind !== 'simulated' || origin.opponentChartActions === undefined) return true;
  const refs = origin.opponentChartActions;
  if (!Array.isArray(refs) || refs.length > actions.length) return false;
  let previousIndex = -1;
  return refs.every((ref) => {
    if (!object(ref) || !integer(ref.actionIndex) || ref.actionIndex <= previousIndex || ref.actionIndex >= actions.length ||
        typeof ref.chartId !== 'string' || !ref.chartId || !integer(ref.chartRevision) || ref.chartRevision < 1 ||
        typeof ref.chartName !== 'string' || !ref.chartName ||
        (ref.referenceTableSize !== undefined && (!integer(ref.referenceTableSize) || ref.referenceTableSize < 2 || ref.referenceTableSize > 10)) ||
        (ref.depthDifference !== undefined && (typeof ref.depthDifference !== 'number' || !Number.isFinite(ref.depthDifference)))) return false;
    previousIndex = ref.actionIndex;
    const action = actions[ref.actionIndex];
    return object(action) && action.seat !== heroSeat && origin.opponents.some(({ seat }) => seat === action.seat);
  });
}

function validDecisionReviews(value: unknown, actions: unknown[], heroSeat: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value) || value.length > actions.length) return false;
  let previousIndex = -1;
  return value.every((review) => {
    if (!object(review) || typeof review.actionIndex !== 'number' || !integer(review.actionIndex) ||
        review.actionIndex <= previousIndex || review.actionIndex >= actions.length) return false;
    previousIndex = review.actionIndex;
    const action = actions[review.actionIndex];
    // A recalculated review is display-only and must never be stored in place of, or beside, the saved grade.
    return object(action) && action.seat === heroSeat && review.recalculated === undefined &&
      typeof review.street === 'string' && ['preflop', 'flop', 'turn', 'river'].includes(review.street) &&
      (review.kind === undefined || ['chart', 'uncovered', 'postflop'].includes(review.kind as string)) &&
      (review.departure === undefined || (review.street === 'preflop' && review.frequency === 0 &&
        (review.departure === 'action' || review.departure === 'sizing'))) &&
      (review.chart === undefined || (object(review.chart) && typeof review.chart.id === 'string' &&
        integer(review.chart.revision) && Number(review.chart.revision) >= 1)) &&
      (review.facts === undefined || (Array.isArray(review.facts) && review.facts.every((fact) =>
        object(fact) && typeof fact.label === 'string' && typeof fact.value === 'string'))) &&
      typeof review.chosen === 'string' && typeof review.reference === 'string' && typeof review.explanation === 'string' &&
      (review.frequency === null || frequency(review.frequency)) &&
      Array.isArray(review.alternatives) && review.alternatives.every((option) =>
        object(option) && typeof option.label === 'string' && frequency(option.frequency));
  });
}

export function isHandAction(value: unknown): value is HandAction {
  return object(value) && integer(value.seat) && typeof value.type === 'string' &&
    ['fold', 'check', 'call', 'bet', 'raise'].includes(value.type) && (value.to === undefined || integer(value.to));
}

// Invalid poker sequences are editable drafts. Validate their document shape before persistence.
export function isHand(value: unknown): value is HandRecord {
  if (!object(value) || value.formatVersion !== CURRENT_FORMAT_VERSION || !isSettings(value.settings)) return false;
  if (!isOrigin(value.origin)) return false;
  return typeof value.id === 'string' && typeof value.label === 'string' && typeof value.notes === 'string' &&
    typeof value.createdAt === 'string' && typeof value.updatedAt === 'string' && optionalText(value.playedAt) &&
    integer(value.buttonSeat) && integer(value.heroSeat) && optionalInteger(value.decisionPoint) &&
    (value.vacantPositions === undefined || (object(value.vacantPositions) &&
      typeof value.vacantPositions.deadButton === 'boolean' && typeof value.vacantPositions.deadSmallBlind === 'boolean')) &&
    Array.isArray(value.seats) && value.seats.every(s => object(s) && integer(s.seat) && typeof s.name === 'string' && optionalInteger(s.stack) && OPPONENT_TYPES.includes(s.type as OpponentType)) &&
    object(value.holeCards) && Object.values(value.holeCards).every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(optionalText)) &&
    Array.isArray(value.board) && value.board.every(optionalText) &&
    Array.isArray(value.actions) && value.actions.every(isHandAction) &&
    validDecisionReviews(value.decisionReviews, value.actions, value.heroSeat) &&
    validOpponentChartActions(value.origin, value.actions, value.heroSeat);
}

const SPOT_KEYS = ['gameType', 'tableSize', 'heroPosition', 'scenario', 'villainPosition', 'depth', 'openTo', 'threeBetTo'];

/** Shape check plus the engine's chart rules (frequencies sum to 100, legal sizes, positions). */
export function chartProblems(value: unknown): string[] {
  if (!object(value) || value.formatVersion !== 1 || typeof value.id !== 'string' || typeof value.name !== 'string' ||
      typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') return ['Body is not a chart record'];
  const { spot, provenance, options, frequencies } = value;
  if (!object(spot) || !SPOT_KEYS.every((k) => k in spot) || typeof spot.heroPosition !== 'string' ||
      !(spot.villainPosition === null || typeof spot.villainPosition === 'string') || !SCENARIOS.includes(spot.scenario as Scenario) ||
      !integer(spot.tableSize) || !integer(spot.depth) || !optionalInteger(spot.openTo) || !optionalInteger(spot.threeBetTo) ||
      !(spot.others === undefined || integer(spot.others))) return ['The chart spot is malformed'];
  if (!object(provenance) || !['starter', 'custom'].includes(provenance.kind as string) || typeof provenance.note !== 'string') return ['The chart provenance is malformed'];
  if (!Array.isArray(options) || !options.every((o) => object(o) && typeof o.key === 'string' && OPTION_KINDS.includes(o.kind as OptionKind) && optionalInteger(o.to))) {
    return ['The chart actions are malformed'];
  }
  if (!object(frequencies) || !Object.values(frequencies).every((f) => object(f) && Object.values(f).every(integer))) return ['The chart frequencies are malformed'];
  return validateChart(value as unknown as Chart);
}

export function isDrillInput(value: unknown): value is DrillResultInput {
  if (!object(value) || typeof value.chartId !== 'string' || !integer(value.chartRevision)) return false;
  const { cards, action } = value;
  return Array.isArray(cards) && cards.length === 2 && cards.every(isCard) && cards[0] !== cards[1] &&
    object(action) && OPTION_KINDS.includes(action.kind as OptionKind) &&
    (action.kind === 'raise' ? integer(action.to) && Number(action.to) > 0 : action.to === null) &&
    optionalInteger(value.seed) && ['all', 'mixed', 'selected', 'retry'].includes(value.dealMode as string) && optionalText(value.retryOf);
}

/** An opponent type update: the id must match the route and stay one of the three types. */
export function profileShapeProblems(value: unknown, id: string): string[] {
  if (!object(value) || value.formatVersion !== 1 || value.id !== id || !OPPONENT_TYPES.includes(id as OpponentType) ||
      typeof value.name !== 'string' || typeof value.description !== 'string' || typeof value.updatedAt !== 'string' || !object(value.assumptions)) {
    return ['Body is not an opponent type for this id'];
  }
  return profileProblems(value as unknown as OpponentProfile);
}
