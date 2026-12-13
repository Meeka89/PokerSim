import { describe, expect, it } from 'vitest';
import { preflopContext } from './decisions.ts';
import { defaultProfiles } from './opponents.ts';
import { lowStakesCharts } from './lowStakesCharts.ts';
import { bbSeat } from './positions.ts';
import { practiceResult } from './practiceResults.ts';
import { replayHand } from './replay.ts';
import { sevenMaxTournamentCharts } from './sevenMaxTournamentCharts.ts';
import { advance, createSimulation, freshDealConfig, stepSeed } from './sim.ts';
import { BUILT_IN_PRESETS } from './hand.ts';
import { reviewPracticeDecision, reviewsForReplay } from './practiceReview.ts';
import { actInTournament, dealTournamentHand, HYPER_DEFAULTS, newTournament, tournamentView, type Tournament, type TournamentProfiles } from './tournament.ts';
import { tournamentCallIcm, type TournamentIcmContext } from './tournamentIcm.ts';
import type { Card, HandAction } from './types.ts';

const profiles = Object.fromEntries(defaultProfiles('2026-12-01T00:00:00.000Z').map((profile) =>
  [profile.id, { profile, revision: 1, savedAt: profile.updatedAt, note: '' }])) as TournamentProfiles;
const noAnte = { sb: 50, bb: 100, ante: 0, anteType: 'none' as const, hands: 1 };
const total = (event: Tournament) => event.players.reduce((sum, p) => sum + p.stack, 0);

function stageHand(event: Tournament, buttonSeat: number, prior: HandAction[], hole: [Card, Card][]) {
  const seats = event.players.map((player) => ({ ...player, name: `Player ${player.seat}` }));
  const { sb, bb, ante, anteType } = event.config.levels[0];
  event.current = {
    level: 0, lineup: seats.map(({ seat }) => seat), chartRefs: [],
    sim: createSimulation({
      id: `${event.id}-1`, label: 'Known tournament hand', seed: 5, buttonSeat, heroSeat: 1, seats,
      settings: { game: { type: 'tournament', buyIn: 200, format: 'hyper', name: 'Test', level: 1,
        playersRemaining: seats.length, chipAmounts: true },
      tableSize: seats.length, defaultStack: null, blinds: { sb, bb, ante, anteType } },
      start: { kind: 'tournament', tournamentId: event.id, handNumber: 1 },
      knownHole: Object.fromEntries(hole.map((cards, i) => [i + 1, cards])),
      knownBoard: ['2c', '4d', '7s', '9h', 'Jc'], types: Object.fromEntries(seats.map(({ seat, type }) => [seat, type])),
      prior, profiles,
    }),
  };
}

describe('single-table hyper tournament', () => {
  const bubblePayouts = [15000, 10000, 6500, 4500, 3000, 2000, 0];
  function bubbleDecision(payouts = bubblePayouts, opponent: [Card, Card] = ['Kd', 'Kc']) {
    const event = newTournament('bubble', 5, {
      ...HYPER_DEFAULTS, stacks: [1200, 2400, 900, 400, 1400, 2000, 200], payouts, opponents: 'regular',
      levels: [{ ...noAnte, sb: 51, ante: 100, anteType: 'bb' }],
    }, profiles);
    stageHand(event, 6, [
      ...[2, 3, 4, 5].map((seat) => ({ seat, type: 'fold' as const })), { seat: 6, type: 'raise', to: 2000 }, { seat: 7, type: 'fold' },
    ], [['As', 'Jd'], ['5s', '5h'], ['6s', '6h'], ['8s', '8h'], ['Ts', 'Th'], opponent, ['Qd', 'Qs']]);
    return event;
  }

  it('saves the bubble call comparison for either action, using the decision-time prizes and no hidden cards', () => {
    const withPayouts = (payouts: number[], type: 'call' | 'fold', opponent?: [Card, Card], future?: Card[]) => {
      const event = JSON.parse(JSON.stringify(bubbleDecision(payouts, opponent))) as Tournament;
      if (future) event.current!.sim.fullBoard = future;
      const hand = actInTournament(event, { seat: 1, type }, profiles, [])!;
      const [review] = reviewsForReplay(JSON.parse(JSON.stringify(hand)), { charts: [] });
      return { net: event.history[0].net, facts: review.facts };
    };
    const loss = withPayouts(bubblePayouts, 'call');
    const win = withPayouts(bubblePayouts, 'call', ['Kh', 'Qh']);
    const betterRunout = withPayouts(bubblePayouts, 'call', ['Kd', 'Kc'], ['Ah', 'Jc', '7s', '9h', '4d']);
    expect(loss.net).toBe(-1200);
    expect(win.net).toBeGreaterThan(0);
    expect(betterRunout.net).toBeGreaterThan(0);
    expect(loss.facts).toEqual(win.facts);
    expect(loss.facts).toEqual(betterRunout.facts);
    expect(loss.facts).toEqual(withPayouts(bubblePayouts, 'fold').facts);
    const winnerTakesAll = [bubblePayouts.reduce((sum, prize) => sum + prize, 0), 0, 0, 0, 0, 0, 0];
    const topPrize = withPayouts(winnerTakesAll, 'call');
    const fact = (review: typeof loss, label: string) => review.facts!.find((entry) => entry.label === label)?.value;
    expect(fact(loss, 'Modeled call EV vs fold')).toBe('+≈4.3 BB before rake');
    expect(fact(topPrize, 'Modeled call EV vs fold')).toBe(fact(loss, 'Modeled call EV vs fold'));
    expect(fact(loss, 'ICM call EV vs fold')).toBe('-$3.76');
    expect(fact(topPrize, 'ICM call EV vs fold')).toMatch(/^\+\$/);
    expect(fact(loss, 'Remaining payouts')).toContain('$0.00');
    expect(fact(loss, 'Stacks at start of hand')).toContain('Player 7 200 chips');
  });

  it('uses the same payout snapshot for a turn all-in and evaluates only the cards shown on the turn', () => {
    const event = bubbleDecision();
    const { sim } = event.current!;
    // An 8 BB open leaves 4 BB behind, so the Regular's 10.5 BB turn bet with KK puts the hero all-in.
    sim.hand.actions[4].to = 800;
    sim.hand.actions.push({ seat: 1, type: 'call' },
      { seat: 1, type: 'check' }, { seat: 6, type: 'check' },
      { seat: 1, type: 'check' }, { seat: 6, type: 'bet', to: 1050 });
    sim.fullBoard = ['As', '4d', '7s', '9h', 'Jc'];
    sim.hand.holeCards[1] = ['Ac', 'Jd'];
    expect(advance(sim, profiles).kind).toBe('hero');
    expect(sim.hand.board).toEqual(['As', '4d', '7s', '9h']);
    const hand = actInTournament(event, { seat: 1, type: 'call' }, profiles, [])!;
    expect(hand.decisionReviews?.[0]).toMatchObject({ street: 'turn', kind: 'postflop', facts: expect.arrayContaining([
      { label: 'Modeled call EV vs fold', value: expect.stringContaining('BB before rake') },
      { label: 'ICM call EV vs fold', value: expect.stringContaining('$') },
      { label: 'ICM assumptions', value: expect.stringContaining('All remaining runouts') },
    ]) });
  });

  it('keeps ordinary river calls out of the all-in payout review', () => {
    const event = bubbleDecision();
    const { sim } = event.current!;
    sim.hand.actions[4].to = 250;
    sim.hand.actions.push({ seat: 1, type: 'call' },
      { seat: 1, type: 'check' }, { seat: 6, type: 'check' },
      { seat: 1, type: 'check' }, { seat: 6, type: 'check' },
      { seat: 1, type: 'check' }, { seat: 6, type: 'bet', to: 390 });
    expect(advance(sim, profiles).kind).toBe('hero');
    const hand = actInTournament(event, { seat: 1, type: 'call' }, profiles, [])!;
    const facts = hand.decisionReviews![0].facts!;
    expect(facts.some(({ label }) => label === 'Modeled call EV vs fold')).toBe(true);
    expect(facts.some(({ label }) => label.startsWith('ICM'))).toBe(false);
  });

  it('settles the capped call and odd split with the entire field, including two off-table stacks', () => {
    const event = bubbleDecision();
    const { hand } = event.current!.sim;
    const call = replayHand({ ...hand, actions: [...hand.actions, { seat: hand.heroSeat, type: 'call' }] });
    const context: TournamentIcmContext = { players: [...event.players, { seat: 8, stack: 30 }, { seat: 9, stack: 90 }],
      lineup: event.current!.lineup, payouts: [...event.config.payouts, 0, 0] };
    const showdown = { state: call.final!, pot: call.frames.at(-1)!.potTotal, opponent: 6 };
    const result = tournamentCallIcm(hand, ['As', 'Jd'], [], showdown, [0, 1, 0], context)!;
    expect(result.scenarios.map((stacks) => [stacks[0], stacks[5]])).toEqual([[1000, 2251], [2351, 900], [1176, 2075], [0, 3251]]);
    expect(result.scenarios.every((stacks) => stacks.slice(-2).join() === '30,90')).toBe(true);
    expect(result.callEquity).toBe(result.callOutcomes[1]);
    expect(tournamentCallIcm(hand, ['As', 'Jd'], [], showdown, [0, 1, 0], { ...context, payouts: null })).toBeNull();
    const pending = reviewPracticeDecision(hand, replayHand(hand), { seat: 1, type: 'call' }, {
      charts: [], profiles, tournamentIcm: { ...context, payouts: null },
    });
    expect(pending?.facts).toEqual([{ label: 'ICM review unavailable', value: expect.stringContaining('late registration') }]);
  });

  it('plays the four-handed first action and button response against the six-max cutoff charts', () => {
    const now = '2026-12-01T00:00:00.000Z';
    const charts = lowStakesCharts(now).map((chart) => ({ chart, revision: 1, savedAt: now, note: '' }));
    const config = freshDealConfig({ id: 'four-handed', seed: 5, profiles, defaultType: 'regular',
      settings: { ...BUILT_IN_PRESETS[1].settings, tableSize: 4 }, heroPosition: 'BTN', stack: 2400 });
    config.knownHole = { 3: ['As', 'Ad'], 4: ['Ah', '9h'] };
    const sim = createSimulation({ ...config, preflopCharts: charts });
    const result = advance(sim, profiles);
    expect(result.kind).toBe('hero');
    expect(sim.hand.actions).toEqual([{ seat: 3, type: 'raise', to: 200 }]);
    expect(sim.hand.origin).toMatchObject({ opponentChartActions: [{
      chartId: 'starter-mtt-co-open', referenceTableSize: 6, depthDifference: -100, actionIndex: 0,
    }] });
    expect(reviewPracticeDecision(sim.hand, result.replay, { seat: 4, type: 'call' }, { charts }))
      .toMatchObject({ chart: { id: 'starter-mtt-btn-vs-co', revision: 1 }, frequency: 50,
        explanation: expect.stringContaining('4-player tournament uses the 6-max reference for BTN vs CO') });
  });

  it('pins six-max references when seven starters are down to four active stacks', () => {
    const event = newTournament('short-handed', 42, HYPER_DEFAULTS, profiles);
    for (const player of event.players.slice(4)) {
      event.players[0].stack += player.stack;
      player.stack = 0;
    }
    const now = '2026-12-01T00:00:00.000Z';
    const charts = lowStakesCharts(now).map((chart) => ({ chart, revision: 1, savedAt: now, note: '' }));
    dealTournamentHand(event, profiles, charts, 123);
    expect(event.current?.sim.hand.settings.tableSize).toBe(4);
    expect(event.current?.chartRefs).toContainEqual({ id: 'starter-mtt-co-open', revision: 1 });
  });

  it('deals reproducible unequal stacks that conserve the configured chip pool', () => {
    const config = { ...HYPER_DEFAULTS, randomizeStacks: true as const };
    const first = newTournament('random-first', 42, config, profiles);
    const repeated = newTournament('random-retry', 42, config, profiles);
    const next = newTournament('random-next', 99, config, profiles);
    expect(first.startingStacks).toEqual(repeated.startingStacks);
    expect(first.startingStacks).not.toEqual(next.startingStacks);
    expect(new Set(first.startingStacks).size).toBeGreaterThan(1);
    expect(total(first)).toBe(17500);
    expect(first.players.map(({ stack }) => stack)).toEqual(first.startingStacks);
    expect(first.config.stacks).toEqual(HYPER_DEFAULTS.stacks);
    expect(tournamentView(first, 1)).toMatchObject({
      randomized: true, fieldSize: 7,
      config: { stacks: first.startingStacks, payouts: config.payouts, levels: config.levels },
    });
    expect(newTournament('manual', 42, HYPER_DEFAULTS, profiles).players.map(({ stack }) => stack)).toEqual(HYPER_DEFAULTS.stacks);
  });

  it('deals unequal stacks even with a tiny chip pool when possible', () => {
    const config = { ...HYPER_DEFAULTS, randomizeStacks: true as const, stacks: [1, 2], payouts: [100, 0] };
    const event = newTournament('small-pool', 12, config, profiles);
    expect(event.players.map(({ stack }) => stack).sort()).toEqual([1, 2]);
    expect(() => newTournament('too-small', 12, { ...config, stacks: [1, 1] }, profiles)).toThrow(/unequal stacks/);
  });

  it('carries unequal whole-chip stacks through a level increase and hides the next deal', () => {
    const config = {
      ...HYPER_DEFAULTS, stacks: [2501, 1801, 2233, 901, 2000, 1990, 2431],
      levels: [{ ...noAnte, sb: 51, bb: 103 }, { ...noAnte, sb: 87, bb: 175 }],
    };
    const event = newTournament('levels', 42, config, profiles);
    const start = total(event);
    let settled = dealTournamentHand(event, profiles, [], stepSeed(42, 1));
    const live = tournamentView(event, 1).table;
    expect(live?.done).toBe(false);
    expect(Object.keys(live!.hand.holeCards)).toEqual([String(live!.hand.heroSeat)]);
    expect(live!.hand.board.length).toBe(0);
    expect(JSON.stringify(live)).not.toContain('fullBoard');
    const button = live!.lineup[live!.hand.buttonSeat - 1];
    for (let decisions = 0; !settled && decisions < 10; decisions++) {
      const legal = replayHand(event.current!.sim.hand).next!;
      settled = actInTournament(event, { seat: legal.seat, type: legal.canFold ? 'fold' : 'check' }, profiles, []);
    }
    expect(settled).not.toBeNull();
    expect(tournamentView(event, 2).nextLevel).toBe(2);
    const stacks = event.players.map(({ stack }) => stack);
    dealTournamentHand(event, profiles, [], stepSeed(42, 2));
    const next = event.current!;
    expect(next.level).toBe(1);
    expect(next.sim.hand.settings.blinds.bb).toBe(175);
    expect(next.sim.hand.seats.map(({ stack }) => stack)).toEqual(next.lineup.map((seat) => stacks[seat - 1]));
    expect(next.lineup[next.sim.hand.buttonSeat - 1]).toBe(button % 7 + 1);
    expect(total(event)).toBe(start);
    expect(practiceResult(settled!)).toBeNull();
  });

  it('orders simultaneous eliminations by starting stack and shares tied prizes', () => {
    const event = newTournament('finish', 1, {
      ...HYPER_DEFAULTS, stacks: [500, 200, 200, 300], payouts: [700, 400, 200, 101], levels: [noAnte],
    }, profiles);
    stageHand(event, 3, [{ seat: 2, type: 'raise', to: 200 }, { seat: 3, type: 'call' }, { seat: 4, type: 'raise', to: 300 }],
      [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd'], ['Ts', 'Td']]);
    const settled = actInTournament(event, { seat: 1, type: 'call' }, profiles, []);
    expect(replayHand(settled!).outcome?.pots).toHaveLength(2);
    expect(event.players.map((p) => p.finish)).toEqual([
      { place: 1, tied: 1, prize: 700 }, { place: 3, tied: 2, prize: 151 }, { place: 3, tied: 2, prize: 150 }, { place: 2, tied: 1, prize: 400 },
    ]);
    expect(event.players[0].stack).toBe(1200);
  });

  it('avoids a repeat big blind for the surviving big blind when heads-up starts', () => {
    const event = newTournament('heads-up', 1, {
      ...HYPER_DEFAULTS, stacks: [500, 100, 700], payouts: [700, 400, 0], levels: [noAnte],
    }, profiles);
    stageHand(event, 2, [{ seat: 2, type: 'call' }, { seat: 3, type: 'raise', to: 700 }],
      [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd']]);
    actInTournament(event, { seat: 1, type: 'call' }, profiles, []);
    expect(event.players[1].finish?.place).toBe(3);
    expect(event.players[2].stack).toBe(200);
    dealTournamentHand(event, profiles, [], 14);
    const { lineup, sim } = event.current!;
    expect(lineup).toEqual([1, 3]);
    expect(lineup[bbSeat(sim.hand.buttonSeat, 2) - 1]).toBe(3);
  });

  it('normalizes chart context while keeping the actual chip amounts for the rules engine', () => {
    const event = newTournament('chart', 5, {
      ...HYPER_DEFAULTS, stacks: Array<number>(7).fill(750),
      levels: [{ sb: 75, bb: 150, ante: 150, anteType: 'bb', hands: 1 }],
    }, profiles);
    stageHand(event, 5, [], [['As', 'Ad'], ['Ks', 'Kd'], ['Qs', 'Qd'], ['Ts', 'Td'], ['8s', '8d'], ['6s', '6d'], ['3s', '3d']]);
    const hand = event.current!.sim.hand;
    const replay = replayHand(hand);
    expect(replay.next?.seat).toBe(1);
    expect(replay.frames[0].potTotal).toBe(375);
    expect(preflopContext(hand, replay.positions, replay.final!, hand.heroSeat, []).spot).toMatchObject({
      gameType: 'tournament', tableSize: 7, heroPosition: 'UTG', depth: 500,
      blinds: { sb: 50, bb: 100, ante: 100, anteType: 'bb' },
    });
    const now = '2026-12-01T00:00:00.000Z';
    const charts = sevenMaxTournamentCharts(now).map((chart) => ({ chart, revision: 1, savedAt: now, note: '' }));
    actInTournament(event, { seat: 1, type: 'raise', to: 750 }, profiles, charts);
    expect(hand.actions[0].to).toBe(750);
    expect(hand.decisionReviews?.[0]).toMatchObject({ frequency: 100, reference: expect.stringContaining('chart revision 1') });
  });
});

describe('tournament fees and prize pools', () => {
  const base = { ...HYPER_DEFAULTS, buyIn: 20, payouts: [20, 0, 0, 0, 0, 0, 0] };
  it('rejects a paid event whose fee takes the whole buy-in, with or without late registration', async () => {
    const { tournamentConfigProblem, MTT_DEFAULTS } = await import('./tournament.ts');
    expect(tournamentConfigProblem({ ...base, fee: 20 })).toContain('prize pool would be $0');
    expect(tournamentConfigProblem({ ...base, fee: 2 })).toBeNull();
    const registration = { entry: 'regular' as const, lateEntries: 2, lateLevels: 2, lateStack: 5000, fee: 20, structure: 'standard' as const };
    const late = { ...MTT_DEFAULTS, buyIn: 20, registration };
    expect(tournamentConfigProblem(late)).toContain('prize pool would be $0');
    expect(tournamentConfigProblem({ ...late, fee: 2, registration: { ...late.registration, fee: 2 } })).toBeNull();
    expect(tournamentConfigProblem({ ...late, fee: 3, registration: { ...late.registration, fee: 2 } })).toContain('same for every entry');
    // A guarantee funds a free event or one whose whole buy-in is the fee.
    expect(tournamentConfigProblem({ ...base, buyIn: 0, fee: 0 })).toContain('guaranteed prize pool');
    expect(tournamentConfigProblem({ ...base, buyIn: 0, fee: 0, guarantee: 500 })).toBeNull();
    expect(tournamentConfigProblem({ ...base, fee: 20, guarantee: 500 })).toBeNull();
  });

  it('saves the selected structure as the hand format', () => {
    for (const format of ['regular', 'turbo', 'deepstack'] as const) {
      const event = newTournament(`format-${format}`, 3, { ...base, format }, profiles);
      dealTournamentHand(event, profiles, [], 9);
      expect(event.current!.sim.hand.settings.game).toMatchObject({ type: 'tournament', format });
    }
  });
});
