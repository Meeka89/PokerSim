/**
 * Recurring leaks: compares how often the player folded, checked, called and
 * raised in a spot with how often the reference chart would have, for the
 * exact hands the player held. Each decision contributes the chart's
 * frequencies for its hand class, so mixed strategies and uneven deals are
 * accounted for. Only preflop decisions and hole cards are used, so the same
 * decision is judged the same way whether the hand was later won or lost.
 */
import { chartActionAmount, classFrequencies, isMultiwayLine, matchChart, multiwayText, scenarioLabel, spotLabel, uncoveredReason, type Chart, type ChartRevision, type ChartSpot, type OptionKind } from './charts.ts';
import type { ObservedHand } from './observed.ts';
import type { HandClass } from './range.ts';
import type { Units } from './types.ts';

export const TREND_ACTIONS = ['fold', 'check', 'call', 'raise'] as const satisfies readonly OptionKind[];
export type TrendAction = typeof TREND_ACTIONS[number];

/**
 * The samples are never mixed. Real cash and tournament samples hold logged hands from fully recorded sessions. Hands
 * picked for review are selected, usually because they lost, so they are listed decision by decision and never flagged.
 * Drills and simulations are generated.
 */
export type TrendSample = 'real-cash' | 'real-tournament' | 'picked' | 'simulated' | 'drill';
/** Samples representative enough to flag a recurring gap. */
export const FLAGGED_SAMPLES: readonly TrendSample[] = ['real-cash', 'real-tournament', 'simulated', 'drill'];
export const TREND_SAMPLES: { id: TrendSample; label: string }[] = [
  { id: 'real-cash', label: 'Session cash hands' },
  { id: 'real-tournament', label: 'Session tournament hands' },
  { id: 'picked', label: 'Hands picked for review' },
  { id: 'simulated', label: 'Simulated hands' },
  { id: 'drill', label: 'Drills' },
];

/** A flag needs at least this many decisions in the spot… */
export const MIN_DECISIONS = 10;
/** …a gap of at least this many actions… */
export const MIN_EXCESS = 2;
/** …and a gap this many standard deviations from what the chart's mix would produce by chance. */
export const MIN_Z = 2;

export type TrendSource =
  | { kind: 'hand'; handId: string; actionIndex: number; label: string }
  | { kind: 'drill' };

/** One or more identical decisions compared with one chart revision. */
export interface TrendEvidence {
  sample: TrendSample;
  source: TrendSource;
  date: string | null;
  chartId: string;
  chartRevision: number;
  chartName: string;
  spot: ChartSpot;
  handClass: HandClass;
  action: TrendAction;
  /** The chart's frequency (0–100) for each action with this hand class; raise sizes are combined. */
  reference: Record<TrendAction, number>;
  /** Number of identical decisions (drill counts are stored in aggregate; a logged decision is 1). */
  count: number;
  depth: Units | null;
}

export interface UncoveredDecision {
  sample: TrendSample;
  handId: string;
  actionIndex: number;
  label: string;
  date: string | null;
  reason: string;
}

export function actionKind(key: string): TrendAction {
  const kind = key.split(':')[0];
  return (TREND_ACTIONS as readonly string[]).includes(kind) ? (kind as TrendAction) : 'raise';
}

/** Chart frequencies for one hand class, combined by action kind. */
export function referenceMix(chart: Chart, handClass: HandClass): Record<TrendAction, number> {
  const mix = classFrequencies(chart, handClass);
  const out: Record<TrendAction, number> = { fold: 0, check: 0, call: 0, raise: 0 };
  for (const option of chart.options) out[actionKind(option.key)] += mix[option.key] ?? 0;
  return out;
}

/** Combines frequencies saved by key (for example a departure's grade snapshot) by action kind. */
export function mixFromKeys(frequencies: { key: string; frequency: number }[]): Record<TrendAction, number> {
  const out: Record<TrendAction, number> = { fold: 0, check: 0, call: 0, raise: 0 };
  for (const { key, frequency } of frequencies) out[actionKind(key)] += frequency;
  return out;
}

function handSample(hand: ObservedHand): TrendSample {
  if (hand.sample === 'picked') return 'picked';
  if (hand.sample !== 'real') return 'simulated';
  return hand.gameType === 'cash' ? 'real-cash' : 'real-tournament';
}

/**
 * Matches each logged preflop decision with the current revision of its chart.
 * A chart only counts when every raise it suggests for the hand was legal at
 * that decision; otherwise the decision is listed as uncovered with the reason.
 */
export function evidenceFromHands(hands: ObservedHand[], revisions: ChartRevision[]): { evidence: TrendEvidence[]; uncovered: UncoveredDecision[] } {
  const charts = revisions.map(({ chart }) => chart);
  const revisionOf = new Map(revisions.map((r) => [r.chart.id, r.revision]));
  const evidence: TrendEvidence[] = [];
  const uncovered: UncoveredDecision[] = [];
  for (const hand of hands) {
    const sample = handSample(hand);
    const date = hand.playedAt ?? hand.createdAt.slice(0, 10);
    for (const d of hand.decisions) {
      const where = { sample, handId: hand.id, actionIndex: d.actionIndex, label: hand.label, date };
      if (!d.spot) continue; // not a charted situation (limped or multiway pots); not a gap in coverage
      if (!d.handClass) {
        uncovered.push({ ...where, reason: "The hero's cards were not recorded" });
        continue;
      }
      const handClass = d.handClass;
      const match = matchChart(charts, d.spot, (chart, depthDifference) => {
        const mix = classFrequencies(chart, handClass);
        return chart.options.every((option) => {
          if (option.to === null || (mix[option.key] ?? 0) <= 0) return true;
          const to = chartActionAmount(option, chart.spot, d.legalRaise?.max ?? null, undefined, depthDifference);
          return !!d.legalRaise && to !== null && to >= d.legalRaise.min && (d.legalRaise.max === null || to <= d.legalRaise.max);
        });
      });
      if (!match) {
        const reason = matchChart(charts, d.spot) ? 'The chart suggests a raise that was not available at this decision' : uncoveredReason(charts, d.spot);
        uncovered.push({ ...where, reason });
        continue;
      }
      evidence.push({
        sample, source: { kind: 'hand', handId: hand.id, actionIndex: d.actionIndex, label: hand.label }, date,
        chartId: match.chart.id, chartRevision: revisionOf.get(match.chart.id) ?? 0, chartName: match.chart.name, spot: match.chart.spot,
        handClass, action: actionKind(d.action.kind), reference: referenceMix(match.chart, handClass), count: 1, depth: d.depth,
      });
    }
  }
  return { evidence, uncovered };
}

export interface ActionComparison {
  action: TrendAction;
  actual: number;
  expected: number;
  /** actual − expected, in decisions. */
  excess: number;
  /** Standard deviation of the count if the player followed the chart's mix exactly. */
  sd: number;
  /** excess / sd; ±Infinity when the chart is pure for every hand and the player still departed. */
  z: number;
}

export type TrendDirection = 'more' | 'less';

export interface TrendFinding {
  action: TrendAction;
  direction: TrendDirection;
  title: string;
  why: string;
  comparison: ActionComparison;
}

export interface SpotTrend {
  key: string;
  sample: TrendSample;
  spot: ChartSpot;
  label: string;
  decisions: number;
  evidence: TrendEvidence[];
  comparisons: ActionComparison[];
  findings: TrendFinding[];
  /** Why nothing can be flagged yet, when the sample is too small. */
  pending: string | null;
  charts: { chartId: string; chartRevision: number; chartName: string }[];
  dates: { first: string | null; last: string | null };
}

/** Spots are grouped by everything the chart is keyed on except the opponent and sizes: game, table, depth, hero seat and action faced. */
function spotKey(sample: TrendSample, s: ChartSpot): string {
  return [sample, s.gameType, s.tableSize, s.depth, s.heroPosition, s.scenario, s.others ?? ''].join('|');
}

function groupLabel(s: ChartSpot): string {
  const facing = s.scenario === 'open' ? 'first in' : isMultiwayLine(s.scenario) ? `vs ${multiwayText(s)}` : scenarioLabel(s.scenario).toLowerCase();
  return `${s.gameType === 'cash' ? 'Cash' : 'Tournament'} ${s.tableSize}-max, ${s.depth / 100} BB · ${s.heroPosition} ${facing}`;
}

/** [verb, plural noun, past tense] for each action. */
const ACTION_WORDS: Record<TrendAction, [string, string, string]> = {
  fold: ['fold', 'folds', 'folded'], check: ['check', 'checks', 'checked'], call: ['call', 'calls', 'called'], raise: ['raise', 'raises', 'raised'],
};

export function compareActions(evidence: TrendEvidence[]): ActionComparison[] {
  return TREND_ACTIONS.map((action) => {
    let actual = 0;
    let expected = 0;
    let variance = 0;
    for (const e of evidence) {
      const p = e.reference[action] / 100;
      if (e.action === action) actual += e.count;
      expected += e.count * p;
      variance += e.count * p * (1 - p);
    }
    const excess = actual - expected;
    const sd = Math.sqrt(variance);
    const z = sd > 1e-9 ? excess / sd : Math.abs(excess) < 1e-9 ? 0 : Math.sign(excess) * Infinity;
    return { action, actual, expected, excess, sd, z };
  }).filter((c) => c.actual > 0 || c.expected > 0);
}

const pct = (n: number, d: number) => `${d ? Math.round((n / d) * 100) : 0}%`;
const one = (n: number) => (Math.round(n * 10) / 10).toString();

function explain(c: ActionComparison, n: number, label: string): TrendFinding {
  const direction: TrendDirection = c.excess > 0 ? 'more' : 'less';
  const [verb, verbs, past] = ACTION_WORDS[c.action];
  const title = c.action === 'fold' ? `Possible ${direction === 'more' ? 'overfolding' : 'underfolding'}: ${label}`
    : `${direction === 'more' ? 'More' : 'Fewer'} ${verbs} than the chart: ${label}`;
  const chance = Number.isFinite(c.z)
    ? `That gap is ${one(Math.abs(c.z))} standard deviations from what following the chart's mix would produce by chance (flagged at ${MIN_Z}).`
    : `The chart's action is pure for every one of these hands (it always or never ${verb}s), so the gap cannot be chance: each extra ${direction === 'more' ? verb : `missed ${verb}`} is a departure from the chart.`;
  const why = `You chose to ${verb} in ${c.actual} of ${n} decisions (${pct(c.actual, n)}). ` +
    `For the same hands, the chart's frequencies add up to ${one(c.expected)} (${pct(c.expected, n)}), ` +
    `so you ${past} ${one(Math.abs(c.excess))} ${direction === 'more' ? 'more' : 'fewer'} times than expected. ${chance}`;
  return { action: c.action, direction, title, why, comparison: c };
}

/** Groups evidence by sample and spot, compares action rates with the charts, and flags gaps that are unlikely to be chance. */
export function spotTrends(evidence: TrendEvidence[]): SpotTrend[] {
  const groups = new Map<string, TrendEvidence[]>();
  for (const e of evidence) {
    const key = spotKey(e.sample, e.spot);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const trends: SpotTrend[] = [];
  for (const [key, list] of groups) {
    const spot = list[0].spot;
    const label = groupLabel(spot);
    const decisions = list.reduce((n, e) => n + e.count, 0);
    const comparisons = compareActions(list);
    const flaggable = FLAGGED_SAMPLES.includes(list[0].sample);
    const enough = flaggable && decisions >= MIN_DECISIONS;
    const findings = enough
      // Strongest first; on a tie, folds lead, since overfolding and underfolding are the gaps the player usually asks about.
      ? comparisons.filter((c) => Math.abs(c.excess) >= MIN_EXCESS && Math.abs(c.z) >= MIN_Z).map((c) => explain(c, decisions, label))
          .sort((a, b) => Math.abs(b.comparison.z) - Math.abs(a.comparison.z) || Number(b.action === 'fold') - Number(a.action === 'fold') ||
            Math.abs(b.comparison.excess) - Math.abs(a.comparison.excess))
      : [];
    const dates = list.map((e) => e.date).filter((d): d is string => !!d).sort();
    const charts = [...new Map(list.map((e) => [`${e.chartId}:${e.chartRevision}`, { chartId: e.chartId, chartRevision: e.chartRevision, chartName: e.chartName }])).values()];
    trends.push({
      key, sample: list[0].sample, spot, label, decisions, evidence: list, comparisons, findings, charts,
      pending: !flaggable ? 'Picked hands are compared one by one, not flagged'
        : enough ? null : `${decisions} of the ${MIN_DECISIONS} decisions needed before a trend can be flagged`,
      dates: { first: dates[0] ?? null, last: dates.at(-1) ?? null },
    });
  }
  // Flagged spots first (strongest evidence first), then the largest samples.
  const strength = (t: SpotTrend) => Math.max(0, ...t.findings.map((f) => Math.min(Math.abs(f.comparison.z), 99)));
  return trends.sort((a, b) => strength(b) - strength(a) || b.decisions - a.decisions || a.label.localeCompare(b.label));
}

/** Per hand class: what the player did against the chart's mix, to track mixed strategies across attempts. */
export function handClassMix(evidence: TrendEvidence[]): { handClass: HandClass; decisions: number; actual: Record<TrendAction, number>; reference: Record<TrendAction, number> }[] {
  const byClass = new Map<HandClass, { decisions: number; actual: Record<TrendAction, number>; refSum: Record<TrendAction, number> }>();
  for (const e of evidence) {
    const row = byClass.get(e.handClass) ?? { decisions: 0, actual: { fold: 0, check: 0, call: 0, raise: 0 }, refSum: { fold: 0, check: 0, call: 0, raise: 0 } };
    row.decisions += e.count;
    row.actual[e.action] += e.count;
    for (const a of TREND_ACTIONS) row.refSum[a] += e.reference[a] * e.count;
    byClass.set(e.handClass, row);
  }
  return [...byClass].map(([handClass, r]) => ({
    handClass, decisions: r.decisions, actual: r.actual,
    reference: Object.fromEntries(TREND_ACTIONS.map((a) => [a, r.refSum[a] / r.decisions])) as Record<TrendAction, number>,
  })).sort((a, b) => b.decisions - a.decisions || a.handClass.localeCompare(b.handClass));
}

/** True when this decision moves the count in the finding's direction against the chart: an over-used action the chart does not always take, or a skipped action the chart sometimes takes. */
export function addsToGap(e: TrendEvidence, finding: TrendFinding): boolean {
  return finding.direction === 'more'
    ? e.action === finding.action && e.reference[finding.action] < 100
    : e.action !== finding.action && e.reference[finding.action] > 0;
}

/** Hands to practise for a finding: the classes behind the gap. */
export function handsToDrill(trend: SpotTrend, finding: TrendFinding): HandClass[] {
  return [...new Set(trend.evidence.filter((e) => addsToGap(e, finding)).map((e) => e.handClass))];
}

export function trendSpotLabel(trend: SpotTrend): string {
  return spotLabel(trend.spot);
}
