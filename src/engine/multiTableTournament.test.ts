import { describe, expect, it } from 'vitest';
import { seededRandom } from './drill.ts';
import { defaultProfiles } from './opponents.ts';
import { bbSeat } from './positions.ts';
import { lowStakesCharts } from './lowStakesCharts.ts';
import { reviewPracticeDecision } from './practiceReview.ts';
import { sevenMaxTournamentCharts } from './sevenMaxTournamentCharts.ts';
import { tournamentStackCharts } from './tournamentStackCharts.ts';
import { replayHand } from './replay.ts';
import { actInTournament, dealTournamentHand, eliminationTiers, enterTournamentLate, fieldMix, HYPER_DEFAULTS, MAX_FIELD, MAX_LATE_ENTRIES, MTT_DEFAULTS, newTournament, playOutTournament, presetLevels,
  simulateRegistrationRounds, STRUCTURE_PRESETS, tournamentConfigProblem, tournamentView, type StructurePreset, type Tournament, type TournamentProfiles } from './tournament.ts';
import { standardPayouts } from './tournamentRegistration.ts';
import { physicalSeatNumbers, prepareTournamentTables, seatTournamentField, tableDeal } from './tournamentTables.ts';
import type { HandRecord } from './types.ts';

// These seeded runs check seating, balancing and payouts through exact play, so they pin the policy they were written for.
const profiles = Object.fromEntries(defaultProfiles('2026-12-02T00:00:00Z').map((profile) => [profile.id, {
  profile: { ...profile, policyVersion: 2 as const }, revision: 1, savedAt: profile.updatedAt, note: '',
}])) as TournamentProfiles;

const liveConfig = {
  ...MTT_DEFAULTS, levels: MTT_DEFAULTS.levels.slice(0, 3).map((level) => ({ ...level, hands: 2 })),
  registration: { lateEntries: 8, lateLevels: 2, lateStack: 4500, fee: 19, entry: 'regular' as const, structure: 'standard' as const },
};

function finishHand(event: Tournament, settled: HandRecord | null) {
  for (let i = 0; !settled && i < 20; i++) {
    const { next } = replayHand(event.current!.sim.hand);
    settled = actInTournament(event, { seat: next!.seat, type: next!.canFold ? 'fold' : 'check' }, profiles, []);
  }
  if (!settled) throw new Error('Expected a settled hand.');
  return settled;
}

it('starts three tables, plays both unattended tables once, and resumes the same round from saved state', () => {
  const event = newTournament('field', 42, { ...MTT_DEFAULTS, levels: MTT_DEFAULTS.levels.map((level) => ({ ...level, hands: 1 })) }, profiles);
  const opening = dealTournamentHand(event, profiles, [], 90);
  expect(opening).toBeNull();
  const before = tournamentView(event, 1);
  expect(before.field?.tables.map(({ seats }) => seats.length)).toEqual([7, 7, 7]);
  expect(new Set(before.field?.tables.flatMap(({ seats }) => seats)).size).toBe(21);
  expect(before.table?.lineup).toContain(1);
  expect(Object.keys(before.table!.hand.holeCards)).toEqual([String(before.table!.hand.heroSeat)]);
  expect(before.table!.hand.settings.game).toMatchObject({ playersRemaining: 21, level: 1 });
  const copy = JSON.parse(JSON.stringify(event)) as Tournament;
  finishHand(event, opening);
  finishHand(copy, opening);
  expect(copy.field).toEqual(event.field);
  expect(copy.players).toEqual(event.players);
  expect(copy.history).toEqual(event.history);
  expect(event.field?.backgroundHands).toBe(2);
  expect(event.field?.tables.map(({ handsPlayed }) => handsPlayed)).toEqual([1, 1, 1]);
  expect(event.history[0].backgroundTables).toHaveLength(2);
  expect(event.players.some((player) => !before.table!.lineup.includes(player.seat) && player.stack !== 5000)).toBe(true);
  expect(event.players.reduce((sum, player) => sum + player.stack, 0)).toBe(105000);

  dealTournamentHand(event, profiles, [], 100);
  dealTournamentHand(copy, profiles, [], 999);
  expect(event.current?.sim.hand.holeCards).toEqual(copy.current?.sim.hand.holeCards);
  expect(event.current?.sim.fullBoard).toEqual(copy.current?.sim.fullBoard);
  expect(event.current?.sim.hand.settings.blinds.bb).toBe(80);
  expect(event.current?.tableNumber).toBe(before.table?.number);
  expect(event.current?.lineup).toEqual(before.table?.lineup);
});

it('preserves seats and balances a stranded table before breaking to a final table', () => {
  const tables = seatTournamentField(21, seededRandom(21));
  const stranded = tables[0].seats[0]!;
  const survivors = new Set([stranded, ...tables.slice(1).flatMap(({ seats }) => seats.filter((seat) => seat !== null))]);
  const { tables: active } = prepareTournamentTables(tables, survivors, seededRandom(4));
  expect(active).toHaveLength(3);
  expect(active[0].seats[0]).toBe(stranded);
  expect(active.map(({ seats }) => seats.filter((seat) => seat !== null).length)).toEqual([5, 5, 5]);
  expect(active.flatMap(({ seats }) => seats.filter((seat) => seat !== null)).sort((a, b) => a - b)).toEqual([...survivors].sort((a, b) => a - b));
  const finalists = new Set([stranded, ...[...survivors].slice(1, 7)]);
  const { tables: final, moves } = prepareTournamentTables(active, finalists, seededRandom(5));
  expect(final).toHaveLength(1);
  expect(new Set(final[0].seats)).toEqual(finalists);
  expect(moves.length).toBeGreaterThan(0);
  expect(moves.every(({ toTable, reason }) => toTable === final[0].number && reason === 'break')).toBe(true);
  expect(tables[0].seats).toHaveLength(7);
});

it('balances within one player by moving the player due the big blind to the short table\'s next big-blind seat', () => {
  const _ = null;
  const tables = [
    { number: 1, seats: [1, 2, 3, 4, 5, 6, 7], lastBigBlind: 2, handsPlayed: 4 },
    { number: 2, seats: [8, 9, 10, 11, 12, 13, 14], lastBigBlind: 6, handsPlayed: 4 },
    { number: 3, seats: [15, _, 16, _, _, _, _], lastBigBlind: 0, handsPlayed: 4 },
  ];
  const active = new Set(Array.from({ length: 16 }, (_, i) => i + 1));
  const { tables: balanced, moves } = prepareTournamentTables(tables, active, seededRandom(1));
  // Table 1 sends player 4 (next big blind after seat 3), table 2 sends player 8 (after seat 7, wrapping),
  // then table 1 sends player 5. Player 4 posts immediately, and 8 and 5 are due after player 16.
  expect(balanced.map(({ seats }) => seats)).toEqual([
    [1, 2, 3, _, _, 6, 7],
    [_, 9, 10, 11, 12, 13, 14],
    [15, 4, 16, 8, 5, _, _],
  ]);
  expect(moves.map(({ player, toSeat, reason }) => [player, toSeat, reason])).toEqual([
    [4, 2, 'balance'], [8, 4, 'balance'], [5, 5, 'balance'],
  ]);
  expect(tableDeal(balanced[2], seededRandom(1))).toMatchObject({ smallBlind: 0, bigBlind: 1 });
  expect(tables[0].seats).toEqual([1, 2, 3, 4, 5, 6, 7]); // the saved layout is not mutated
  // Already within one player: nobody moves.
  expect(prepareTournamentTables(balanced, active, seededRandom(2))).toEqual({ tables: balanced, moves: [] });
});

it('uses the worst open position after a resident big blind while leaving the busted small blind vacant', () => {
  const _ = null;
  const tables = [
    { number: 1, seats: [1, 2, 3, 4, 5, 6, 7], lastBigBlind: 6, handsPlayed: 4 },
    { number: 2, seats: [8, 9, 10, 11, 12, _, _], lastBigBlind: 1, lastSmallBlind: 0, handsPlayed: 4 },
  ];
  const { tables: balanced, moves } = prepareTournamentTables(tables, new Set([1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12]), seededRandom(1));
  expect(moves).toEqual([{ player: 1, fromTable: 1, fromSeat: 1, toTable: 2, toSeat: 6, reason: 'balance' }]);
  const target = balanced[1];
  const deal = tableDeal(target, () => 0);
  expect(deal).toMatchObject({ smallBlind: 1, bigBlind: 2, vacantPositions: { deadButton: false, deadSmallBlind: true } });
  expect(target.seats[deal.smallBlind]).toBeNull();
  expect(target.seats[deal.bigBlind]).toBe(10);
});

it('moves the hero into a lone big blind, preserves both gaps during play, and saves the moved seat, chips and hand order', () => {
  const event = newTournament('moved-hero', 4, MTT_DEFAULTS, profiles);
  event.field!.tables = [
    { number: 1, seats: [2, 3, 4, 1, 5, 6, 7], lastBigBlind: 2, lastSmallBlind: 1, handsPlayed: 4 },
    { number: 2, seats: [8, 9, 10, 11, 12, 13, 14], lastBigBlind: 6, lastSmallBlind: 5, handsPlayed: 4 },
    { number: 3, seats: [19, 20, 15, 16, 17, 18, 21], lastBigBlind: 0, lastSmallBlind: 6, handsPlayed: 4 },
  ];
  for (const seat of [14, 19, 20, 21]) {
    event.players[1].stack += event.players[seat - 1].stack;
    event.players[seat - 1].stack = 0;
    event.players[seat - 1].finish = { place: seat === 14 ? 18 : 19, tied: seat === 14 ? 1 : 3, prize: 0 };
  }
  expect(dealTournamentHand(event, profiles, [], 0)).toBeNull();
  const saved = JSON.parse(JSON.stringify(event)) as Tournament;
  const before = tournamentView(event, 2);
  expect(tournamentView(saved, 2)).toEqual(before);
  expect(before.table?.moves).toEqual([{ player: 1, fromTable: 1, fromSeat: 4, toTable: 3, toSeat: 2, reason: 'balance' }]);
  expect(before.field!.tables[2].seats).toEqual([null, 1, 15, 16, 17, 18, null]);
  expect(before.players[0].stack).toBe(5000);
  const { hand } = before.table!;
  const { heroSeat } = hand;
  expect(hand.vacantPositions).toEqual({ deadButton: true, deadSmallBlind: true });
  const replay = replayHand(hand);
  expect(replay.positions[heroSeat]).toBe('BB');
  expect(Object.values(replay.positions)).toEqual(['BB', 'UTG', 'LJ', 'HJ', 'CO']);
  expect(replay.frames[0].state.toAct).toBe(2);
  expect(replay.frames[0].potTotal).toBe(100); // BBA and BB only.
  expect(replay.forcedPosts[heroSeat]).toBe(100);
  const flop = replayHand({ ...hand, board: event.current!.sim.fullBoard.slice(0, 3), actions: [
    ...[2, 3, 4, 5].map((seat) => ({ seat, type: 'call' as const })), { seat: heroSeat, type: 'check' },
  ] });
  expect(flop.final?.phase).toBe('flop');
  expect(flop.next?.seat).toBe(heroSeat);
  const decision = { seat: heroSeat, type: replay.next!.canCheck ? 'check' as const : 'call' as const };
  expect(reviewPracticeDecision(hand, replay, decision, { charts: [], profiles })).toMatchObject({ kind: 'uncovered', frequency: null });
  // With the library, the empty button and small blind keep the full table's names and the review says what differs.
  const at = '2026-12-06T00:00:00.000Z';
  const library = [...lowStakesCharts(at), ...tournamentStackCharts(at), ...sevenMaxTournamentCharts(at)].map((chart) => ({ chart, revision: 1, savedAt: at, note: '' }));
  const graded = reviewPracticeDecision(hand, replay, decision, { charts: library, profiles })!;
  expect(graded.kind).toBe('chart');
  expect(graded.explanation).toContain('button and small blind seats are empty this hand');
  const done = finishHand(saved, null);
  expect(done.vacantPositions).toEqual(hand.vacantPositions);
  expect(saved.history[0].moves).toEqual(before.table!.moves);
  expect(saved.players.reduce((sum, player) => sum + player.stack, 0)).toBe(105000);
  expect(saved.field!.tables[2]).toMatchObject({ lastSmallBlind: 0, lastBigBlind: 1 });
  dealTournamentHand(saved, profiles, [], 0);
  const after = tournamentView(saved, 3).table!.hand;
  expect(replayHand(after).positions[after.heroSeat]).toBe('SB');
  expect(after.vacantPositions).toEqual({ deadButton: true, deadSmallBlind: false });
});

it('seats opening entries at three tables, adds late stacks once, and locks the cents-exact schedule at the cutoff', () => {
  const event = newTournament('live-registration', 42, liveConfig, profiles);
  const initial = tournamentView(event, 1);
  expect(initial.field?.tables.map(({ seats }) => seats.filter(Boolean).length)).toEqual([7, 7, 7]);
  expect(initial.registration).toMatchObject({ phase: 'late', regular: 21, late: 0, entries: 21, prizePool: 3801 });
  finishHand(event, dealTournamentHand(event, profiles, [], 0));
  const resumed = JSON.parse(JSON.stringify(event)) as Tournament;
  const inProgress = tournamentView(event, 2).registration!;
  expect(inProgress.late).toBeGreaterThan(0);
  expect(inProgress.late).toBeLessThan(8);
  expect(event.players.slice(21).every((player) => player.stack === 4500)).toBe(true);
  expect(tournamentView(resumed, 2)).toEqual(tournamentView(event, 2));

  for (let i = 0; i < 3; i++) {
    finishHand(event, dealTournamentHand(event, profiles, [], 0));
    finishHand(resumed, dealTournamentHand(resumed, profiles, [], 0));
    const view = tournamentView(event, i + 3);
    expect(tournamentView(resumed, i + 3).registration).toEqual(view.registration);
    expect(resumed.players).toEqual(event.players);
    expect(resumed.field).toEqual(event.field);
    expect(event.players.reduce((total, player) => total + player.stack, 0)).toBe(105000 + view.registration!.late * 4500);
    expect(view.registration!.prizePool).toBe(view.fieldSize * 181);
  }
  const locked = tournamentView(event, 6).registration!;
  expect(locked).toMatchObject({ phase: 'closed', regular: 21, late: 8, entries: 29, prizePool: 5249 });
  expect(locked.payouts.reduce((total, prize) => total + prize, 0)).toBe(5249);
  expect(() => enterTournamentLate(event, profiles, [], 0)).toThrow(/closed/);
  finishHand(event, dealTournamentHand(event, profiles, [], 0));
  expect(tournamentView(event, 7).registration).toEqual(locked);
  expect(event.field?.tables.length).toBeGreaterThan(3);
});

it('charges one late entry and deals it a full stack, and rejects a spectator’s first attempt after the cutoff', () => {
  const event = newTournament('watch-live', 28, { ...liveConfig, registration: { ...liveConfig.registration, entry: 'late' } }, profiles);
  expect(tournamentView(event, 1)).toMatchObject({ entryStatus: 'waiting', table: null, fieldSize: 20, registration: { regular: 20, late: 0 } });
  expect(() => dealTournamentHand(event, profiles, [], 0)).toThrow();
  simulateRegistrationRounds(event, profiles, []);
  const saved = JSON.parse(JSON.stringify(event)) as Tournament;
  const preEntry = tournamentView(saved, 2);
  expect(preEntry).toMatchObject({ level: 2, completed: 0, registration: { phase: 'late', level: 2 }, table: null });
  expect(preEntry.field!.backgroundHands).toBeGreaterThan(0);

  enterTournamentLate(event, profiles, [], 0);
  const played = tournamentView(event, 3);
  expect(event.registration?.state.heroEntry).toEqual({ phase: 'late', level: 2 });
  expect(played.entryStatus).toBeUndefined();
  const { hand } = played.table!;
  expect(hand.seats[hand.heroSeat - 1].stack).toBe(4500);
  expect(replayHand(hand).ok).toBe(true);
  expect(played.field!.tables.some(({ seats }) => seats.includes(1))).toBe(true);
  expect(played.registration!.prizePool).toBeGreaterThanOrEqual(preEntry.registration!.prizePool + 181);
  expect(() => enterTournamentLate(event, profiles, [], 0)).toThrow(/already entered/);

  simulateRegistrationRounds(saved, profiles, []);
  const closed = tournamentView(saved, 3);
  expect(closed.entryStatus).toBe('missed');
  expect(closed.registration).toMatchObject({ phase: 'closed', entries: 28, prizePool: 5068 });
  expect(() => enterTournamentLate(saved, profiles, [], 0)).toThrow(/closed/);
  expect(tournamentView(saved, 3)).toEqual(closed);
});

it('holds a late entrant for one deal when the only open chair is between the button and small blind', () => {
  const tables = [{ number: 1, seats: [1, null, 2, 3, 4, 5, 6], lastSmallBlind: 0, lastBigBlind: 2, handsPlayed: 1 }];
  const players = new Set([1, 2, 3, 4, 5, 6, 7]);
  const { tables: full } = prepareTournamentTables(tables, players, () => 0);
  const deal = tableDeal(full[0], () => 0);
  expect(full[0].seats[1]).toBe(7);
  expect(deal.lineup).toEqual([1, 2, 3, 4, 5, 6]);
  expect(deal.lineup[deal.buttonSeat - 1]).toBe(1);
  const { tables: next } = prepareTournamentTables([{ ...full[0], lastSmallBlind: deal.smallBlind, lastBigBlind: deal.bigBlind }], players, () => 0);
  expect(tableDeal(next[0], () => 0).lineup).toContain(7);
});

it('pays more places as late entries grow the field and locks the count when registration closes', () => {
  // The hero watches: 20 opponents open the field, then 14 late opponents arrive over two levels.
  const event = newTournament('places-grow', 9, { ...liveConfig, registration: { ...liveConfig.registration, entry: 'late', lateEntries: 14 } }, profiles);
  const opening = tournamentView(event, 1).registration!;
  expect(opening).toMatchObject({ entries: 20, placesPaid: 3, prizePool: 20 * 181 });
  const seen: [number, number][] = [[opening.entries, opening.placesPaid]];
  while (tournamentView(event, 1).registration!.phase === 'late') {
    simulateRegistrationRounds(event, profiles, []);
    const { entries, placesPaid } = tournamentView(event, 1).registration!;
    seen.push([entries, placesPaid]);
  }
  const final = tournamentView(event, 1).registration!;
  expect(final).toMatchObject({ phase: 'closed', entries: 34, placesPaid: 6, prizePool: 34 * 181 });
  expect(final.payouts.reduce((sum, prize) => sum + prize, 0)).toBe(final.prizePool);
  // Places paid only ever grow, and always equal 15% of the entries so far, rounded up.
  for (let i = 1; i < seen.length; i++) expect(seen[i][1]).toBeGreaterThanOrEqual(seen[i - 1][1]);
  for (const [entries, places] of seen) expect(places).toBe(Math.ceil(entries * 0.15));
  // Locked: after the cutoff, further simulation is refused and the schedule stays the same.
  expect(() => simulateRegistrationRounds(event, profiles, [])).toThrow(/closed/);
  expect(tournamentView(event, 1).registration!.payouts).toEqual(final.payouts);
});

it('keeps the weighted payouts of events saved before the standard structure', () => {
  const { structure: _, ...legacy } = liveConfig.registration;
  const weights = [1700, 1050, 700, 450, 300, ...Array<number>(16).fill(0)];
  const event = newTournament('legacy-weights', 3, { ...liveConfig, payouts: weights, registration: { ...legacy, lateEntries: 40 } }, profiles);
  const view = tournamentView(event, 1).registration!;
  // The old behaviour: the five weighted places scale with the pool, whatever the field size.
  expect(view.placesPaid).toBe(5);
  expect(view.payouts.reduce((sum, prize) => sum + prize, 0)).toBe(view.prizePool);
  expect(view.payouts[0] / view.prizePool).toBeCloseTo(1700 / 4200, 3);
});

it('finalizes early bustout places after the last arrivals and pays the entire locked pool at the end', () => {
  const config = {
    ...liveConfig, stacks: Array<number>(21).fill(500), levels: [100, 200, 400, 800, 1600, 3200].map((bb) =>
      ({ bb, sb: bb / 2, ante: bb, anteType: 'bb' as const, hands: 2 })),
    registration: { ...liveConfig.registration, lateEntries: 4, lateStack: 500 },
  };
  for (const seed of [2, 17]) {
    const event = newTournament(`live-finish-${seed}`, seed, config, profiles);
    const provisionalPlaces: number[] = [];
    for (let round = 0; round < 20 && !tournamentView(event, 1).finish; round++) {
      const view = tournamentView(event, 1);
      if (view.entryStatus === 'eliminated' || view.remaining === 1) {
        if (view.entryStatus === 'eliminated') provisionalPlaces.push(event.players[0].finish!.place);
        simulateRegistrationRounds(event, profiles, []);
        continue;
      }
      let completed = dealTournamentHand(event, profiles, [], 0);
      for (let decision = 0; !completed && decision < 20; decision++) {
        const { next } = replayHand(event.current!.sim.hand);
        completed = actInTournament(event, next!.canAggress ? { seat: next!.seat, type: 'raise', to: next!.maxTo! }
          : { seat: next!.seat, type: next!.canCheck ? 'check' : 'call' }, profiles, []);
      }
      expect(completed).not.toBeNull();
    }
    const result = tournamentView(event, 1);
    expect(result.registration).toMatchObject({ entries: 25, phase: 'closed', prizePool: 4525 });
    expect(event.players.reduce((total, player) => total + player.stack, 0)).toBe(12500);
    if (seed === 2) {
      expect(provisionalPlaces).toEqual([21, 22]);
      expect(result.finish).toEqual({ place: 25, tied: 1, prize: 0 });
    } else {
      // 25 entries pay 4 places (15%, rounded up): $19.16 / $11.50 / $8.21 / $6.38.
      expect(result.registration!.payouts).toEqual([1916, 1150, 821, 638]);
      expect(result.finish).toEqual({ place: 1, tied: 1, prize: 1916 });
      expect(event.players.reduce((total, player) => total + player.finish!.prize, 0)).toBe(4525);
    }
  }
});

it('ranks eliminations at one table by starting stack and ties eliminations at different tables', () => {
  // One table: the larger starting stack finishes higher, and equal stacks tie.
  expect(eliminationTiers([{ seat: 4, stack: 100, table: 1 }, { seat: 2, stack: 300, table: 1 }, { seat: 9, stack: 100, table: 1 }]))
    .toEqual([[2], [4, 9]]);
  // Different tables: tied whatever the stacks.
  expect(eliminationTiers([{ seat: 5, stack: 900, table: 1 }, { seat: 3, stack: 50, table: 2 }])).toEqual([[3, 5]]);
  // Both: players share a tier with the same stack rank at the other table.
  expect(eliminationTiers([{ seat: 7, stack: 300, table: 1 }, { seat: 6, stack: 100, table: 1 }, { seat: 2, stack: 50, table: 3 }]))
    .toEqual([[2, 7], [6]]);
});

it('ties players eliminated at different tables in the same round and splits their prizes', () => {
  // Every place pays a different amount, so a tie changes the money.
  const payouts = Array.from({ length: 21 }, (_, i) => (21 - i) * 100);
  const levels = [100, 200, 400, 800].map((bb) => ({ bb, sb: bb / 2, ante: bb, anteType: 'bb' as const, hands: 1 }));
  let found = 0;
  for (let seed = 1; seed <= 30 && !found; seed++) {
    const event = newTournament(`tie-${seed}`, seed, { ...MTT_DEFAULTS, payouts, levels, stacks: Array<number>(21).fill(500) }, profiles);
    for (let round = 0; round < 30 && !event.players[0].finish && !found; round++) {
      let completed = dealTournamentHand(event, profiles, [], 0);
      const tableOf = new Map(event.field!.tables.flatMap(({ number, seats }) => seats.flatMap((seat) => seat === null ? [] : [[seat, number] as const])));
      const remaining = event.players.filter((player) => player.stack > 0).length;
      for (let decision = 0; !completed && decision < 20; decision++) {
        const { next } = replayHand(event.current!.sim.hand);
        completed = actInTournament(event, { seat: next!.seat, type: next!.canCheck ? 'check' : 'call' }, profiles, []);
      }
      const out = completed ? event.history.at(-1)!.eliminated : [];
      const tables = out.map((seat) => tableOf.get(seat));
      // Look for one elimination at each of two or more tables.
      if (out.length < 2 || new Set(tables).size !== out.length) continue;
      found = out.length;
      const finishes = out.map((seat) => event.players[seat - 1].finish!);
      const place = remaining - out.length + 1;
      const pool = payouts.slice(place - 1, place - 1 + out.length).reduce((sum, prize) => sum + prize, 0);
      expect(finishes.every((finish) => finish.place === place && finish.tied === out.length)).toBe(true);
      expect(finishes.reduce((sum, finish) => sum + finish.prize, 0)).toBe(pool);
      expect(Math.max(...finishes.map((f) => f.prize)) - Math.min(...finishes.map((f) => f.prize))).toBeLessThanOrEqual(1);
    }
  }
  expect(found).toBeGreaterThan(1);
});

it('maps each seat of a dealt hand to the physical table seat shown for the hero and the leaderboard', () => {
  const _ = null;
  // Physical seats 2, 3 and 6 are empty, so the hand numbers its five players 1–5.
  expect(physicalSeatNumbers([4, _, _, 9, 1, _, 12], [4, 9, 1, 12])).toEqual({ 1: 1, 2: 4, 3: 5, 4: 7 });
  // A player who has since left the table makes the mapping unusable rather than wrong.
  expect(physicalSeatNumbers([4, _, _, 9, _, _, 12], [4, 9, 1, 12])).toBeNull();

  // In play: after bustouts leave gaps, the hero's hand seat maps to the seat in "Your seat".
  const event = newTournament('seat-map', 31, { ...MTT_DEFAULTS, stacks: Array<number>(21).fill(500),
    levels: [100, 200, 400].map((bb) => ({ bb, sb: bb / 2, ante: bb, anteType: 'bb' as const, hands: 2 })) }, profiles);
  let checked = 0;
  for (let round = 0; round < 12 && !event.players[0].finish; round++) {
    const settled = dealTournamentHand(event, profiles, [], 0);
    const view = tournamentView(event, 1);
    const table = view.field!.tables.find(({ number }) => number === view.table!.number)!;
    const seats = physicalSeatNumbers(table.seats, view.table!.lineup)!;
    const hand = view.table!.hand;
    expect(seats[hand.heroSeat]).toBe(table.seats.indexOf(1) + 1);
    if (table.seats.includes(null)) checked++;
    finishHand(event, settled);
  }
  expect(checked).toBeGreaterThan(0); // at least one hand was dealt with an empty seat at the hero's table
});

it('advances the big blind through the vacant physical seat when a table becomes heads-up', () => {
  const table = { number: 1, seats: [null, 2, null, null, 5, null, null], lastBigBlind: 2, handsPlayed: 9 };
  const { lineup, buttonSeat, bigBlind } = tableDeal(table, seededRandom(3));
  expect(bigBlind).toBe(4);
  expect(lineup[bbSeat(buttonSeat, lineup.length) - 1]).toBe(5);
  expect(tableDeal({ ...table, lastBigBlind: bigBlind }, seededRandom(3)).bigBlind).toBe(1);
});

it('plays from three tables to a paid winner with whole chips and cents conserved', () => {
  const event = newTournament('paid-mtt', 27, {
    ...MTT_DEFAULTS, stacks: Array<number>(21).fill(500), levels: [100, 200, 400, 800, 1600, 3200, 6400].map((bb) =>
      ({ bb, sb: bb / 2, ante: bb, anteType: 'bb', hands: 1 })),
  }, profiles);
  const tableCounts = new Set<number>();
  for (let round = 0; round < 25 && !event.players[0].finish; round++) {
    let completed = dealTournamentHand(event, profiles, [], 0);
    tableCounts.add(event.field!.tables.length);
    for (let decision = 0; !completed && decision < 20; decision++) {
      const { next } = replayHand(event.current!.sim.hand);
      completed = actInTournament(event, next!.canAggress ? { seat: next!.seat, type: 'raise', to: next!.maxTo! }
        : { seat: next!.seat, type: next!.canCheck ? 'check' : 'call' }, profiles, []);
    }
    expect(completed).not.toBeNull();
    expect(event.players.reduce((total, player) => total + player.stack, 0)).toBe(10500);
  }
  expect([...tableCounts]).toEqual([3, 2, 1]);
  // The fixed 21-player preset uses the standard structure for its field: $17.79 / $10.67 / $7.62 / $5.92.
  expect(MTT_DEFAULTS.payouts.slice(0, 5)).toEqual([1779, 1067, 762, 592, 0]);
  expect(event.players[0]).toMatchObject({ stack: 10500, finish: { place: 1, prize: 1779 } });
  expect(event.players.reduce((total, player) => total + player.finish!.prize, 0)).toBe(4200);
  expect(event.history.at(-1)?.backgroundTables).toEqual([]);
  expect(event.history.flatMap(({ eliminated }) => eliminated)).toHaveLength(20);
  expect(() => dealTournamentHand(event, profiles, [], 0)).toThrow(/while you have chips/);
});

describe('structure presets, field sizes and late-entry ranges', () => {
  it('gives each preset its starting depth and level length on the same blind ladder', () => {
    const depth = (preset: StructurePreset) => STRUCTURE_PRESETS[preset].stack / presetLevels(preset)[0].bb;
    expect((['deepstack', 'regular', 'turbo', 'hyper'] as const).map(depth)).toEqual([200, 100, 50, 25]);
    expect((['deepstack', 'regular', 'turbo', 'hyper'] as const).map((p) => STRUCTURE_PRESETS[p].handsPerLevel)).toEqual([15, 10, 6, 3]);
    for (const preset of Object.keys(STRUCTURE_PRESETS) as StructurePreset[]) {
      const levels = presetLevels(preset);
      for (let i = 1; i < levels.length; i++) expect(levels[i].bb).toBeGreaterThan(levels[i - 1].bb);
      expect(levels.every(({ sb, bb, ante, anteType }) => sb * 2 === bb && ante === bb && anteType === 'bb')).toBe(true);
    }
  });

  const config = (players: number, preset: StructurePreset = 'turbo') => ({
    ...MTT_DEFAULTS, name: `${players} players`, stacks: Array<number>(players).fill(STRUCTURE_PRESETS[preset].stack),
    payouts: Array.from({ length: players }, (_, i) => standardPayouts(players, players * 200)[i] ?? 0), levels: presetLevels(preset),
  });

  it('accepts any field from 2 to 1,000 players and seats more than 7 at several tables', () => {
    expect(tournamentConfigProblem(config(2))).toBeNull();
    expect(tournamentConfigProblem(config(MAX_FIELD))).toBeNull();
    expect(tournamentConfigProblem(config(MAX_FIELD + 1))).toMatch(/2 to 1000 players/);
    expect(tournamentConfigProblem({ ...config(100), registration: { entry: 'regular', lateEntries: 0, lateEntriesMax: MAX_LATE_ENTRIES,
      lateLevels: 4, lateStack: 5000, fee: 20, structure: 'standard' } })).toBeNull();
    expect(tournamentConfigProblem({ ...config(100), registration: { entry: 'regular', lateEntries: 0, lateEntriesMax: MAX_LATE_ENTRIES + 1,
      lateLevels: 4, lateStack: 5000, fee: 20, structure: 'standard' } })).toMatch(/late-entry range from 0 to 500/);
    const full = newTournament('full', 1, config(MAX_FIELD), profiles);
    expect(full.field!.tables).toHaveLength(Math.ceil(MAX_FIELD / 7));
    finishHand(full, dealTournamentHand(full, profiles, [], 0));
    expect(full.players.reduce((sum, player) => sum + player.stack, 0)).toBe(MAX_FIELD * 5000);
    expect(newTournament('small', 1, config(6), profiles).field).toBeUndefined(); // one table without registration
    const big = newTournament('big', 1, config(60), profiles);
    expect(big.field!.tables).toHaveLength(9);
    expect(big.field!.tables.flatMap(({ seats }) => seats.filter((seat) => seat !== null))).toHaveLength(60);
    finishHand(big, dealTournamentHand(big, profiles, [], 0));
    expect(big.field!.backgroundHands).toBe(8);
    expect(big.players.reduce((sum, player) => sum + player.stack, 0)).toBe(60 * 5000);
  });

  it('draws the late-entry count from the range once, reproducibly, and keeps it hidden from the view', () => {
    const ranged = (seed: number) => newTournament(`range-${seed}`, seed, { ...config(12), registration: {
      lateEntries: 3, lateEntriesMax: 9, lateLevels: 2, lateStack: 5000, fee: 20, entry: 'late' as const, structure: 'standard' as const,
    } }, profiles);
    const counts = Array.from({ length: 30 }, (_, seed) => ranged(seed).registration!.state.config.lateEntries);
    expect(counts.every((count) => count >= 3 && count <= 9)).toBe(true);
    expect(new Set(counts).size).toBeGreaterThan(3); // the count varies between events
    expect(ranged(7).registration!.state.config.lateEntries).toBe(ranged(7).registration!.state.config.lateEntries);
    const view = JSON.stringify(tournamentView(ranged(7), 1));
    expect(view).not.toContain('lateArrivals');
    expect(tournamentConfigProblem({ ...config(12), registration: { lateEntries: 9, lateEntriesMax: 3, lateLevels: 2, lateStack: 5000, fee: 0, entry: 'regular' } }))
      .toMatch(/range/);
  });

  it('lets late entries grow a one-table field into two tables with every chip accounted for', () => {
    const event = newTournament('grow', 4, { ...config(5), registration: {
      lateEntries: 6, lateEntriesMax: 6, lateLevels: 2, lateStack: 5000, fee: 20, entry: 'regular' as const, structure: 'standard' as const,
    } }, profiles);
    expect(event.field!.tables).toHaveLength(1);
    let tables = 1;
    for (let round = 0; round < 40 && !event.players[0].finish && tournamentView(event, 1).registration!.phase === 'late'; round++) {
      finishHand(event, dealTournamentHand(event, profiles, [], 0));
      tables = Math.max(tables, event.field!.tables.length);
      const admitted = event.players.length - 5;
      expect(event.players.reduce((sum, player) => sum + player.stack, 0)).toBe((5 + admitted) * 5000);
    }
    const final = tournamentView(event, 1).registration!;
    if (final.phase === 'closed') expect(final.entries).toBe(11);
    expect(tables).toBe(2);
  });
});

describe('opponent mix by buy-in', () => {
  it('draws more regulars as the buy-in grows and keeps whole shares', () => {
    expect(fieldMix(200)).toEqual({ rookie: 37, maniac: 7, unknown: 33, regular: 23 });
    expect(fieldMix(50)).toEqual({ rookie: 40, maniac: 8, unknown: 32, regular: 20 });
    expect(fieldMix(100000)).toEqual({ rookie: 13, maniac: 2, unknown: 30, regular: 55 });
    expect(fieldMix(5_000_000)).toEqual({ rookie: 4, maniac: 1, unknown: 25, regular: 70 });
    let previous = -1;
    for (const buyIn of [100, 200, 500, 1000, 5000, 10000, 50000, 100000, 1000000]) {
      const mix = fieldMix(buyIn);
      expect(mix.rookie + mix.maniac + mix.unknown + mix.regular).toBe(100);
      expect(mix.regular).toBeGreaterThanOrEqual(previous);
      previous = mix.regular;
    }
  });

  it('seats a field that follows the mix for its buy-in, including late entrants', () => {
    const count = (buyIn: number) => {
      const types = { regular: 0, unknown: 0, rookie: 0, maniac: 0 };
      for (let seed = 1; seed <= 10; seed++) {
        const event = newTournament(`mix-${buyIn}-${seed}`, seed, {
          ...MTT_DEFAULTS, buyIn, opponentMix: 'buy-in', stacks: Array<number>(60).fill(5000),
          payouts: Array.from({ length: 60 }, (_, i) => standardPayouts(60, 60 * buyIn)[i] ?? 0),
        }, profiles);
        for (const player of event.players.slice(1)) types[player.type]++;
      }
      return types;
    };
    const micro = count(200), high = count(100000);
    expect(micro.rookie).toBeGreaterThan(micro.regular * 1.2);
    expect(micro.maniac).toBeGreaterThan(high.maniac);
    expect(micro.maniac).toBeGreaterThan(0);
    expect(high.regular).toBeGreaterThan(high.rookie * 2.5);
    expect(tournamentConfigProblem({ ...MTT_DEFAULTS, opponentMix: 'sharks' })).toBe('Choose a supported opponent mix.');

    // The hero watches while 60 late opponents arrive at a $1,000 buy-in: they are drawn from the same mix.
    const late = newTournament('mix-late', 5, { ...liveConfig, buyIn: 100000, opponentMix: 'buy-in',
      registration: { ...liveConfig.registration, entry: 'late', lateEntries: 60 } }, profiles);
    while (tournamentView(late, 1).registration!.phase === 'late') simulateRegistrationRounds(late, profiles, []);
    const arrivals = late.players.slice(21);
    expect(arrivals).toHaveLength(60);
    expect(arrivals.filter((player) => player.type === 'regular').length).toBeGreaterThan(2 * arrivals.filter((player) => player.type === 'rookie').length);
  });

  it('keeps the even draw for events saved without a buy-in mix', () => {
    const types = newTournament('legacy-mix', 8, MTT_DEFAULTS, profiles).players.slice(1).map((player) => player.type);
    expect(new Set(types)).toEqual(new Set(['regular', 'unknown', 'rookie']));
  });
});

describe('playing out the field after the hero is out', () => {
  // The hero moves all in at every decision, so the event reaches a bustout quickly.
  function bustHero(event: Tournament) {
    for (let round = 0; round < 400 && event.players[0].stack > 0 && event.players.filter((player) => player.stack > 0).length > 1; round++) {
      let settled = dealTournamentHand(event, profiles, [], 0);
      for (let i = 0; !settled && i < 20; i++) {
        const { next } = replayHand(event.current!.sim.hand);
        if (!next) break;
        settled = actInTournament(event, next.canAggress ? { seat: next.seat, type: next.aggressive, to: next.maxTo! }
          : { seat: next.seat, type: next.canCheck ? 'check' : 'call' }, profiles, []);
      }
    }
    expect(event.players[0].stack).toBe(0);
  }
  // Every entrant has a place, tied places hold as many players as they say, and the places run from 1 without gaps.
  function expectSettled(event: Tournament, pool: number, entrants = event.players) {
    const finishes = entrants.map((player) => player.finish!);
    expect(finishes.every(Boolean)).toBe(true);
    expect(event.players.filter((player) => player.stack > 0)).toHaveLength(1);
    const counts = new Map<number, number>();
    for (const { place } of finishes) counts.set(place, (counts.get(place) ?? 0) + 1);
    let expected = 1;
    for (const place of [...counts.keys()].sort((a, b) => a - b)) {
      expect([place, finishes.find((finish) => finish.place === place)!.tied]).toEqual([expected, counts.get(place)]);
      expected += counts.get(place)!;
    }
    expect(expected - 1).toBe(entrants.length);
    expect(finishes.reduce((total, finish) => total + finish.prize, 0)).toBe(pool);
  }

  it('finishes a multi-table event through late registration, pays the locked pool and repeats from the same saved state', () => {
    const stack = STRUCTURE_PRESETS.hyper.stack;
    const event = newTournament('play-out-mtt', 4, { ...liveConfig, stacks: Array<number>(21).fill(stack), levels: presetLevels('hyper'),
      registration: { ...liveConfig.registration, lateStack: stack } }, profiles);
    bustHero(event);
    expect(() => playOutTournament(structuredClone(event), profiles, [])).not.toThrow();
    const saved = structuredClone(event);
    playOutTournament(event, profiles, []);
    const view = tournamentView(event, 1);
    expect(view.registration).toMatchObject({ phase: 'closed', entries: 29 });
    expect(event.players.reduce((total, player) => total + player.stack, 0)).toBe(29 * stack);
    expectSettled(event, view.registration!.prizePool);
    playOutTournament(saved, profiles, []);
    expect(saved).toEqual(event);
    expect(() => playOutTournament(event, profiles, [])).toThrow('The tournament is already over.');
  });

  it('keeps the blinds rising in a fixed field and settles every place without changing the hero’s', () => {
    const config = { ...MTT_DEFAULTS, stacks: Array<number>(10).fill(STRUCTURE_PRESETS.hyper.stack), levels: presetLevels('hyper'), payouts: [1000, 600, 400, 0, 0, 0, 0, 0, 0, 0] };
    const event = newTournament('play-out-fixed', 1, config, profiles);
    expect(event.field?.tables).toHaveLength(2);
    bustHero(event);
    const heroFinish = structuredClone(event.players[0].finish);
    playOutTournament(event, profiles, []);
    expect(event.players[0].finish).toEqual(heroFinish);
    expect(event.playedOut).toBeGreaterThan(0);
    expect(tournamentView(event, 1).level).toBeGreaterThan(event.current!.level + 1);
    expectSettled(event, 2000);
  });

  it('finishes a single-table event and lets a watcher who missed registration see the result', () => {
    const single = newTournament('play-out-single', 3, HYPER_DEFAULTS, profiles);
    expect(single.field).toBeUndefined();
    expect(() => playOutTournament(single, profiles, [])).toThrow('You can play out the field after you’re eliminated.');
    bustHero(single);
    playOutTournament(single, profiles, []);
    expectSettled(single, 1400);

    const missed = newTournament('play-out-missed', 6, { ...liveConfig, levels: presetLevels('hyper'),
      registration: { ...liveConfig.registration, entry: 'late' } }, profiles);
    expect(() => playOutTournament(missed, profiles, [])).toThrow('You can play out the field after you’re eliminated.');
    while (tournamentView(missed, 1).registration!.phase === 'late') simulateRegistrationRounds(missed, profiles, []);
    playOutTournament(missed, profiles, []);
    expectSettled(missed, tournamentView(missed, 1).registration!.prizePool, missed.players.slice(1));
  });
});
