import { boardCardsForStreet, isCard } from './cards.ts';
import { actionForChartOption, chartActionAmount, classFrequencies, gradeAction, isAllIn, matchChart, namedTableSize, rangeOptionForAction, uncoveredReason, type ChartRevision } from './charts.ts';
import { preflopContext } from './decisions.ts';
import { formatBB } from './money.ts';
import { preflopIcmFacts, reviewPostflop, type DecisionReferences } from './postflopReview.ts';
import { cardsToClass } from './range.ts';
import { checkAction, replayHand, type Replay } from './replay.ts';
import { UNITS_PER_BB, type Card, type ChartDeparture, type HandAction, type HandRecord, type PracticeDecisionReview, type Street } from './types.ts';

function actionLabel(action: HandAction, bb: number): string {
  const verb = action.type[0].toUpperCase() + action.type.slice(1);
  if (action.type === 'raise') return `${verb} to ${formatBB(action.to ?? 0, bb)}`;
  if (action.type === 'bet') return `${verb} ${formatBB(action.to ?? 0, bb)}`;
  return verb;
}

/** Uses the decision frame, which contains only the information available before the action. */
export function reviewPracticeDecision(
  hand: HandRecord, before: Replay, action: HandAction, references: DecisionReferences,
): PracticeDecisionReview | null {
  const state = before.final;
  const legal = before.next;
  if (!state || !legal || legal.seat !== hand.heroSeat || checkAction(state, legal, action, String)) return null;
  const street = state.phase as Street;
  const actionIndex = hand.actions.length;
  const bb = hand.settings.blinds.bb;
  const base = { actionIndex, street, chosen: actionLabel(action, bb) };
  const cards = hand.holeCards[String(hand.heroSeat)];
  const board = hand.board.slice(0, boardCardsForStreet(street));
  if (!cards?.every(isCard) || board.length < boardCardsForStreet(street) || !board.every(isCard) ||
      new Set([...cards, ...board]).size !== cards.length + board.length) {
    return { ...base, kind: 'uncovered', frequency: null, alternatives: [], reference: 'Cards needed', explanation: 'Enter two distinct hero cards and all board cards through this street.' };
  }

  const hero = cards as [Card, Card];
  if (street !== 'preflop') return { ...base, ...reviewPostflop(hand, before, action, hero, board, references) };
  const facts = preflopIcmFacts(hand, before, action, hero, references);
  const preflop = facts ? { ...base, facts } : base;

  const { spot, situation } = preflopContext(hand, before.positions, state, hand.heroSeat, hand.actions);
  const origin = hand.origin.kind === 'simulated' ? hand.origin : null;
  const start = origin?.start.kind === 'chart' && origin.firstHeroAction === actionIndex ? origin.start : null;
  const pinned = start && [references.startingChart, ...references.charts].find((entry) =>
    entry?.chart.id === start.chartId && entry.revision === start.chartRevision);
  const charts = start ? pinned ? [pinned] : [] : references.charts;
  const pool = charts.map((entry) => entry.chart);
  const handClass = cardsToClass(...hero);
  const match = spot && matchChart(pool, spot, (chart, depthDifference) => {
    const frequencies = classFrequencies(chart, handClass);
    return chart.options.every((option) => !frequencies[option.key] ||
      !checkAction(state, legal, actionForChartOption(option, chart.spot, legal, bb, depthDifference), String));
  });
  const revision = charts.find((entry) => entry.chart === match?.chart);
  if (!match || !revision || action.type === 'bet') {
    const reason = start && !pinned ? 'The selected chart revision is unavailable' : !spot ? situation : matchChart(pool, spot)
      ? 'The chart’s supported actions are unavailable with the actual stacks and betting rights'
      : uncoveredReason(pool, spot);
    return { ...preflop, kind: 'uncovered', frequency: null, alternatives: [], reference: 'Preflop chart unavailable', explanation: `${reason}.` };
  }
  const option = rangeOptionForAction(revision.chart, legal, action, bb, match.depthDifference ?? 0);
  const chartSize = action.to === undefined ? null : action.to * UNITS_PER_BB / bb;
  const grade = gradeAction(revision.chart, handClass, { kind: action.type, to: option?.to ?? chartSize }, option?.key ?? null);
  const notes = [grade.explanation, revision.chart.provenance.note];
  const chartShove = option && isAllIn(option, revision.chart.spot)
    ? chartActionAmount(option, revision.chart.spot, legal.maxTo, bb, match.depthDifference ?? 0) : null;
  if (chartShove !== null && action.to !== undefined && action.to > chartShove) {
    notes.push(`Your ${formatBB(action.to, bb)} raise covers the ${formatBB(chartShove, bb)} effective stack, so it counts as the chart’s all-in.`);
  }
  const named = namedTableSize(hand.settings.tableSize, hand.vacantPositions);
  const game = hand.settings.game.type === 'cash' ? 'cash game' : 'tournament';
  if (hand.vacantPositions?.deadButton || hand.vacantPositions?.deadSmallBlind) notes.push(vacancyNote(hand.vacantPositions, named));
  if (revision.chart.spot.tableSize !== named) {
    notes.push(`${named}-player ${game} uses the ${revision.chart.spot.tableSize}-max reference for ${revision.chart.spot.heroPosition}${revision.chart.spot.villainPosition ? ` vs ${revision.chart.spot.villainPosition}` : ''}.`);
  }
  if (match.depthDifference) {
    notes.push(`Chart depth ${formatBB(revision.chart.spot.depth)}. Effective depth at the decision ${formatBB(revision.chart.spot.depth + match.depthDifference)}.`);
  }
  if (spot?.gameType === 'tournament') notes.push('Tournament reference uses chip EV.');
  const alternatives = grade.options.filter((entry) => entry.frequency > 0).map((entry) => {
    const chartOption = revision.chart.options.find((option) => option.key === entry.key)!;
    if (!isAllIn(chartOption, revision.chart.spot)) return entry;
    const amount = actionForChartOption(chartOption, revision.chart.spot, legal, bb, match.depthDifference ?? 0).to;
    if (amount === undefined || amount === chartOption.to! * bb / UNITS_PER_BB) return entry;
    notes.push(`The chart’s ${formatBB(chartOption.to!)} shove is sized to ${formatBB(amount, bb)} at this decision.`);
    // A shove sized to a shorter opponent's stack is still the all-in for every player who can call.
    return { ...entry, label: amount === legal.maxTo ? `All-in (${formatBB(amount, bb)})` : `All-in (${formatBB(amount, bb)} effective)` };
  });
  return {
    ...preflop, kind: 'chart', chart: { id: revision.chart.id, revision: revision.revision },
    ...(grade.departure ? { departure: grade.departure } : {}),
    chosen: option && option.to !== chartSize
      ? action.to !== undefined && action.to === legal.maxTo ? `All-in (${formatBB(action.to, bb)})` : base.chosen
      : grade.chosenLabel,
    frequency: grade.chosenFrequency, alternatives,
    reference: `${revision.chart.name} · chart revision ${revision.revision}`,
    explanation: notes.filter(Boolean).join(' '),
  };
}

/** What an empty button or small blind seat changes compared with the chart, which assumes both are filled. */
function vacancyNote(vacant: NonNullable<HandRecord['vacantPositions']>, named: number): string {
  const seats = vacant.deadButton && vacant.deadSmallBlind ? 'button and small blind seats are' : vacant.deadButton ? 'button seat is' : 'small blind seat is';
  const effects = [
    vacant.deadButton ? 'one fewer player acts after the cutoff' : '',
    vacant.deadSmallBlind ? 'no 0.5 BB small blind is in the pot and only the big blind acts behind the button' : '',
  ].filter(Boolean).join(', and ');
  return `The ${seats} empty this hand, so the ${named}-handed position names apply but ${effects}. The chart assumes both blinds and the button are filled; treat it as a close guide.`;
}

/**
 * Re-grades saved preflop sizing departures that were raises, against the chart revision each was graded with. A raise
 * past the effective stack used to miss the chart's all-in; those become supported. Returns null when nothing changes.
 */
export function regradeSizingDepartures(hand: HandRecord, chartFor: (id: string, revision: number) => ChartRevision | null): PracticeDecisionReview[] | null {
  let changed = false;
  const reviews = (hand.decisionReviews ?? []).map((review) => {
    if (review.kind !== 'chart' || review.departure !== 'sizing' || review.street !== 'preflop' || !review.chart) return review;
    const action = hand.actions[review.actionIndex];
    if (action?.type !== 'raise' || action.seat !== hand.heroSeat) return review;
    const chart = chartFor(review.chart.id, review.chart.revision);
    if (!chart) return review;
    const spot = { ...hand, actions: hand.actions.slice(0, review.actionIndex), board: [],
      holeCards: hand.holeCards[hand.heroSeat] ? { [hand.heroSeat]: hand.holeCards[hand.heroSeat] } : {} };
    const regraded = reviewPracticeDecision(spot, replayHand(spot), action, { charts: [chart] });
    if (regraded?.kind !== 'chart' || regraded.departure || regraded.chart?.id !== chart.chart.id || regraded.chart.revision !== chart.revision) return review;
    changed = true;
    return review.facts ? { ...regraded, facts: review.facts } : regraded;
  });
  return changed ? reviews : null;
}

export function practiceDeparture(review: PracticeDecisionReview): ChartDeparture | null {
  if (review.street !== 'preflop' || review.frequency !== 0) return null;
  // Older records saved the chart's verdict in its explanation.
  return review.departure ?? (review.explanation.startsWith('Sizing departure.') ? 'sizing' : 'action');
}

export function legacyChartReference(review: PracticeDecisionReview): { name: string; revision: number } | null {
  if (review.kind || review.street !== 'preflop') return null;
  const match = /^(.*) · chart revision (\d+)$/.exec(review.reference);
  return match ? { name: match[1], revision: Number(match[2]) } : null;
}

/** Review each recorded hero action in its own decision frame. Original saved grades stay on the record. */
export function reviewsForReplay(
  hand: HandRecord, references: DecisionReferences, legacyCharts: ChartRevision[] = [],
): PracticeDecisionReview[] {
  const saved = new Map(hand.decisionReviews?.map((review) => [review.actionIndex, review]));
  const reviews: PracticeDecisionReview[] = [];
  const replay = replayHand(hand);
  for (const entry of replay.actions) {
    if (entry.status !== 'ok' || !entry.street || entry.action.seat !== hand.heroSeat) continue;
    const original = saved.get(entry.index);
    if (original?.kind && !(original.kind === 'uncovered' && original.street === 'preflop')) {
      reviews.push(original);
      continue;
    }
    const spot = {
      ...hand, actions: hand.actions.slice(0, entry.index), board: hand.board.slice(0, boardCardsForStreet(entry.street)),
      holeCards: hand.holeCards[hand.heroSeat] ? { [hand.heroSeat]: hand.holeCards[hand.heroSeat] } : {},
    };
    const before = replayHand(spot);
    const legacy = original && legacyChartReference(original);
    const originalCharts = legacy ? legacyCharts.filter(({ chart, revision }) => chart.name === legacy.name && revision === legacy.revision) : [];
    if (originalCharts.length === 1) {
      const archived = reviewPracticeDecision(spot, before, entry.action, { ...references, charts: originalCharts });
      if (archived?.kind === 'chart') { reviews.push(archived); continue; }
    }
    const review = reviewPracticeDecision(spot, before, entry.action, references);
    if (!review) continue;
    // A newly available chart can cover an old decision without replacing its saved ICM evidence.
    if (original?.kind === 'uncovered' && original.street === 'preflop' && original.facts?.length) review.facts = original.facts;
    if (review.kind === 'chart' && review.chart?.id !== references.startingChart?.chart.id) {
      review.reference = `Current library · ${review.reference}`;
    }
    reviews.push(review);
  }
  return reviews;
}
