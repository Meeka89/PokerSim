/**
 * Reference preflop charts: what they are keyed by, how frequencies are
 * stored and validated, how a logged or drilled spot finds its chart, and how
 * an action is graded against a specific chart revision.
 */
import { formatBB } from './money.ts';
import { buildDrillHand, drillActionProblem, type DrillTable } from './drill.ts';
import { BUILT_IN_PRESETS } from './hand.ts';
import { UNITS_PER_BB, type HandAction } from './types.ts';
import { preflopOrder } from './positions.ts';
import { ALL_CLASSES, isHandClass, parseRange, type HandClass } from './range.ts';
import type { Blinds, ChartDeparture, Units } from './types.ts';
import type { LegalOptions } from './replay.ts';

export const SCENARIOS = ['open', 'vs-open', 'vs-3bet', 'vs-limp', 'vs-iso', 'vs-limpers', 'vs-raise-limpers', 'vs-open-callers', 'vs-cold-3bet'] as const;
export type Scenario = typeof SCENARIOS[number];

/**
 * Multiway lines: limpers, a raise over limpers, an open with callers, or an open and a 3-bet before the hero acts.
 * Their charts are keyed by the hero's seat and the number of other players in, and cover any opponent positions.
 */
export const MULTIWAY_SCENARIOS = ['vs-limpers', 'vs-raise-limpers', 'vs-open-callers', 'vs-cold-3bet'] as const;
export type MultiwayScenario = typeof MULTIWAY_SCENARIOS[number];
export const isMultiwayLine = (scenario: Scenario): scenario is MultiwayScenario => (MULTIWAY_SCENARIOS as readonly string[]).includes(scenario);
/** Lines keyed by a count of limpers or callers: 1, or 2 for two or more. */
export const countsPlayers = (scenario: Scenario) => scenario === 'vs-limpers' || scenario === 'vs-raise-limpers' || scenario === 'vs-open-callers';
export const MAX_OTHERS = 2;
/** Seats that must act before the hero to build the line. */
export function seatsBefore(scenario: Scenario, others: number): number {
  if (scenario === 'vs-limpers') return others;
  if (scenario === 'vs-raise-limpers' || scenario === 'vs-open-callers') return others + 1;
  if (scenario === 'vs-cold-3bet') return 2;
  return 0;
}

/** Everything a chart is keyed by. Sizes and depth are in units (1/100 BB). */
export interface ChartSpot {
  gameType: 'cash' | 'tournament';
  tableSize: number;
  heroPosition: string;
  scenario: Scenario;
  /** The opener (vs-open) or the 3-bettor (vs-3bet); null when opening. */
  villainPosition: string | null;
  /** Effective stack depth the chart was built for. */
  depth: Units;
  /** Open size faced (vs-open) or the hero's own open (vs-3bet). Null on a limp line. */
  openTo: Units | null;
  /** 3-bet or isolation raise size faced (vs-3bet, vs-iso or vs-cold-3bet). */
  threeBetTo: Units | null;
  /** Limpers or callers already in on a multiway line: 1, or 2 for two or more. */
  others?: number;
}

export const OPTION_KINDS = ['fold', 'check', 'call', 'raise'] as const;
export type OptionKind = typeof OPTION_KINDS[number];

export interface ChartOption {
  /** "fold", "check", "call", or "raise:<to>". */
  key: string;
  kind: OptionKind;
  /** Raise-to amount; null for fold and call. */
  to: Units | null;
}

/** Percent per option key; integers that sum to 100. */
export type Frequencies = Record<string, number>;

export interface ChartProvenance {
  kind: 'starter' | 'custom';
  /** Where the numbers came from, shown wherever the chart is used. */
  note: string;
}

export interface Chart {
  id: string;
  formatVersion: 1;
  name: string;
  spot: ChartSpot;
  provenance: ChartProvenance;
  options: ChartOption[];
  frequencies: Record<HandClass, Frequencies>;
  createdAt: string;
  updatedAt: string;
}

/** A chart as stored at one revision. */
export interface ChartRevision {
  chart: Chart;
  revision: number;
  savedAt: string;
  note: string;
}

export function optionKey(kind: OptionKind, to: Units | null): string {
  return kind === 'raise' ? `raise:${to}` : kind;
}

export function makeOption(kind: OptionKind, to: Units | null = null): ChartOption {
  return { key: optionKey(kind, kind === 'raise' ? to : null), kind, to: kind === 'raise' ? to : null };
}

export function stackAfterAnte(spot: ChartSpot, position: string | null): Units {
  const blinds = BUILT_IN_PRESETS.find((p) => p.settings.game.type === spot.gameType)?.settings.blinds;
  const ante = position === 'BB' && blinds?.anteType === 'bb' ? blinds.ante : 0;
  return Math.max(spot.depth - ante, UNITS_PER_BB);
}

export function isAllIn(option: ChartOption, spot: ChartSpot): boolean {
  return option.kind === 'raise' && option.to !== null && option.to >= stackAfterAnte(spot, spot.heroPosition);
}

export function optionLabel(option: ChartOption, spot: ChartSpot): string {
  if (option.kind === 'fold') return 'Fold';
  if (option.kind === 'check') return 'Check';
  if (option.kind === 'call') return spot.scenario === 'open' ? 'Limp'
    : spot.scenario === 'vs-limpers' ? spot.heroPosition === 'SB' ? 'Complete' : 'Limp behind' : 'Call';
  if (isAllIn(option, spot)) return `All-in (${formatBB(option.to ?? 0)})`;
  const verb = { open: 'Raise', 'vs-open': '3-bet', 'vs-3bet': '4-bet', 'vs-limp': 'Iso-raise', 'vs-iso': 'Limp-reraise',
    'vs-limpers': 'Iso-raise', 'vs-raise-limpers': '3-bet', 'vs-open-callers': 'Squeeze', 'vs-cold-3bet': '4-bet' }[spot.scenario];
  return `${verb} to ${formatBB(option.to ?? 0)}`;
}

/** Sorted: fold or check, call, then raises from small to large. */
export function sortOptions(options: ChartOption[]): ChartOption[] {
  const rank = (o: ChartOption) => (o.kind === 'raise' ? (o.to ?? 0) : o.kind === 'call' ? -1 : -2);
  return [...options].sort((a, b) => rank(a) - rank(b));
}

export function scenarioLabel(s: Scenario): string {
  return { open: 'Opening', 'vs-open': 'Facing an open', 'vs-3bet': 'Facing a 3-bet',
    'vs-limp': 'Facing a limp', 'vs-iso': 'Facing a raise after limping', 'vs-limpers': 'Facing limpers',
    'vs-raise-limpers': 'Facing a raise over limpers', 'vs-open-callers': 'Facing an open and callers',
    'vs-cold-3bet': 'Facing an open and a 3-bet' }[s];
}

export const isLimpLine = (scenario: Scenario) => scenario === 'vs-limp' || scenario === 'vs-iso';
/** The big blind can check when only limpers are in. */
export const chartDefaultAction = (spot: Pick<ChartSpot, 'scenario' | 'heroPosition'>): 'check' | 'fold' =>
  spot.scenario === 'vs-limp' || (spot.scenario === 'vs-limpers' && spot.heroPosition === 'BB') ? 'check' : 'fold';

const playersText = (others: number | undefined, noun: string) => `${(others ?? 1) >= MAX_OTHERS ? `${MAX_OTHERS}+` : 1} ${noun}${(others ?? 1) > 1 ? 's' : ''}`;
/** Short description of a multiway line, without the hero. */
export function multiwayText(spot: Pick<ChartSpot, 'scenario' | 'others' | 'openTo' | 'threeBetTo' | 'depth'>, allIn = false): string {
  const bb = (u: Units | null) => allIn ? 'an all-in' : `a ${formatBB(u ?? 0)}`;
  if (spot.scenario === 'vs-limpers') return playersText(spot.others, 'limper');
  if (spot.scenario === 'vs-raise-limpers') return `${bb(spot.openTo)} raise over ${playersText(spot.others, 'limper')}`;
  if (spot.scenario === 'vs-open-callers') return `${bb(spot.openTo)} open and ${playersText(spot.others, 'caller')}`;
  return `${formatBB(spot.openTo ?? 0)} open and ${allIn ? 'an all-in 3-bet' : `a ${formatBB(spot.threeBetTo ?? 0)} 3-bet`}`;
}

export function spotLabel(spot: ChartSpot): string {
  const game = `${spot.gameType === 'cash' ? 'Cash' : 'Tournament'} ${spot.tableSize}-max, ${formatBB(spot.depth)}`;
  const bb = (u: Units | null) => formatBB(u ?? 0);
  if (spot.scenario === 'open') return `${game} · ${spot.heroPosition} first in`;
  if (spot.scenario === 'vs-open') return `${game} · ${spot.heroPosition} vs ${spot.villainPosition} open to ${bb(spot.openTo)}`;
  if (spot.scenario === 'vs-limp') return `${game} · ${spot.heroPosition} vs ${spot.villainPosition} limp`;
  if (spot.scenario === 'vs-iso') return `${game} · ${spot.heroPosition} limped, ${spot.villainPosition} raised to ${bb(spot.threeBetTo)}`;
  if (isMultiwayLine(spot.scenario)) return `${game} · ${spot.heroPosition} vs ${multiwayText(spot, facesShove(spot))}`;
  return `${game} · ${spot.heroPosition} opened to ${bb(spot.openTo)}, ${spot.villainPosition} 3-bet to ${bb(spot.threeBetTo)}`;
}

/** Initializes each hand to the passive action. */
export function allFold(defaultAction: 'fold' | 'check' = 'fold'): Record<HandClass, Frequencies> {
  return Object.fromEntries(ALL_CLASSES.map((c) => [c, { [defaultAction]: 100 }]));
}

/** Returns the frequency of every option for a class (0 for missing keys). */
export function classFrequencies(chart: Chart, c: HandClass): Frequencies {
  const f = chart.frequencies[c] ?? { [chartDefaultAction(chart.spot)]: 100 };
  return Object.fromEntries(chart.options.map((o) => [o.key, f[o.key] ?? 0]));
}

export function validateSpot(spot: ChartSpot): string[] {
  const errors: string[] = [];
  if (spot.gameType !== 'cash' && spot.gameType !== 'tournament') errors.push('Game type must be cash or tournament');
  if (!Number.isInteger(spot.tableSize) || spot.tableSize < 2 || spot.tableSize > 10) errors.push('Table size must be 2–10');
  if (!spot.heroPosition) errors.push('Choose the hero position');
  if (!Number.isInteger(spot.depth) || spot.depth <= 0) errors.push('Stack depth must be more than 0 BB');
  const order = Number.isInteger(spot.tableSize) && spot.tableSize >= 2 && spot.tableSize <= 10 ? preflopOrder(spot.tableSize) : [];
  const heroAt = order.indexOf(spot.heroPosition);
  if (order.length && heroAt < 0) errors.push(`${spot.heroPosition} is not a position at a ${spot.tableSize}-handed table`);
  if (spot.scenario === 'open') {
    if (spot.villainPosition !== null || spot.openTo !== null || spot.threeBetTo !== null) errors.push('An opening chart has no opponent or sizes');
    if (heroAt === order.length - 1) errors.push('The big blind cannot open: the hand is over if everyone folds to it');
  } else if (isMultiwayLine(spot.scenario)) {
    if (spot.villainPosition !== null) errors.push('A multiway chart covers any opponent positions');
    const counted = countsPlayers(spot.scenario);
    const others = spot.others ?? 0;
    if (counted && (!Number.isInteger(others) || others < 1 || others > MAX_OTHERS)) errors.push(`Choose 1 or ${MAX_OTHERS}+ other players`);
    if (!counted && spot.others !== undefined) errors.push('This line has no limper or caller count');
    if (heroAt >= 0 && heroAt < seatsBefore(spot.scenario, counted ? Math.max(1, others) : 0)) errors.push(`${spot.heroPosition} has too few seats before it for this line`);
    const raised = spot.scenario !== 'vs-limpers';
    if (!raised && (spot.openTo !== null || spot.threeBetTo !== null)) errors.push('Facing limpers has no raise size');
    if (raised && (!Number.isInteger(spot.openTo) || (spot.openTo ?? 0) <= 100)) errors.push('The raise faced must be more than 1 BB');
    if (spot.scenario === 'vs-cold-3bet') {
      if (!Number.isInteger(spot.threeBetTo) || (spot.threeBetTo ?? 0) <= (spot.openTo ?? 0)) errors.push('The 3-bet size must be larger than the open');
    } else if (spot.threeBetTo !== null) errors.push('Only the open and 3-bet line has a 3-bet size');
  } else {
    if (spot.others !== undefined) errors.push('Only multiway lines have a limper or caller count');
    const villainAt = order.indexOf(spot.villainPosition ?? '');
    if (order.length && spot.villainPosition && villainAt < 0) errors.push(`${spot.villainPosition} is not a position at this table`);
    if (heroAt >= 0 && villainAt >= 0 && spot.scenario === 'vs-open' && villainAt > heroAt) errors.push('The opener must act before the hero');
    if (heroAt >= 0 && villainAt >= 0 && spot.scenario === 'vs-3bet' && villainAt < heroAt) errors.push('The 3-bettor must act after the hero');
    if (!spot.villainPosition) errors.push('Choose the opponent position');
    if (spot.villainPosition === spot.heroPosition) errors.push('The opponent must be a different position');
    if (isLimpLine(spot.scenario)) {
      const bigBlindActs = spot.scenario === 'vs-limp';
      const sb = spot.tableSize === 2 ? 'BTN/SB' : 'SB';
      if (spot.heroPosition !== (bigBlindActs ? 'BB' : sb) ||
          spot.villainPosition !== (bigBlindActs ? sb : 'BB')) errors.push('A limp chart here uses the small blind and big blind');
      if (spot.openTo !== null) errors.push('A limp chart has no open raise size');
      if (bigBlindActs && spot.threeBetTo !== null) errors.push('Facing a limp has no isolation raise size');
      if (!bigBlindActs && (!Number.isInteger(spot.threeBetTo) || (spot.threeBetTo ?? 0) < 200)) errors.push('The isolation raise must be at least 2 BB');
    } else if (!Number.isInteger(spot.openTo) || (spot.openTo ?? 0) <= 100) {
      errors.push('The open size must be more than 1 BB');
    }
    if (spot.scenario === 'vs-3bet' && (!Number.isInteger(spot.threeBetTo) || (spot.threeBetTo ?? 0) <= (spot.openTo ?? 0))) {
      errors.push('The 3-bet size must be larger than the open');
    }
    if (spot.scenario === 'vs-open' && spot.threeBetTo !== null) errors.push('A chart facing an open has no 3-bet size');
  }
  return errors;
}

export function validateChart(chart: Chart): string[] {
  const errors = validateSpot(chart.spot);
  let table: DrillTable | undefined;
  if (errors.length === 0) {
    try {
      table = buildDrillHand(chart.spot, ['As', 'Kd']);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (!chart.name.trim()) errors.push('Give the chart a name');
  const keys = chart.options.map((o) => o.key);
  if (new Set(keys).size !== keys.length) errors.push('Each action can appear only once');
  const defaultAction = chartDefaultAction(chart.spot);
  if (!chart.options.some((o) => o.kind === defaultAction)) errors.push(`A chart needs a ${defaultAction} option`);
  for (const o of chart.options) {
    if (o.key !== optionKey(o.kind, o.to)) errors.push(`Option ${o.key} does not match its action`);
    if (o.kind === 'raise' && (o.to ?? 0) > chart.spot.depth) {
      errors.push(`The raise is more than the ${formatBB(chart.spot.depth)} stack`);
    } else if (table) {
      const problem = drillActionProblem(table, o);
      if (problem) errors.push(`${optionLabel(o, chart.spot)}: ${problem}`);
    }
  }
  for (const c of ALL_CLASSES) {
    const f = chart.frequencies[c];
    if (!f) {
      errors.push(`${c} has no frequencies`);
      continue;
    }
    let sum = 0;
    for (const [k, v] of Object.entries(f)) {
      if (!keys.includes(k)) errors.push(`${c} uses an action that is not in the chart (${k})`);
      if (!Number.isInteger(v) || v < 0 || v > 100) errors.push(`${c}: ${k} must be a whole percent`);
      sum += v;
    }
    if (sum !== 100) errors.push(`${c} adds up to ${sum}%, not 100%`);
  }
  for (const c of Object.keys(chart.frequencies)) if (!isHandClass(c)) errors.push(`"${c}" is not a hand`);
  return errors.slice(0, 20);
}

/** Builds frequencies from per-option range text. The default action gets the remainder. */
export function frequenciesFromRanges(options: ChartOption[], ranges: Record<string, string>): Record<HandClass, Frequencies> {
  const defaultAction = options.some((option) => option.kind === 'check') ? 'check' : 'fold';
  const out = allFold(defaultAction);
  for (const [key, text] of Object.entries(ranges)) {
    if (!options.some((o) => o.key === key) || key === defaultAction) throw new Error(`Unknown option ${key}`);
    const { weights, errors } = parseRange(text);
    if (errors.length) throw new Error(errors.join('; '));
    for (const [c, w] of weights) {
      const f = out[c];
      f[key] = (f[key] ?? 0) + w;
      f[defaultAction] -= w;
      if (f[defaultAction] < 0) throw new Error(`${c} adds up to more than 100% (${key})`);
    }
  }
  for (const f of Object.values(out)) if (f[defaultAction] === 0) delete f[defaultAction];
  return out;
}

/* ---------------- Matching a spot to a chart ---------------- */

export type SpotQuery = Omit<ChartSpot, 'depth'> & {
  depth: Units | null;
  blinds?: Pick<Blinds, 'anteType' | 'ante' | 'sb'>;
  /** Equal-start chart depth that produces this heads-up all-in pot after the BB ante. */
  headsUpPushDepth?: Units;
  headsUpAllInFaced?: boolean;
  /** For other tables, distinguish a live raise from a raising player who is all-in. */
  allInFaced?: boolean;
};

export function chartActionAmount(option: ChartOption, spot: ChartSpot, maxTo: Units | null, bb: Units = UNITS_PER_BB, depthDifference = 0): Units | null {
  let to = option.to === null ? null : option.to * bb / UNITS_PER_BB;
  if (to !== null && isAllIn(option, spot)) {
    if (spot.gameType === 'tournament' && spot.tableSize === 2) to = maxTo;
    else if (depthDifference) to = Math.round(to + depthDifference * bb / UNITS_PER_BB);
  }
  return to;
}

export function actionForChartOption(option: ChartOption, spot: ChartSpot, legal: LegalOptions, bb: Units = UNITS_PER_BB, depthDifference = 0): HandAction {
  const to = chartActionAmount(option, spot, legal.maxTo, bb, depthDifference);
  return { seat: legal.seat, type: option.kind, ...(to === null ? {} : { to }) };
}

/**
 * The chart's all-in option and its size at this decision when a raise goes past it. Null when the raise is no bigger
 * than the chart's all-in or the chart has none.
 */
export function chartShoveBelow(chart: Chart, legal: LegalOptions, action: HandAction, bb?: Units, depthDifference?: Units) {
  if (action.type !== 'raise' || action.to === undefined) return null;
  for (const option of chart.options) {
    if (!isAllIn(option, chart.spot)) continue;
    const to = chartActionAmount(option, chart.spot, legal.maxTo, bb, depthDifference);
    if (to !== null && action.to > to) return { option, to };
  }
  return null;
}

/**
 * The chart option a recorded action takes. `callerCap` is the most any other live player could commit on this street
 * (see largestOtherCommitment); null when a stack is unknown.
 */
export function rangeOptionForAction(chart: Chart, legal: LegalOptions, action: HandAction, bb: Units | undefined,
  depthDifference: Units | undefined, callerCap: Units | null): ChartOption | undefined {
  const exact = chart.options.find((option) => {
    const actual = actionForChartOption(option, chart.spot, legal, bb, depthDifference);
    return actual.type === action.type && actual.to === action.to;
  });
  if (exact) return exact;
  // The chart's all-in is sized to the effective stack. A bigger raise risks the same chips only when no live player can
  // call past the chart's all-in; otherwise the extra chips are exposed and the chart cannot grade them.
  const over = chartShoveBelow(chart, legal, action, bb, depthDifference);
  return over && callerCap !== null && callerCap <= over.to ? over.option : undefined;
}

/**
 * A raise faced that the hero cannot fully match puts the hero all-in, so it is the chart's effective-stack shove: the
 * chips past what the hero can contest go back to the raiser. `heroCapacity` is the hero's chips behind plus this
 * street's commitment, and `villainAnte` is a dead ante the raiser posted. Sizes are in the same units as `depth`.
 */
export function coveringRaise(faced: Units, depth: Units, heroCapacity: Units, villainAnte: Units): { faced: Units; allIn: boolean } {
  return faced >= heroCapacity ? { faced: Math.min(faced, depth - villainAnte), allIn: true } : { faced, allIn: false };
}

export interface ChartMatch {
  chart: Chart;
  /** Actual depth minus chart depth (units); 0 when exact. */
  depthDifference: Units | null;
}

/**
 * The table size a hand's position names come from. With an empty button or small blind seat the remaining players
 * keep the full table's names (a dead button at six players leaves UTG, LJ, HJ, CO, SB and BB).
 */
export function namedTableSize(tableSize: number, vacant?: { deadButton: boolean; deadSmallBlind: boolean }): number {
  return tableSize + Number(!!vacant?.deadButton) + Number(!!vacant?.deadSmallBlind);
}

/** Short-handed cash and tournament tables (3–5 players) also use the six-max positions that remain near the button. */
export function referenceTableSizes(_gameType: ChartSpot['gameType'], tableSize: number,
  vacant?: { deadButton: boolean; deadSmallBlind: boolean }): number[] {
  const size = namedTableSize(tableSize, vacant);
  return size >= 3 && size <= 5 ? [size, 6] : [size];
}

function hasAllIn(chart: Chart): boolean {
  return facesShove(chart.spot) || chart.options.some((option) => isAllIn(option, chart.spot));
}

/** Whether the chart answers an all-in raise rather than a raise that leaves chips behind. */
export function facesAllIn(spot: ChartSpot): boolean {
  return facesShove(spot);
}

function facesShove(spot: ChartSpot): boolean {
  const faced = spot.threeBetTo ?? spot.openTo;
  // A multiway chart has no single raiser position, so its shove is the full effective stack.
  if (isMultiwayLine(spot.scenario)) return faced !== null && faced >= spot.depth;
  return faced === stackAfterAnte(spot, spot.villainPosition);
}

function supportedBlinds(q: SpotQuery): boolean {
  if (!q.blinds) return true;
  if (q.gameType === 'cash') return q.blinds.ante === 0 && (q.tableSize !== 2 || q.blinds.sb === BUILT_IN_PRESETS[0].settings.blinds.sb);
  const defaults = BUILT_IN_PRESETS.find((p) => p.settings.game.type === 'tournament')!.settings.blinds;
  return q.blinds.sb === defaults.sb && q.blinds.anteType === defaults.anteType && q.blinds.ante === defaults.ante;
}

export type MatchCloseness = 'exact' | 'close' | 'approximate';

/**
 * How well a matched chart's depth fits the actual effective stack. The matcher takes the closest chart however far
 * away it is, so a gap of more than 2 BB and more than 20% of the actual depth is flagged as a large approximation.
 * A different reference table size is never exact.
 */
export function matchCloseness(actualDepth: Units, chartDepth: Units, sameTableSize = true): MatchCloseness {
  const gap = Math.abs(actualDepth - chartDepth);
  if (gap === 0 && sameTableSize) return 'exact';
  return gap <= Math.max(2 * UNITS_PER_BB, 0.2 * actualDepth) ? 'close' : 'approximate';
}

/** Closest compatible reference by absolute distance in BB. */
export function matchChart(charts: Chart[], q: SpotQuery, applicable: (chart: Chart, depthDifference: Units) => boolean = () => true): ChartMatch | null {
  if (q.depth === null || !Number.isFinite(q.depth) || q.depth <= 0 || !supportedBlinds(q)) return null;
  const candidates = charts.filter((c) => sameShape(c.spot, q));
  for (const size of referenceTableSizes(q.gameType, q.tableSize)) {
    let best: ChartMatch | null = null;
    for (const chart of candidates) {
      if (chart.spot.tableSize !== size) continue;
      const depth = hasAllIn(chart) ? q.headsUpPushDepth ?? q.depth : q.depth;
      const diff = depth - chart.spot.depth;
      const bestDistance = Math.abs(best?.depthDifference ?? Infinity);
      const preferredTie = best && (chart.provenance.kind !== best.chart.provenance.kind
        ? chart.provenance.kind === 'custom' : chart.spot.depth < best.chart.spot.depth);
      if ((Math.abs(diff) < bestDistance || (Math.abs(diff) === bestDistance && preferredTie)) && applicable(chart, diff)) {
        best = { chart, depthDifference: diff };
      }
    }
    if (best) return best;
  }
  return null;
}

/** Multiway raise sizes vary with the number of players in, so they match within a band around the chart's size. */
export const SIZE_BAND = { low: 0.6, high: 1.75 } as const;
const nearSize = (faced: Units | null, chart: Units | null) =>
  faced === null || chart === null ? faced === chart : faced >= chart * SIZE_BAND.low && faced <= chart * SIZE_BAND.high;

function sameShape(s: ChartSpot, q: SpotQuery): boolean {
  if (s.gameType !== q.gameType || s.heroPosition !== q.heroPosition || s.scenario !== q.scenario) return false;
  if (isMultiwayLine(s.scenario)) {
    if ((s.others ?? 0) !== Math.min(q.others ?? 0, MAX_OTHERS)) return false;
    const shove = facesShove(s);
    if (!!q.allInFaced !== shove) return false;
    return shove ? s.scenario !== 'vs-cold-3bet' || nearSize(q.openTo, s.openTo) : nearSize(q.openTo, s.openTo) && nearSize(q.threeBetTo, s.threeBetTo);
  }
  if (s.villainPosition !== q.villainPosition) return false;
  if (q.headsUpAllInFaced || q.allInFaced) {
    if (!facesShove(s) || (s.threeBetTo !== null && s.openTo !== q.openTo)) return false;
    if (q.headsUpAllInFaced) return true;
    const faced = q.threeBetTo ?? q.openTo;
    const ante = q.gameType === 'tournament' && q.villainPosition === 'BB' ? q.blinds?.ante ?? UNITS_PER_BB : 0;
    // A multiway shove matches the actual effective stack after the raiser's ante.
    return q.depth !== null && faced !== null && Math.abs(faced - (q.depth - ante)) < 1e-8;
  }
  if (q.allInFaced !== undefined && facesShove(s) !== q.allInFaced) return false;
  return s.openTo === q.openTo && s.threeBetTo === q.threeBetTo;
}

/** Explains why no chart covers a spot, naming the nearest charts that differ. */
export function uncoveredReason(charts: Chart[], q: SpotQuery): string {
  if (q.depth === null) return 'Stack depth is unknown, so no chart can be matched';
  if (!Number.isFinite(q.depth) || q.depth <= 0) return 'Effective stack must be greater than 0 BB';
  if (!supportedBlinds(q)) return q.gameType === 'tournament'
    ? 'Tournament charts here use a 0.5 BB small blind and 1 BB big-blind ante'
    : q.tableSize === 2 ? 'Heads-up cash charts here use a 0.4 BB small blind and no ante'
    : 'Cash charts here assume there is no ante';
  const sizesToCheck = referenceTableSizes(q.gameType, q.tableSize);
  const references = charts.filter((c) => c.spot.gameType === q.gameType && sizesToCheck.includes(c.spot.tableSize));
  if (!references.length) {
    return `The library has no ${sizesToCheck.join('- or ')}-player ${q.gameType} chart`;
  }
  const sameSpot = references.filter((c) => c.spot.heroPosition === q.heroPosition && c.spot.scenario === q.scenario &&
    (isMultiwayLine(q.scenario) || c.spot.villainPosition === q.villainPosition));
  if (!sameSpot.length) return isMultiwayLine(q.scenario) ? `No chart covers ${q.heroPosition} ${scenarioLabel(q.scenario).toLowerCase()}` : 'No chart exists for these positions';
  if (isMultiwayLine(q.scenario)) {
    const others = Math.min(q.others ?? 0, MAX_OTHERS);
    const sameCount = sameSpot.filter((c) => (c.spot.others ?? 0) === others);
    if (countsPlayers(q.scenario) && !sameCount.length) return `No chart for ${q.heroPosition} vs ${multiwayText({ ...q, others, depth: q.depth })}`;
    if (q.allInFaced && !sameCount.some((c) => facesShove(c.spot))) return 'No chart for facing an all-in on this line';
    const have = [...new Set(sameCount.filter((c) => !facesShove(c.spot)).map((c) => spotSizes(c.spot)))].join('; ');
    return `The raise sizes are outside the charted range${have ? ` (charts exist for ${have})` : ''}`;
  }
  const have = [...new Set(sameSpot.map((c) => spotSizes(c.spot)))].join('; ');
  return `No chart for these raise sizes (charts exist for ${have})`;
}

function spotSizes(s: ChartSpot): string {
  if (s.scenario === 'vs-open') return `open to ${formatBB(s.openTo ?? 0)}`;
  if (s.scenario === 'vs-3bet') return `open ${formatBB(s.openTo ?? 0)}, 3-bet to ${formatBB(s.threeBetTo ?? 0)}`;
  if (s.scenario === 'vs-iso') return `raise after a limp to ${formatBB(s.threeBetTo ?? 0)}`;
  if (s.scenario === 'vs-limp') return 'limp';
  if (isMultiwayLine(s.scenario)) {
    const around = (u: Units | null) => `${formatBB((u ?? 0) * SIZE_BAND.low)}–${formatBB((u ?? 0) * SIZE_BAND.high)}`;
    if (s.scenario === 'vs-cold-3bet') return `an open of ${around(s.openTo)} and a 3-bet of ${around(s.threeBetTo)}`;
    return s.openTo === null ? 'limpers' : `a raise of ${around(s.openTo)}`;
  }
  return 'opening';
}

/* ---------------- Grading ---------------- */

export interface ChosenAction {
  kind: OptionKind;
  to: Units | null;
}

export interface GradedOption {
  key: string;
  label: string;
  frequency: number;
}

export interface Grade {
  handClass: HandClass;
  chosen: ChosenAction;
  chosenLabel: string;
  /** Frequency the chart gives the exact action chosen (0 when not in the chart). */
  chosenFrequency: number;
  /** All chart options for this hand, including 0% ones. */
  options: GradedOption[];
  supported: boolean;
  /** 'action': the chart never takes this action. 'sizing': it raises, but not to this size. */
  departure: ChartDeparture | null;
  mixed: boolean;
  explanation: string;
}

export function chosenLabel(chosen: ChosenAction, spot: ChartSpot): string {
  return optionLabel(makeOption(chosen.kind, chosen.to), spot);
}

export function gradeAction(chart: Chart, handClass: HandClass, chosen: ChosenAction, appliedOption?: string | null): Grade {
  const freqs = classFrequencies(chart, handClass);
  const options = sortOptions(chart.options).map((o) => ({ key: o.key, label: optionLabel(o, chart.spot), frequency: freqs[o.key] ?? 0 }));
  const played = options.filter((o) => o.frequency > 0);
  const key = appliedOption === undefined ? optionKey(chosen.kind, chosen.kind === 'raise' ? chosen.to : null) : appliedOption;
  const chosenFrequency = key === null ? 0 : freqs[key] ?? 0;
  const label = chosenLabel(chosen, chart.spot);
  const raisesThisHand = chart.options.some((o) => o.kind === 'raise' && (freqs[o.key] ?? 0) > 0);
  const departure = chosenFrequency > 0 ? null : chosen.kind === 'raise' && raisesThisHand ? 'sizing' : 'action';
  const mix = played.map((o) => `${o.label} ${o.frequency}%`).join(', ');
  let explanation: string;
  if (!departure) {
    explanation = played.length > 1
      ? `Supported. The chart mixes ${handClass}: ${mix}. ${label} is one of the supported actions.`
      : `Supported. The chart plays ${handClass} as ${mix}.`;
  } else if (departure === 'sizing') {
    const sizes = played.filter((o) => o.key.startsWith('raise:')).map((o) => `${o.label} (${o.frequency}%)`).join(', ');
    explanation = `Sizing departure. You chose ${label}, but the chart raises ${handClass} only as ${sizes}. Full chart for this hand: ${mix}.`;
  } else {
    explanation = `Departure. The chart gives ${label} 0% with ${handClass}. It plays: ${mix}.`;
  }
  return { handClass, chosen, chosenLabel: label, chosenFrequency, options, supported: !departure, departure, mixed: played.length > 1, explanation };
}

/** Classes with two or more supported actions. */
export function mixedClasses(chart: Chart): HandClass[] {
  return ALL_CLASSES.filter((c) => Object.values(classFrequencies(chart, c)).filter((v) => v > 0).length > 1);
}
