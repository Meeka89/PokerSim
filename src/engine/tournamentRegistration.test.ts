import { expect, it } from 'vitest';
import {
  advanceRegistration, newTournamentRegistration, paidPlaces, registerTournamentHero, registrationProblem, registrationSnapshot, standardPayouts,
} from './tournamentRegistration.ts';

const config = { openingEntries: 21, lateEntries: 9, lateLevels: 3, buyIn: 200, fee: 20 };

it('grows the prize pool by net contributions and locks it at the exact cutoff', () => {
  let state = newTournamentRegistration(config, 123);
  expect(registrationSnapshot(state)).toMatchObject({ phase: 'regular', level: null, entries: 0 });
  for (let i = 0; i < state.openingArrivals.length; i++) state = advanceRegistration(state);
  expect(registrationSnapshot(state)).toEqual({ phase: 'late', level: 1, regular: 21, late: 0, entries: 21, prizePool: 3780 });
  state = advanceRegistration(state);
  const previous = registrationSnapshot(state);
  expect(previous).toMatchObject({ phase: 'late', level: 2 });
  expect(previous.prizePool).toBe(3780 + state.lateArrivals[0] * 180);
  state = advanceRegistration(state);
  expect(registrationSnapshot(state)).toMatchObject({ phase: 'late', level: 3 });
  state = advanceRegistration(state);
  expect(registrationSnapshot(state)).toEqual({ phase: 'closed', level: 4, regular: 21, late: 9, entries: 30, prizePool: 5400 });
  expect(registerTournamentHero(state)).toBe(state);
  expect(advanceRegistration(state)).toBe(state);
});

it('accepts the player once before the start or on the final late level and resumes the same arrivals', () => {
  const start = newTournamentRegistration(config, 123);
  expect(newTournamentRegistration(config, 123)).toEqual(start);
  const early = registerTournamentHero(start);
  expect(early.heroEntry).toEqual({ phase: 'regular', level: null });
  expect(registrationSnapshot(early)).toMatchObject({ regular: 1, entries: 1, prizePool: 180 });
  expect(registerTournamentHero(early)).toBe(early);
  let late = start;
  for (let i = 0; i < start.openingArrivals.length + config.lateLevels - 1; i++) late = advanceRegistration(late);
  const registered = registerTournamentHero(late);
  expect(registered.heroEntry).toEqual({ phase: 'late', level: 3 });
  expect(advanceRegistration(JSON.parse(JSON.stringify(registered)))).toEqual(advanceRegistration(registered));
  expect(registrationSnapshot(advanceRegistration(registered))).toMatchObject({ phase: 'closed', late: 10, entries: 31, prizePool: 5580 });
});

it('can close at the start with a cents-exact prize pool and a fee', () => {
  let state = newTournamentRegistration({ ...config, lateLevels: 0, lateEntries: 0, buyIn: 101, fee: 100 }, 5);
  for (let i = 0; i < state.openingArrivals.length; i++) state = advanceRegistration(state);
  expect(registrationSnapshot(state)).toMatchObject({ phase: 'closed', entries: 21, prizePool: 21 });
  expect(registrationProblem({ ...config, lateLevels: 0 })).toBeTruthy();
  expect(registrationProblem({ ...config, fee: 201 })).toBeTruthy();
  expect(registrationProblem({ ...config, buyIn: Number.MAX_SAFE_INTEGER })).toBeTruthy();
});

it('pays 15% of the field, rounded up, on a curve that is steep at the top and flat toward the minimum cash', () => {
  // Paid places grow with the field, as real events announce when late registration closes.
  expect([1, 6, 7, 20, 21, 27, 34, 41, 70, 100].map(paidPlaces)).toEqual([1, 2, 2, 3, 4, 5, 6, 7, 11, 15]);
  // Single tables pay like sit-and-gos: winner takes all up to 5, two places for 6–8, three from 9.
  expect([2, 5, 6, 8, 9, 14].map(paidPlaces)).toEqual([1, 1, 2, 2, 3, 3]);
  expect(standardPayouts(6, 1200)).toEqual([751, 449]); // about 62.5/37.5, close to the usual 65/35
  expect(paidPlaces(0)).toBe(0);
  expect(standardPayouts(0, 0)).toEqual([]);
  // A small field pays close to the common 50/30/20 split.
  expect(standardPayouts(20, 3600)).toEqual([1775, 1065, 760]);
  for (const entries of [20, 21, 25, 34, 45, 70]) {
    const buyIn = 200;
    const pool = entries * (buyIn - 20);
    const payouts = standardPayouts(entries, pool);
    expect(payouts).toHaveLength(paidPlaces(entries));
    expect(payouts.reduce((sum, prize) => sum + prize, 0)).toBe(pool); // every cent of the pool is paid
    for (let i = 1; i < payouts.length; i++) expect(payouts[i]).toBeLessThan(payouts[i - 1]);
    // The minimum cash returns about two to four buy-ins, and first place takes between a quarter and a half.
    expect(payouts.at(-1)! / buyIn).toBeGreaterThan(2);
    expect(payouts.at(-1)! / buyIn).toBeLessThan(4);
    expect(payouts[0] / pool).toBeGreaterThan(0.25);
    expect(payouts[0] / pool).toBeLessThan(0.5);
  }
  // Larger fields flatten the top prize.
  expect(standardPayouts(70, 12600)[0] / 12600).toBeLessThan(standardPayouts(21, 3780)[0] / 3780);
});

it('never lets a paid pool fall below its guarantee', () => {
  let state = newTournamentRegistration({ ...config, guarantee: 10000 }, 123);
  for (let i = 0; i < state.openingArrivals.length; i++) state = advanceRegistration(state);
  // 21 entries contribute $37.80, so the $100 guarantee pays.
  expect(registrationSnapshot(state).prizePool).toBe(10000);
});
