import { seededRandom } from './drill.ts';

const OPENING_PERIODS = 3;

export interface RegistrationConfig {
  openingEntries: number;
  lateEntries: number;
  lateLevels: number;
  buyIn: number;
  fee: number;
  /** Guaranteed prize pool in cents; the pool never falls below it. */
  guarantee?: number;
}

export type RegistrationPhase = 'regular' | 'late' | 'closed';

export interface TournamentRegistration {
  config: RegistrationConfig;
  openingArrivals: number[];
  lateArrivals: number[];
  period: number;
  heroEntry: { phase: 'regular' | 'late'; level: number | null } | null;
  acceptedThisLevel?: number;
}

export function registrationProblem(config: RegistrationConfig): string | null {
  const { openingEntries, lateEntries, lateLevels, buyIn, fee } = config;
  if (![openingEntries, lateEntries, lateLevels, buyIn, fee].every((value) => Number.isSafeInteger(value) && value >= 0) || openingEntries < 2) {
    return 'Enter at least two opening entries and use nonnegative whole counts and valid dollar amounts.';
  }
  if (lateLevels > 100 || (lateEntries > 0 && lateLevels === 0)) return 'Set 1 to 100 late levels for late entries, or set both to zero.';
  if (fee > buyIn) return 'The entry fee must fit within the buy-in.';
  const entries = openingEntries + lateEntries + 1;
  if (!Number.isSafeInteger(entries) || !Number.isSafeInteger(entries * buyIn)) return 'The total buy-ins are too large.';
  return null;
}

function distributeEntries(entries: number, periods: number, random: () => number): number[] {
  if (periods === 0) return [];
  const weights = Array.from({ length: periods }, () => 1 + Math.floor(random() * 10));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  let elapsedWeight = 0;
  let assigned = 0;
  return weights.map((weight) => {
    elapsedWeight += weight;
    const throughPeriod = Number(BigInt(entries) * BigInt(elapsedWeight) / BigInt(totalWeight));
    const count = throughPeriod - assigned;
    assigned = throughPeriod;
    return count;
  });
}

export function newTournamentRegistration(config: RegistrationConfig, seed: number): TournamentRegistration {
  const problem = registrationProblem(config);
  if (problem) throw new Error(problem);
  const random = seededRandom(seed);
  return {
    config: { ...config },
    openingArrivals: distributeEntries(config.openingEntries, OPENING_PERIODS, random),
    lateArrivals: distributeEntries(config.lateEntries, config.lateLevels, random),
    period: 0,
    heroEntry: null,
  };
}

export function registrationSnapshot(state: TournamentRegistration) {
  const openingPeriods = state.openingArrivals.length;
  const elapsedLevels = Math.max(0, state.period - openingPeriods);
  const phase: RegistrationPhase = state.period < openingPeriods ? 'regular' : elapsedLevels < state.lateArrivals.length ? 'late' : 'closed';
  const openingEntries = state.openingArrivals.slice(0, state.period).reduce((total, entries) => total + entries, 0);
  const lateEntries = state.lateArrivals.slice(0, elapsedLevels).reduce((total, entries) => total + entries, 0);
  const regular = openingEntries + Number(state.heroEntry?.phase === 'regular');
  const late = lateEntries + (state.acceptedThisLevel ?? 0) + Number(state.heroEntry?.phase === 'late');
  const entries = regular + late;
  const { buyIn, fee, guarantee } = state.config;
  return { phase, level: phase === 'regular' ? null : elapsedLevels + 1, regular, late, entries,
    prizePool: Math.max(guarantee ?? 0, entries * (buyIn - fee)) };
}

export function advanceRegistration(state: TournamentRegistration): TournamentRegistration {
  if (state.period >= state.openingArrivals.length + state.lateArrivals.length) return state;
  const next = { ...state, period: state.period + 1 };
  delete next.acceptedThisLevel;
  return next;
}

export function registerTournamentHero(state: TournamentRegistration): TournamentRegistration {
  if (state.heroEntry) return state;
  const { phase, level } = registrationSnapshot(state);
  return phase === 'closed' ? state : { ...state, heroEntry: { phase, level } };
}

/**
 * Share of the field paid in the standard structure. Live events usually pay 10–15% of the field and online events
 * 12–15%. Small recreational events can reach about 20%.
 */
export const PAID_PERCENT = 15;

/**
 * Paid places for a field of this size: 15% of the entries, rounded up, so the count grows with late entries.
 * Single-table events pay a larger share, as sit-and-gos do: one place up to 5 entries, two for 6–8, and at least
 * three from 9.
 */
export function paidPlaces(entries: number): number {
  if (entries <= 0) return 0;
  const singleTable = entries <= 5 ? 1 : entries <= 8 ? 2 : 3;
  return Math.max(singleTable, Math.ceil(entries * PAID_PERCENT / 100));
}

/**
 * Standard payouts for the final field. Each paid place's share is proportional to 1 / (place + 0.5), so prizes fall
 * steeply at the top and flatten toward the minimum cash. Three places pay about 50/29/21, four about 42/25/18/14,
 * and eleven pay about 27% to first and 3.6% (about twice the buy-in) to the minimum cash.
 */
export function standardPayouts(entries: number, pool: number): number[] {
  const weights = Array.from({ length: paidPlaces(entries) }, (_, i) => Math.round(2_000_000 / (2 * i + 3)));
  return weights.length ? registrationPayouts(weights, pool) : [];
}

/** Uses the payout amounts as weights and allocates every cent in finishing order. */
export function registrationPayouts(weights: number[], pool: number): number[] {
  const total = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  const payouts = weights.map((weight) => Number(BigInt(weight) * BigInt(pool) / total));
  const remainder = pool - payouts.reduce((sum, prize) => sum + prize, 0);
  for (let i = 0; i < remainder; i++) payouts[i]++;
  return payouts;
}
