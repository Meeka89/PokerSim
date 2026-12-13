import { referenceTableSizes, type ChartRevision } from './charts.ts';
import { seededRandom } from './drill.ts';
import { drawTraits, type ProfileRevision } from './opponents.ts';
import { bbSeat } from './positions.ts';
import { reviewPracticeDecision } from './practiceReview.ts';
import { replayHand, type Replay } from './replay.ts';
import { advance, createSimulation, heroAct, playUnattendedHand, stepSeed, type Simulation } from './sim.ts';
import {
  advanceRegistration, newTournamentRegistration, registerTournamentHero, registrationPayouts, registrationSnapshot, standardPayouts, type TournamentRegistration,
} from './tournamentRegistration.ts';
import { prepareTournamentTables, seatTournamentField, tableDeal, TABLE_CAPACITY, type TournamentMove, type TournamentTable } from './tournamentTables.ts';
import { CLASSIC_OPPONENT_TYPES, OPPONENT_TYPES, TOURNAMENT_FORMAT_LABELS, type Blinds, type OpponentTraits, type TournamentFormat, type TournamentPressure, type HandAction, type HandRecord, type OpponentType, type RandomOpponentChoice } from './types.ts';

export interface TournamentLevel extends Blinds {
  hands: number;
}

export interface TournamentConfig {
  name: string;
  /** The structure played. Events saved before Regular, Turbo and Deepstack were recorded used 'other' for them. */
  format?: TournamentFormat;
  /** Total cost of an entry in cents, fee included. */
  buyIn: number;
  /**
   * Part of each buy-in kept as the fee, in cents, whether or not late registration is open. Older events kept a fee
   * only in `registration.fee`; when both are present they agree.
   */
  fee?: number;
  /** A guaranteed prize pool in cents: the pool is the larger of the guarantee and the entries' contributions. */
  guarantee?: number;
  stacks: number[];
  payouts: number[];
  levels: TournamentLevel[];
  opponents: RandomOpponentChoice;
  /** With 'mixed' opponents: 'buy-in' draws each type with the shares in fieldMix. Older events draw them evenly. */
  opponentMix?: 'buy-in';
  randomizeStacks?: true;
  registration?: {
    /** Fewest late opponents. With lateEntriesMax, the count is drawn once from the range when the event starts. */
    lateEntries: number;
    lateEntriesMax?: number;
    lateLevels: number; lateStack: number; fee: number; entry: 'regular' | 'late';
    /**
     * 'standard': paid places and amounts follow the final field (see standardPayouts). Events saved without it
     * scale the configured payouts as fixed weights, so their paid places never change.
     */
    structure?: 'standard';
  };
}

export const HYPER_DEFAULTS: TournamentConfig = {
  name: '7-player hyper',
  buyIn: 200,
  stacks: Array<number>(7).fill(2500),
  payouts: [900, 500, 0, 0, 0, 0, 0],
  levels: [100, 150, 200, 300, 400, 600, 1000, 1500, 2000, 3000].map((bb) =>
    ({ sb: bb / 2, bb, ante: bb, anteType: 'bb' as const, hands: 4 })),
  opponents: 'mixed',
};

export const DEEP_STACK_DEFAULTS: TournamentConfig = {
  ...HYPER_DEFAULTS,
  name: '7-player deep stack',
  format: 'other',
  stacks: Array<number>(7).fill(5000),
  levels: [50, 80, 100, 150, 200, 300, 400, 600, 800, 1200, 1600, 2400, 3200, 4800].map((bb) =>
    ({ sb: Math.floor(bb / 2), bb, ante: bb, anteType: 'bb' as const, hands: 12 })),
};

export const MTT_DEFAULTS: TournamentConfig = {
  ...DEEP_STACK_DEFAULTS,
  name: '21-player multi-table tournament',
  stacks: Array<number>(3 * TABLE_CAPACITY).fill(5000),
  // The standard structure for 21 entries at $2: four places paid.
  payouts: Array.from({ length: 3 * TABLE_CAPACITY }, (_, i) => standardPayouts(3 * TABLE_CAPACITY, 3 * TABLE_CAPACITY * 200)[i] ?? 0),
};

/** Largest opening field and late-entry count the setup accepts. Each round plays one hand at every table. */
/** Starting players. Each hand also plays one hand at every other table, so a full field takes about half a second per hand. */
export const MAX_FIELD = 1000;
export const MAX_LATE_ENTRIES = 500;

/** Big blinds for every structure preset. Small blinds are half, and each level has a big-blind ante. */
const BLIND_LADDER = [100, 150, 200, 300, 400, 500, 600, 800, 1000, 1200, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 8000,
  10000, 12000, 15000, 20000, 25000, 30000, 40000, 50000, 60000, 80000, 100000];

export type StructurePreset = 'deepstack' | 'regular' | 'turbo' | 'hyper';

/**
 * Starting depth and level length for common tournament speeds. Levels count the hero's hands. Deeper stacks and
 * longer levels leave more play before the antes and blinds force all-ins.
 */
export const STRUCTURE_PRESETS: Record<StructurePreset, { label: string; stack: number; handsPerLevel: number; format: TournamentFormat }> = {
  deepstack: { label: 'Deepstack', stack: 20000, handsPerLevel: 15, format: 'deepstack' },
  regular: { label: 'Regular', stack: 10000, handsPerLevel: 10, format: 'regular' },
  turbo: { label: 'Turbo', stack: 5000, handsPerLevel: 6, format: 'turbo' },
  hyper: { label: 'Hyper', stack: 2500, handsPerLevel: 3, format: 'hyper' },
};

export function presetLevels(preset: StructurePreset): TournamentLevel[] {
  const { handsPerLevel } = STRUCTURE_PRESETS[preset];
  return BLIND_LADDER.map((bb) => ({ sb: bb / 2, bb, ante: bb, anteType: 'bb' as const, hands: handsPerLevel }));
}

/**
 * Estimated share of each opponent type by buy-in in cents. Anchors are set a little tougher than a typical player
 * pool: recreational players (passive rookies and a few maniacs) dominate the smallest buy-ins, and regulars grow on
 * a log scale with the stakes.
 */
const MIX_ANCHORS: { buyIn: number; mix: Record<OpponentType, number> }[] = [
  { buyIn: 100, mix: { rookie: 40, maniac: 8, unknown: 32, regular: 20 } },
  { buyIn: 1000, mix: { rookie: 31, maniac: 6, unknown: 33, regular: 30 } },
  { buyIn: 10000, mix: { rookie: 22, maniac: 4, unknown: 34, regular: 40 } },
  { buyIn: 100000, mix: { rookie: 13, maniac: 2, unknown: 30, regular: 55 } },
  { buyIn: 1000000, mix: { rookie: 4, maniac: 1, unknown: 25, regular: 70 } },
];

/** Whole-percent shares of each opponent type for a buy-in, summing to 100. Unknowns take the rounding remainder. */
export function fieldMix(buyIn: number): Record<OpponentType, number> {
  const upper = MIX_ANCHORS.findIndex((anchor) => anchor.buyIn >= buyIn);
  if (upper <= 0) return { ...MIX_ANCHORS[upper < 0 ? MIX_ANCHORS.length - 1 : 0].mix };
  const low = MIX_ANCHORS[upper - 1], high = MIX_ANCHORS[upper];
  const t = Math.log(buyIn / low.buyIn) / Math.log(high.buyIn / low.buyIn);
  const share = (type: OpponentType) => Math.round(low.mix[type] + t * (high.mix[type] - low.mix[type]));
  const rookie = share('rookie'), maniac = share('maniac'), regular = share('regular');
  return { regular, unknown: 100 - rookie - maniac - regular, rookie, maniac };
}

function drawOpponent(config: TournamentConfig, random: () => number): OpponentType {
  if (config.opponents !== 'mixed') return config.opponents;
  if (config.opponentMix !== 'buy-in') return CLASSIC_OPPONENT_TYPES[Math.floor(random() * CLASSIC_OPPONENT_TYPES.length)];
  const mix = fieldMix(config.buyIn);
  let roll = random() * 100;
  for (const type of OPPONENT_TYPES) if ((roll -= mix[type]) < 0) return type;
  return OPPONENT_TYPES.at(-1)!;
}

export type TournamentProfiles = Record<OpponentType, ProfileRevision>;

interface Finish {
  place: number;
  tied: number;
  prize: number;
}

interface Player {
  seat: number;
  type: OpponentType;
  stack: number;
  finish: Finish | null;
  /** The player's own lasting tendencies; events saved before traits have none. */
  traits?: OpponentTraits;
}

/** Each player's traits come from a stream of their own, so the deal and every other draw stay the same. */
const traitsFor = (seed: number, seat: number) => drawTraits(seededRandom(stepSeed(seed, -5000 - seat)));

interface DealtHand {
  sim: Omit<Simulation, 'preflopCharts'>;
  lineup: number[];
  level: number;
  chartRefs: { id: string; revision: number }[];
  tableNumber?: number;
  fieldStacks?: number[];
  smallBlind?: number;
  moves?: TournamentMove[];
}

interface CompletedHand {
  id: string;
  number: number;
  level: number;
  net: number;
  eliminated: number[];
  tableNumber?: number;
  backgroundTables?: number[];
  moves?: TournamentMove[];
}

export interface Tournament {
  id: string;
  createdAt: string;
  seed: number;
  config: TournamentConfig;
  /** Dealt layout when the configured stacks were used as a chip budget. */
  startingStacks?: number[];
  players: Player[];
  /** Profile revisions pinned at the start. Events saved before the maniac type have no maniac entry. */
  profiles: Partial<Record<OpponentType, number>>;
  current: DealtHand | null;
  history: CompletedHand[];
  /** When the hero's finish was first recorded (ISO). Events saved before this have none. */
  heroFinishedAt?: string;
  field?: { tables: TournamentTable[]; backgroundHands: number };
  registration?: { state: TournamentRegistration; roundsPlayed: number };
  /** Rounds the remaining field played after the hero was out. Events with registration count rounds there instead. */
  playedOut?: number;
}

export interface TournamentSummary {
  id: string;
  name: string;
  createdAt: string;
  buyIn: number;
  fieldSize: number;
  randomized: boolean;
  remaining: number;
  level: number;
  completed: number;
  finish: Finish | null;
  /** When the hero's finish was recorded (ISO), if known. */
  finishedAt?: string;
  entryStatus?: 'waiting' | 'missed' | 'eliminated';
}

/** Whether the hero bought into the event. An event watched without registering costs nothing. */
export const heroEntered = (entry: Pick<TournamentSummary, 'entryStatus'>) => entry.entryStatus !== 'waiting' && entry.entryStatus !== 'missed';

export interface TournamentView extends TournamentSummary {
  revision: number;
  config: TournamentConfig;
  players: Player[];
  history: CompletedHand[];
  handsUntilIncrease: number | null;
  nextLevel: number;
  field?: { tables: Pick<TournamentTable, 'number' | 'seats' | 'handsPlayed' | 'waiting'>[]; backgroundHands: number };
  registration?: ReturnType<typeof registrationSnapshot> & { payouts: number[]; placesPaid: number; cutoff: number; perEntry: number; batchRounds: number };
  table: { hand: HandRecord; done: boolean; lineup: number[]; number?: number; fieldStacks?: number[]; moves?: TournamentMove[] } | null;
}

const HERO = 1;
const maxAmount = Math.floor(Number.MAX_SAFE_INTEGER / 100);
const amount = (value: unknown, minimum = 0): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maxAmount;
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function tournamentConfigProblem(value: unknown): string | null {
  if (!object(value)) return 'Enter tournament settings.';
  const { name, buyIn, stacks, payouts, levels, opponents, opponentMix, randomizeStacks, format, registration, fee, guarantee } = value;
  if (typeof name !== 'string' || !name.trim() || name.length > 80 || !amount(buyIn)) return 'Enter a name and a valid buy-in.';
  if (format !== undefined && (typeof format !== 'string' || !Object.hasOwn(TOURNAMENT_FORMAT_LABELS, format))) return 'Choose a supported tournament format.';
  if (fee !== undefined && (!amount(fee) || fee > buyIn)) return 'The entry fee must fit within the buy-in.';
  if (guarantee !== undefined && !amount(guarantee, 1)) return 'Enter a guaranteed prize pool above $0, or leave it empty.';
  const registrationFee = object(registration) ? registration.fee : undefined;
  if (fee !== undefined && registrationFee !== undefined && fee !== registrationFee) return 'The entry fee must be the same for every entry.';
  const keptFee = typeof fee === 'number' ? fee : typeof registrationFee === 'number' ? registrationFee : 0;
  // Every paid entry must add to the prize pool unless a guarantee funds it.
  if (guarantee === undefined && typeof buyIn === 'number' && buyIn > 0 && keptFee >= buyIn) {
    return 'The fee takes the whole buy-in, so the prize pool would be $0. Lower the fee or add a guaranteed prize pool.';
  }
  if (guarantee === undefined && buyIn === 0) return 'A free event needs a guaranteed prize pool.';
  if (!Array.isArray(stacks) || stacks.length < 2 || stacks.length > MAX_FIELD || !stacks.every((stack) => amount(stack, 1))) {
    return `Enter 2 to ${MAX_FIELD} players with a positive whole-chip starting stack.`;
  }
  const total = stacks.reduce((sum, stack) => sum + stack, 0);
  if (!amount(total, 1)) return 'The total starting stack is too large.';
  if (randomizeStacks !== undefined && randomizeStacks !== true) return 'Choose a supported starting stack mode.';
  if (randomizeStacks && total === stacks.length) return 'Add more starting chips to deal unequal stacks.';
  if (!Array.isArray(payouts) || payouts.length !== stacks.length || !amount(payouts[0], 1) ||
      !payouts.every((prize, index) => amount(prize) && (index === 0 || prize <= payouts[index - 1]))) {
    return 'Enter payouts in descending order with a positive first prize. Use zero for an unpaid place.';
  }
  if (!Array.isArray(levels) || !levels.length) return 'Enter at least one blind level.';
  let previous = 0;
  for (const level of levels) {
    if (!object(level) || !amount(level.bb, previous + 1) || !amount(level.sb, 1) || level.sb >= level.bb ||
        !amount(level.ante) || !amount(level.hands, 1) ||
        !['none', 'bb', 'each'].includes(String(level.anteType)) || (level.anteType === 'none' && level.ante !== 0)) {
      return 'Enter increasing big blinds, smaller positive small blinds, and valid ante and hand counts.';
    }
    previous = level.bb;
  }
  if (opponents !== 'mixed' && !OPPONENT_TYPES.includes(opponents as OpponentType)) return 'Choose an opponent type.';
  if (opponentMix !== undefined && opponentMix !== 'buy-in') return 'Choose a supported opponent mix.';
  if (registration !== undefined) {
    if (!object(registration) || stacks.length < 3) return 'Registration needs at least three players at the start.';
    const { lateEntries, lateEntriesMax, lateLevels, lateStack, fee, entry, structure } = registration;
    if (structure !== undefined && structure !== 'standard') return 'Choose a supported payout structure.';
    if (!amount(lateEntries) || lateEntries > MAX_LATE_ENTRIES) return `Enter 0 to ${MAX_LATE_ENTRIES} late opponents.`;
    if (lateEntriesMax !== undefined && (!amount(lateEntriesMax) || lateEntriesMax < lateEntries || lateEntriesMax > MAX_LATE_ENTRIES)) {
      return `Enter a late-entry range from 0 to ${MAX_LATE_ENTRIES}, with the fewest no larger than the most.`;
    }
    if (!amount(lateLevels, 1) || lateLevels >= levels.length || lateLevels > 100) return 'Choose a cutoff level before the final blind level.';
    const mostLate = typeof lateEntriesMax === 'number' ? lateEntriesMax : lateEntries;
    if (!amount(lateStack, 1) || !amount(total + (mostLate + Number(entry === 'late')) * lateStack, 1)) return 'Enter a valid whole-chip late-entry stack.';
    if (!amount(fee) || fee > buyIn) return 'The entry fee must fit within the buy-in.';
    if (entry !== 'regular' && entry !== 'late') return 'Choose when to register.';
  }
  return null;
}

export class TournamentError extends Error {}

function randomStartingStacks(stacks: number[], seed: number): number[] {
  const random = seededRandom(stepSeed(seed, -3));
  const count = stacks.length;
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const total = sum(stacks);
  const reserve = Math.max(1, Math.floor(total / (2 * count)));
  const pool = total - reserve * count;
  const weights = stacks.map(() => 1 + Math.floor(random() * 16));
  const weightTotal = sum(weights);
  const dealt = weights.map((weight) => reserve + Math.floor(pool * weight / weightTotal));
  const first = Math.floor(random() * count);
  const remainder = total - sum(dealt);
  for (let i = 0; i < remainder; i++) dealt[(first + i) % count]++;
  if (dealt.every((stack) => stack === dealt[0])) {
    const shift = Math.max(1, Math.floor(dealt[0] / 4));
    dealt[first] += shift;
    dealt[(first + 1) % count] -= shift;
  }
  return dealt;
}

export function newTournament(id: string, seed: number, config: TournamentConfig, profiles: TournamentProfiles): Tournament {
  const problem = tournamentConfigProblem(config);
  if (problem) throw new TournamentError(problem);
  const random = seededRandom(stepSeed(seed, -2));
  const startingStacks = config.randomizeStacks ? randomStartingStacks(config.stacks, seed) : undefined;
  const late = config.registration;
  // The late count is drawn once, reproducibly, and stays on the server like the deal seeds.
  const lateEntries = late && late.lateEntriesMax !== undefined
    ? late.lateEntries + Math.floor(seededRandom(stepSeed(seed, -11))() * (late.lateEntriesMax - late.lateEntries + 1))
    : late?.lateEntries;
  let registration = late && newTournamentRegistration({
    openingEntries: config.stacks.length - 1, lateEntries: lateEntries!,
    lateLevels: late.lateLevels, buyIn: config.buyIn, fee: late.fee, ...(config.guarantee ? { guarantee: config.guarantee } : {}),
  }, stepSeed(seed, -10));
  if (registration && config.registration?.entry === 'regular') registration = registerTournamentHero(registration);
  if (registration) for (const _ of registration.openingArrivals) registration = advanceRegistration(registration);
  const waitForHero = registration && !registration.heroEntry;
  return {
    id, seed, config: structuredClone(config), createdAt: new Date().toISOString(),
    ...(startingStacks ? { startingStacks } : {}),
    players: (startingStacks ?? config.stacks).map((stack, index) => ({
      seat: index + 1, stack: index === 0 && waitForHero ? 0 : stack, finish: null,
      type: index === 0 ? 'unknown' : drawOpponent(config, random),
      ...(index === 0 ? {} : { traits: traitsFor(seed, index + 1) }),
    })),
    profiles: Object.fromEntries(OPPONENT_TYPES.map((type) => [type, profiles[type].revision])) as Tournament['profiles'],
    current: null,
    history: [],
    // Late registration can grow any field past one table, so it always uses table seating.
    ...(config.stacks.length > TABLE_CAPACITY || registration ? {
      field: { tables: seatTournamentField(config.stacks.length, seededRandom(stepSeed(seed, -4)), waitForHero ? HERO : undefined), backgroundHands: 0 },
    } : {}),
    ...(registration ? { registration: { state: registration, roundsPlayed: 0 } } : {}),
  };
}

function levelAt(config: TournamentConfig, completed: number) {
  for (let index = 0; index < config.levels.length - 1; index++) {
    const { hands } = config.levels[index];
    if (completed < hands) return { index, untilIncrease: hands - completed };
    completed -= hands;
  }
  return { index: config.levels.length - 1, untilIncrease: null };
}

function currentDone(tournament: Tournament): boolean {
  return !!tournament.current && tournament.current.sim.hand.id === tournament.history.at(-1)?.id;
}

const roundsPlayed = (tournament: Tournament) =>
  tournament.registration?.roundsPlayed ?? tournament.history.length + (tournament.playedOut ?? 0);

function tournamentRegistrationView(tournament: Tournament): TournamentView['registration'] {
  const state = tournament.registration?.state;
  if (!state) return undefined;
  const snapshot = registrationSnapshot(state);
  const { untilIncrease } = levelAt(tournament.config, roundsPlayed(tournament));
  const payouts = tournament.config.registration?.structure === 'standard'
    ? standardPayouts(snapshot.entries, snapshot.prizePool)
    : registrationPayouts(tournament.config.payouts.slice(0, snapshot.entries), snapshot.prizePool);
  return { ...snapshot, cutoff: state.config.lateLevels, perEntry: state.config.buyIn - state.config.fee,
    payouts, placesPaid: payouts.filter((prize) => prize > 0).length,
    batchRounds: snapshot.phase === 'closed' ? 0 : Math.min(untilIncrease ?? 1, 12) };
}

export function tournamentSummary(tournament: Tournament): TournamentSummary {
  const { id, config, createdAt, players, current, history } = tournament;
  const state = tournament.registration?.state;
  const snapshot = state && registrationSnapshot(state);
  const waiting = state && !state.heroEntry;
  const finish = players[HERO - 1].finish;
  const entryStatus = waiting ? snapshot?.phase === 'closed' ? 'missed' : 'waiting'
    : finish && snapshot?.phase === 'late' ? 'eliminated' : undefined;
  return {
    id, createdAt, name: config.name, buyIn: config.buyIn, fieldSize: snapshot?.entries ?? players.length, randomized: config.randomizeStacks === true,
    remaining: players.filter((player) => player.stack > 0).length,
    // Once the field is played out, show the level its last round was played at.
    level: (tournament.playedOut ? levelAt(config, roundsPlayed(tournament) - 1).index
      : current?.level ?? levelAt(config, roundsPlayed(tournament)).index) + 1, completed: history.length,
    finish: snapshot?.phase === 'late' ? null : finish,
    ...(finish && tournament.heroFinishedAt && snapshot?.phase !== 'late' ? { finishedAt: tournament.heroFinishedAt } : {}),
    ...(entryStatus ? { entryStatus } : {}),
  };
}

export function tournamentView(tournament: Tournament, revision: number): TournamentView {
  const { current, config, history, players, field } = tournament;
  const done = currentDone(tournament);
  const hand = current?.sim.hand;
  const upcoming = levelAt(config, roundsPlayed(tournament));
  const registration = tournamentRegistrationView(tournament);
  // Never send unrevealed opponent cards or the unrevealed runout for a live hand.
  // The deal seed could reconstruct those cards and is kept on the server too.
  const visible = hand && !done && hand.origin.kind === 'simulated'
    ? { ...hand, origin: { ...hand.origin, seed: 0 },
      holeCards: { [hand.heroSeat]: hand.holeCards[hand.heroSeat] } }
    : hand;
  return {
    ...tournamentSummary(tournament),
    config: tournament.startingStacks ? { ...config, stacks: tournament.startingStacks } : config,
    players, history, revision,
    handsUntilIncrease: upcoming.untilIncrease,
    nextLevel: upcoming.index + 1,
    ...(registration ? { registration } : {}),
    ...(field ? { field: { tables: field.tables.map(({ number, seats, handsPlayed, waiting }) => ({ number, seats, handsPlayed, ...(waiting ? { waiting } : {}) })),
      backgroundHands: field.backgroundHands } } : {}),
    table: current && visible ? { hand: visible, lineup: current.lineup, done,
      ...(current.tableNumber === undefined ? {} : { number: current.tableNumber, fieldStacks: current.fieldStacks }),
      ...(current.moves ? { moves: current.moves } : {}),
    } : null,
  };
}

/** Where the button and big blind were on a single table's last deal. */
interface ButtonState { lineup: number[]; buttonSeat: number; tableSize: number }

const lastDeal = (current: DealtHand | null): ButtonState | null => current &&
  { lineup: current.lineup, buttonSeat: current.sim.hand.buttonSeat, tableSize: current.sim.hand.settings.tableSize };

function buttonFor(tournament: Tournament, lineup: number[], previous = lastDeal(tournament.current)): number {
  if (!previous) return 1 + Math.floor(seededRandom(stepSeed(tournament.seed, -1))() * lineup.length);
  const { buttonSeat, tableSize } = previous;
  const next = (after: number) => lineup.find((seat) => seat > after) ?? lineup[0];
  if (lineup.length === 2) {
    const previousBB = previous.lineup[bbSeat(buttonSeat, tableSize) - 1];
    const nextBB = next(previousBB);
    return lineup[0] === nextBB ? 2 : 1;
  }
  return lineup.indexOf(next(previous.lineup[buttonSeat - 1])) + 1;
}

function tableSeed(tournament: Tournament, round: number, tableNumber: number): number {
  return stepSeed(stepSeed(tournament.seed, round), tableNumber);
}

interface TableResult {
  table?: TournamentTable;
  lineup: number[];
  net: Record<number, number>;
  bigBlind?: number;
  smallBlind?: number;
}

function backgroundResults(tournament: Tournament, profiles: TournamentProfiles, charts: ChartRevision[], round: number, level: number,
  skipTable?: number, legacyRound = false): TableResult[] {
  return (tournament.field?.tables ?? []).filter((table) => table.number !== skipTable).flatMap((table) => {
    const seed = tableSeed(tournament, round, table.number);
    const { lineup, buttonSeat, bigBlind, smallBlind, vacantPositions } = tableDeal(table, seededRandom(seed), legacyRound);
    if (lineup.length < 2) return [];
    const sim = tournamentSimulation(tournament, profiles, charts, lineup, buttonSeat, 1, level, round, seed, table.number, vacantPositions);
    const net = playUnattendedHand(sim, profiles).outcome?.net;
    if (!net) throw new Error(`Could not settle tournament table ${table.number}.`);
    return [{ table, lineup, bigBlind, smallBlind, net }];
  });
}

/**
 * Groups players eliminated in the same round into finishing tiers, best first, with seats ascending in each tier.
 * At one table, a larger starting stack finishes higher and equal stacks tie. Every table plays one hand per round,
 * as in hand-for-hand play, so players eliminated at different tables tie: each tier holds the players of the same
 * stack rank at their own tables.
 */
export function eliminationTiers(busted: { seat: number; stack: number; table: number }[]): number[][] {
  const tiers: number[][] = [];
  for (const table of new Set(busted.map((player) => player.table))) {
    const here = busted.filter((player) => player.table === table);
    const stacks = [...new Set(here.map((player) => player.stack))].sort((a, b) => b - a);
    for (const player of here) (tiers[stacks.indexOf(player.stack)] ??= []).push(player.seat);
  }
  return tiers.map((tier) => tier.sort((a, b) => a - b));
}

function admitPlayers(tournament: Tournament, count: number, hero = false) {
  if (!count) return;
  for (const player of tournament.players) if (player.finish) player.finish.place += count;
  if (hero) {
    tournament.players[HERO - 1].stack = tournament.config.registration!.lateStack;
    return;
  }
  for (let i = 0; i < count; i++) {
    const seat = tournament.players.length + 1;
    const random = seededRandom(stepSeed(tournament.seed, -1000 - seat));
    tournament.players.push({ seat, stack: tournament.config.registration!.lateStack, finish: null, type: drawOpponent(tournament.config, random),
      traits: traitsFor(tournament.seed, seat) });
  }
}

function advanceRoundRegistration(tournament: Tournament, level: number) {
  const registration = tournament.registration;
  if (!registration) return;
  const { state } = registration;
  const { untilIncrease } = levelAt(tournament.config, registration.roundsPlayed++);
  if (registrationSnapshot(state).phase === 'closed' || untilIncrease === null) return;
  const hands = tournament.config.levels[level].hands;
  const throughRound = hands - untilIncrease + 1;
  const accepted = Number(BigInt(state.lateArrivals[level]) * BigInt(throughRound) / BigInt(hands));
  admitPlayers(tournament, accepted - (state.acceptedThisLevel ?? 0));
  registration.state = untilIncrease === 1 ? advanceRegistration(state) : { ...state, acceptedThisLevel: accepted };
}

function awardPrizes(tournament: Tournament) {
  const registration = tournamentRegistrationView(tournament);
  if (registration && registration.phase !== 'closed') return;
  const payouts = registration?.payouts ?? tournament.config.payouts;
  const alive = tournament.players.filter((player) => player.stack > 0);
  if (alive.length === 1) alive[0].finish = { place: 1, tied: 1, prize: 0 };
  const rankCounts = new Map<number, number>();
  for (const { finish } of tournament.players) {
    if (!finish) continue;
    const { place, tied } = finish;
    const prize = payouts.slice(place - 1, place - 1 + tied).reduce((total, value) => total + value, 0);
    const index = rankCounts.get(place) ?? 0;
    finish.prize = Math.floor(prize / tied) + Number(index < prize % tied);
    rankCounts.set(place, index + 1);
  }
}

function applyRound(tournament: Tournament, results: TableResult[], backgroundHands: number, level: number): number[] {
  const startingStacks = tournament.players.map((player) => player.stack);
  const nextStacks = [...startingStacks];
  const tableOf = new Map<number, number>();
  for (const result of results) result.lineup.forEach((seat, i) => {
    nextStacks[seat - 1] += result.net[i + 1];
    tableOf.set(seat, result.table?.number ?? 0);
  });
  const sum = (stacks: number[]) => stacks.reduce((total, stack) => total + stack, 0);
  if (nextStacks.some((stack) => !Number.isSafeInteger(stack) || stack < 0) || sum(startingStacks) !== sum(nextStacks)) {
    throw new Error('The tournament chip total did not balance.');
  }
  tournament.players.forEach((player, i) => { player.stack = nextStacks[i]; });
  if (tournament.field) {
    for (const { table, bigBlind, smallBlind } of results) if (table && bigBlind !== undefined) {
      table.lastBigBlind = bigBlind;
      if (smallBlind !== undefined) table.lastSmallBlind = smallBlind;
      table.handsPlayed++;
    }
    tournament.field.backgroundHands += backgroundHands;
  }
  const tiers = eliminationTiers(tournament.players.filter(({ seat }) => startingStacks[seat - 1] > 0 && nextStacks[seat - 1] === 0)
    .map(({ seat }) => ({ seat, stack: startingStacks[seat - 1], table: tableOf.get(seat)! })));
  let place = nextStacks.filter((stack) => stack > 0).length + 1;
  for (const tier of tiers) {
    const tied = tier.length;
    for (const seat of tier) tournament.players[seat - 1].finish = { place, tied, prize: 0 };
    place += tied;
  }
  advanceRoundRegistration(tournament, level);
  awardPrizes(tournament);
  return tiers.flat();
}

function settle(tournament: Tournament, replay: Replay, profiles: TournamentProfiles, charts: ChartRevision[]): HandRecord {
  const { sim, lineup, level, tableNumber, smallBlind, moves } = tournament.current!;
  const { hand } = sim;
  const net = replay.outcome?.net;
  if (!net || currentDone(tournament)) throw new Error('The hand must finish before it can be settled.');
  const heroTable = tournament.field?.tables.find((table) => table.number === tableNumber);
  const bb = bbSeat(hand.buttonSeat, lineup.length, hand.vacantPositions);
  const others = backgroundResults(tournament, profiles, charts, roundsPlayed(tournament) + 1, level, tableNumber, smallBlind === undefined);
  const eliminated = applyRound(tournament, [{ table: heroTable, lineup, net, smallBlind, bigBlind: heroTable?.seats.indexOf(lineup[bb - 1]) }, ...others], others.length, level);
  tournament.history.push({ id: hand.id, number: tournament.history.length + 1, level: level + 1, net: net[hand.heroSeat], eliminated,
    ...(tableNumber === undefined ? {} : { tableNumber, backgroundTables: others.map(({ table }) => table!.number) }),
    ...(moves ? { moves } : {}),
  });
  hand.notes = sim.notes.join('\n');
  return hand;
}

function tournamentSimulation(tournament: Tournament, profiles: TournamentProfiles, charts: ChartRevision[], lineup: number[],
  buttonSeat: number, heroSeat: number, level: number, number: number, seed: number, tableNumber?: number,
  vacantPositions?: HandRecord['vacantPositions']): Simulation {
  const { sb, bb, ante, anteType } = tournament.config.levels[level];
  const seats = lineup.map((playerId, i) => {
    const player = tournament.players[playerId - 1];
    return { seat: i + 1, name: `Player ${player.seat}`, stack: player.stack, type: player.type };
  });
  const seatTypes = Object.fromEntries(seats.map((seat) => [seat.seat, seat.type]));
  const traits = Object.fromEntries(lineup.flatMap((playerId, i) => {
    const player = tournament.players[playerId - 1];
    return player.traits && playerId !== HERO ? [[String(i + 1), player.traits]] : [];
  }));
  const sizes = referenceTableSizes('tournament', lineup.length, vacantPositions);
  const preflopCharts = charts.filter(({ chart }) => chart.spot.gameType === 'tournament' && sizes.includes(chart.spot.tableSize));
  return createSimulation({
    id: `${tournament.id}-${number}${lineup[heroSeat - 1] === HERO ? '' : `-table-${tableNumber}`}`,
    label: `${tournament.config.name} · Hand ${number}`,
    settings: {
      game: { type: 'tournament', format: tournament.config.format ?? 'hyper', buyIn: tournament.config.buyIn, name: tournament.config.name, level: level + 1,
        playersRemaining: tournament.players.filter((player) => player.stack > 0).length, chipAmounts: true },
      tableSize: lineup.length, blinds: { sb, bb, ante, anteType }, defaultStack: null,
    },
    buttonSeat, vacantPositions, heroSeat, seats, types: seatTypes, profiles, preflopCharts,
    start: { kind: 'tournament', tournamentId: tournament.id, handNumber: number, ...(tableNumber === undefined ? {} : { tableNumber }) },
    prior: [], knownHole: {}, knownBoard: [], seed, traits, pressure: tournamentPressure(tournament),
  });
}

/** The payout and field facts every player can see at the deal. Payouts are the current schedule until they lock. */
function tournamentPressure(tournament: Tournament): TournamentPressure {
  const alive = tournament.players.filter((player) => player.stack > 0).map((player) => player.stack);
  const schedule = tournamentRegistrationView(tournament)?.payouts ?? tournament.config.payouts;
  const total = alive.reduce((sum, stack) => sum + stack, 0);
  return {
    playersLeft: alive.length, payouts: schedule.filter((prize) => prize > 0),
    averageStack: alive.length ? Math.round(total / alive.length) : 0, shortestStack: alive.length ? Math.min(...alive) : 0,
  };
}

function prepareRound(tournament: Tournament, players: number[], round: number) {
  const { field } = tournament;
  if (!field) return;
  const prepared = prepareTournamentTables(field.tables, new Set(players), seededRandom(stepSeed(tournament.seed, -round - 5)));
  field.tables = prepared.tables;
  return prepared.moves;
}

function playBackgroundRound(tournament: Tournament, profiles: TournamentProfiles, charts: ChartRevision[]) {
  const round = roundsPlayed(tournament) + 1;
  const { index: level } = levelAt(tournament.config, round - 1);
  const players = tournament.players.filter((player) => player.stack > 0).map((player) => player.seat);
  if (players.length > 1) prepareRound(tournament, players, round);
  const results = players.length > 1 ? backgroundResults(tournament, profiles, charts, round, level) : [];
  applyRound(tournament, results, results.length, level);
}

export function simulateRegistrationRounds(tournament: Tournament, profiles: TournamentProfiles, charts: ChartRevision[]) {
  const snapshot = tournamentRegistrationView(tournament);
  if (!snapshot || snapshot.phase !== 'late') throw new TournamentError('Late registration is closed.');
  if (tournament.current && !currentDone(tournament)) throw new TournamentError('Finish your current hand first.');
  const hero = tournament.players[HERO - 1];
  for (let i = 0; i < snapshot.batchRounds; i++) {
    if (hero.stack > 0 && tournament.players.some((player) => player.seat !== HERO && player.stack > 0)) {
      if (i === 0) throw new TournamentError('You have a seat. Deal your next hand to continue.');
      break;
    }
    playBackgroundRound(tournament, profiles, charts);
  }
}

/** Plays one unattended hand at a single-table event that has no field layout. */
function playSingleTableRound(tournament: Tournament, profiles: TournamentProfiles, charts: ChartRevision[], previous: ButtonState | null): ButtonState {
  const round = roundsPlayed(tournament) + 1;
  const { index: level } = levelAt(tournament.config, round - 1);
  const lineup = tournament.players.filter((player) => player.stack > 0).map((player) => player.seat);
  const buttonSeat = buttonFor(tournament, lineup, previous);
  const sim = tournamentSimulation(tournament, profiles, charts, lineup, buttonSeat, 1, level, round, tableSeed(tournament, round, 1), 1);
  const net = playUnattendedHand(sim, profiles).outcome?.net;
  if (!net) throw new Error('Could not settle the tournament table.');
  applyRound(tournament, [{ lineup, net }], 0, level);
  return { lineup, buttonSeat, tableSize: sim.hand.settings.tableSize };
}

const MAX_PLAY_OUT_ROUNDS = 5000;

/**
 * After the hero is out, plays the rest of the field with reproducible seeds until one player holds every chip,
 * passing through any remaining late registration. Every other player's place and prize is then final.
 */
export function playOutTournament(tournament: Tournament, profiles: TournamentProfiles, charts: ChartRevision[]) {
  const hero = tournament.players[HERO - 1];
  const phase = () => tournamentRegistrationView(tournament)?.phase;
  if (hero.stack > 0 || (!hero.finish && phase() !== 'closed')) throw new TournamentError('You can play out the field after you’re eliminated.');
  if (tournament.current && !currentDone(tournament)) throw new TournamentError('Finish your current hand first.');
  const alive = () => tournament.players.filter((player) => player.stack > 0).length;
  if (alive() <= 1 && phase() !== 'late') throw new TournamentError('The tournament is already over.');
  let previous = lastDeal(tournament.current);
  for (let round = 0; alive() > 1 || phase() === 'late'; round++) {
    if (round === MAX_PLAY_OUT_ROUNDS) {
      throw new TournamentError(`The field did not finish within ${MAX_PLAY_OUT_ROUNDS.toLocaleString('en-US')} rounds. Add higher blind levels to end the event.`);
    }
    if (tournament.field) playBackgroundRound(tournament, profiles, charts);
    else previous = playSingleTableRound(tournament, profiles, charts, previous);
    tournament.playedOut = (tournament.playedOut ?? 0) + 1;
  }
}

export function enterTournamentLate(tournament: Tournament, profiles: TournamentProfiles, charts: ChartRevision[], seed: number) {
  const registration = tournament.registration;
  if (!registration || registrationSnapshot(registration.state).phase !== 'late') throw new TournamentError('Late registration is closed.');
  const enrolled = registerTournamentHero(registration.state);
  if (enrolled === registration.state) throw new TournamentError('You already entered this tournament.');
  registration.state = enrolled;
  admitPlayers(tournament, 1, true);
  return dealTournamentHand(tournament, profiles, charts, seed);
}

export function dealTournamentHand(tournament: Tournament, profiles: TournamentProfiles, charts: ChartRevision[], seed: number): HandRecord | null {
  const hero = tournament.players[HERO - 1];
  if (!hero.stack || hero.finish || (tournament.current && !currentDone(tournament))) {
    throw new TournamentError('The next hand is available after the current hand ends and while you have chips.');
  }
  const number = tournament.history.length + 1;
  const round = roundsPlayed(tournament) + 1;
  const players = tournament.players.filter((player) => player.stack > 0).map((player) => player.seat);
  if (players.length < 2) throw new TournamentError('Wait for late entrants before dealing another hand.');
  const { field } = tournament;
  const moves = prepareRound(tournament, players, round);
  const heroTable = field?.tables.find((table) => table.seats.includes(HERO));
  const tableNumber = heroTable?.number;
  const roundSeed = heroTable ? tableSeed(tournament, round, heroTable.number) : seed;
  const deal = heroTable && tableDeal(heroTable, seededRandom(roundSeed));
  const { lineup, buttonSeat } = deal ?? { lineup: players, buttonSeat: buttonFor(tournament, players) };
  const heroSeat = lineup.indexOf(HERO) + 1;
  const { index: level } = levelAt(tournament.config, round - 1);
  if (heroSeat === 0 || lineup.length < 2) {
    const results = backgroundResults(tournament, profiles, charts, round, level);
    applyRound(tournament, results, results.length, level);
    return null;
  }
  const sizes = new Set([...(field?.tables.map((table) => table.seats.filter((seat) => seat !== null).length - (table.waiting?.length ?? 0)) ?? [lineup.length])
    .flatMap((size) => referenceTableSizes('tournament', size)), ...referenceTableSizes('tournament', lineup.length, deal?.vacantPositions)]);
  const references = charts.filter(({ chart }) => chart.spot.gameType === 'tournament' && sizes.has(chart.spot.tableSize));
  const sim = tournamentSimulation(tournament, profiles, references, lineup, buttonSeat, heroSeat, level, number, roundSeed, tableNumber, deal?.vacantPositions);
  const status = advance(sim, profiles);
  const { preflopCharts: _, ...stored } = sim;
  tournament.current = {
    sim: stored, lineup, level,
    chartRefs: references.map(({ chart, revision }) => ({ id: chart.id, revision })),
    ...(heroTable && deal ? { tableNumber: heroTable.number, smallBlind: deal.smallBlind,
      fieldStacks: tournament.players.map((player) => player.stack) } : {}),
    ...(moves?.length ? { moves } : {}),
  };
  return status.kind === 'done' ? settle(tournament, status.replay, profiles, references) : null;
}

export function actInTournament(
  tournament: Tournament, action: HandAction, profiles: TournamentProfiles, charts: ChartRevision[],
): HandRecord | null {
  if (!tournament.current || currentDone(tournament) || tournament.players[HERO - 1].finish) throw new TournamentError('There is no decision to play.');
  const sim = { ...tournament.current.sim, preflopCharts: charts };
  const players = tournament.players.filter((player) => player.stack > 0);
  const registration = tournamentRegistrationView(tournament);
  const schedule = registration?.payouts ?? tournament.config.payouts;
  const payouts = registration && registration.phase !== 'closed' ? null : players.map((_, place) => schedule[place] ?? 0);
  const review = reviewPracticeDecision(sim.hand, replayHand(sim.hand), action, {
    charts, profiles, tournamentIcm: { players, payouts, lineup: tournament.current.lineup },
  });
  const status = heroAct(sim, action, profiles);
  if ('error' in status) throw new TournamentError(status.error);
  if (review) (sim.hand.decisionReviews ??= []).push(review);
  return status.kind === 'done' ? settle(tournament, status.replay, profiles, charts) : null;
}
