import { boardCardsForStreet, isCard } from './cards.ts';
import { actionForChartOption, chartActionAmount, chartShoveBelow, classFrequencies, gradeAction, isAllIn, matchChart, matchCloseness, namedTableSize, rangeOptionForAction, uncoveredReason, type ChartRevision } from './charts.ts';
import { preflopContext } from './decisions.ts';
import { formatBB } from './money.ts';
import { preflopIcmFacts, reviewPostflop, type DecisionReferences } from './postflopReview.ts';
import { cardsToClass } from './range.ts';
import { checkAction, largestOtherCommitment, replayHand, type Replay } from './replay.ts';
import { UNITS_PER_BB, type Card, type ChartDeparture, type HandAction, type HandRecord, type PracticeDecisionReview, type Reconsideration, type Street } from './types.ts';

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

  const { spot, situation, covered } = preflopContext(hand, before.positions, state, hand.heroSeat, hand.actions);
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
  const callerCap = largestOtherCommitment(state, hand.heroSeat);
  const option = rangeOptionForAction(revision.chart, legal, action, bb, match.depthDifference ?? 0, callerCap);
  const over = option ? null : chartShoveBelow(revision.chart, legal, action, bb, match.depthDifference ?? 0);
  if (over && action.to !== undefined) {
    // Chips past the chart's all-in are exposed to players who can still call them; the chart's equal stacks cannot grade that.
    const covering = state.seats.filter((s) => s.seat !== hand.heroSeat && !s.folded && (s.stack === null || s.stack + s.street > over.to))
      .map((s) => s.stack === null ? `${s.position} (stack unknown)` : `${s.position} (${formatBB(s.stack + s.street, bb)})`);
    const depth = formatBB(revision.chart.spot.depth + (match.depthDifference ?? 0));
    return {
      ...preflop, kind: 'uncovered', frequency: null, alternatives: [], reference: `${revision.chart.name} · chart revision ${revision.revision}`,
      explanation: `Not graded. Your ${formatBB(action.to, bb)} raise goes past the chart’s ${formatBB(over.to, bb)} all-in, and ${covering.join(' and ')} can still call more than that. ` +
        `The chart assumes every stack is about ${depth}, so it cannot grade the extra chips at risk. ` +
        `Raising to ${formatBB(over.to, bb)} would match the chart’s all-in.`,
    };
  }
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
    const actual = revision.chart.spot.depth + match.depthDifference;
    const large = matchCloseness(actual, revision.chart.spot.depth) === 'approximate';
    notes.push(`${large ? 'Large approximation: chart' : 'Chart'} depth ${formatBB(revision.chart.spot.depth)}. Effective depth at the decision ${formatBB(actual)}.${large ? ' Ranges can change a lot over that gap, so treat this grade as rough.' : ''}`);
  }
  if (covered) {
    notes.push(`The ${formatBB(covered.faced)} raise covers your stack. You can contest ${formatBB(covered.contested)} in total this street, so it is graded as the chart’s ${formatBB(covered.chart)} shove and the excess returns to the raiser. A bigger shove may come from a different range than the chart assumes.`);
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

const VERDICT_FACTS = ['Modeled showdown equity', 'Modeled call EV vs fold', 'ICM call EV vs fold'];

/** Whether two reviews of one decision reach different verdicts or estimates. */
function verdictChanged(saved: PracticeDecisionReview, now: PracticeDecisionReview): boolean {
  if ((saved.kind ?? null) !== (now.kind ?? null) || saved.frequency !== now.frequency || (saved.departure ?? null) !== (now.departure ?? null)) return true;
  // Preflop facts are payout evidence from the decision-time prize snapshot, which a replay cannot rebuild.
  if (saved.street === 'preflop') return false;
  const value = (review: PracticeDecisionReview, label: string) => review.facts?.find((fact) => fact.label === label)?.value ?? null;
  return VERDICT_FACTS.some((label) => value(saved, label) !== value(now, label));
}

/**
 * Grades a saved decision again under the current rules, using the chart revision and opponent assumptions that applied
 * to it. Returns the new review only when its verdict differs.
 */
function recalculate(saved: PracticeDecisionReview, spot: HandRecord, before: Replay, action: HandAction, references: DecisionReferences) {
  // Postflop estimates changed only where the opponent bet or raised after the flop, so skip the costly enumeration elsewhere.
  if (saved.kind === 'postflop' && !before.actions.some((row) => row.status === 'ok' && row.street !== 'preflop' &&
    row.action.seat !== spot.heroSeat && (row.action.type === 'bet' || row.action.type === 'raise'))) return undefined;
  let charts = references.charts;
  if (saved.kind === 'chart' && saved.chart) {
    const graded = [...(references.gradedCharts ?? []), ...references.charts].find(({ chart, revision }) =>
      chart.id === saved.chart!.id && revision === saved.chart!.revision);
    if (!graded) return undefined;
    charts = [graded];
  }
  const now = reviewPracticeDecision(spot, before, action, { ...references, charts, startingChart: saved.kind === 'chart' ? undefined : references.startingChart });
  if (!now || !verdictChanged(saved, now)) return undefined;
  // Payout evidence depends on the decision-time prize snapshot saved with the original, which is not available here.
  const payout = (saved.facts ?? []).filter((fact) => fact.label.startsWith('ICM') || (saved.street === 'preflop' && !now.facts?.some((f) => f.label === fact.label)));
  if (payout.length) now.facts = [...(now.facts ?? []).filter((fact) => !fact.label.startsWith('ICM')), ...payout];
  return { ...now, reference: `Recalculated with current rules · ${now.reference}` };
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
    const spot = {
      ...hand, actions: hand.actions.slice(0, entry.index), board: hand.board.slice(0, boardCardsForStreet(entry.street)),
      holeCards: hand.holeCards[hand.heroSeat] ? { [hand.heroSeat]: hand.holeCards[hand.heroSeat] } : {},
    };
    const before = replayHand(spot);
    if (original?.kind && !(original.kind === 'uncovered' && original.street === 'preflop')) {
      const recalculated = recalculate(original, spot, before, entry.action, references);
      reviews.push(recalculated ? { ...original, recalculated } : original);
      continue;
    }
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

/**
 * The hand as the hero saw it before acting at `actionIndex`: the earlier actions, the board through that street and
 * only the hero's cards. Null when the hero does not act there or the history before it is invalid.
 */
export function decisionSpot(hand: HandRecord, actionIndex: number): { spot: HandRecord; before: Replay } | null {
  if (!Number.isInteger(actionIndex) || actionIndex < 0 || actionIndex > hand.actions.length) return null;
  const prior = replayHand({ ...hand, actions: hand.actions.slice(0, actionIndex) });
  if (!prior.final || prior.next?.seat !== hand.heroSeat || prior.actions.some((entry) => entry.status !== 'ok')) return null;
  const street = prior.final.phase as Street;
  const hero = hand.holeCards[String(hand.heroSeat)];
  const spot: HandRecord = {
    ...hand, actions: hand.actions.slice(0, actionIndex), board: hand.board.slice(0, boardCardsForStreet(street)),
    holeCards: hero ? { [hand.heroSeat]: hero } : {},
  };
  const before = replayHand(spot);
  return before.next?.seat === hand.heroSeat ? { spot, before } : null;
}

/** Grades a new choice at a saved decision next to what the hero recorded there, with the same references. */
export function reconsiderDecision(
  hand: HandRecord, actionIndex: number, action: HandAction, references: DecisionReferences,
): Pick<Reconsideration, 'review' | 'recorded' | 'recordedReview'> | { error: string } {
  const found = decisionSpot(hand, actionIndex);
  if (!found) return { error: 'The hero does not act at that point in this hand.' };
  if (action.seat !== hand.heroSeat) return { error: 'Choose an action for the hero.' };
  const review = reviewPracticeDecision(found.spot, found.before, action, references);
  if (!review) return { error: 'Choose an action that is legal at this decision.' };
  const logged = hand.actions[actionIndex];
  const recorded = logged?.seat === hand.heroSeat ? logged : null;
  const recordedReview = recorded ? reviewPracticeDecision(found.spot, found.before, recorded, references) : null;
  return { review, recorded, recordedReview };
}
