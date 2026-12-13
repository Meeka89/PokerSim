import { describe, expect, it } from 'vitest';
import { BUILT_IN_PRESETS, newHand } from './hand.ts';
import {
  defaultProfiles, drawTraits, payoutPressure, profileActionFrequencies, traitsLabel, withTraits, type OpponentProfile, type OpponentView,
} from './opponents.ts';
import { reviewPracticeDecision } from './practiceReview.ts';
import { ALL_CLASSES, classCombos, comboCount } from './range.ts';
import { replayHand } from './replay.ts';
import { sevenMaxDeepTournamentCharts } from './sevenMaxDeepTournamentCharts.ts';
import { opponentView } from './sim.ts';
import { riverLock } from './strength.ts';
import type { Card, HandAction, HandRecord, OpponentTraits, TournamentPressure } from './types.ts';

const now = '2026-12-12T00:00:00Z';
const [regular, unknown, rookie] = defaultProfiles(now);
const fold = (choices: ReturnType<typeof profileActionFrequencies>) => choices.find(({ action }) => action.type === 'fold')?.frequency ?? 0;
const calls = (choices: ReturnType<typeof profileActionFrequencies>) => choices.find(({ action }) => action.type === 'call')?.frequency ?? 0;

describe('policy 3 is the default', () => {
  it('seeds every type with policy 3', () => {
    expect(defaultProfiles(now).map((profile) => profile.policyVersion)).toEqual([3, 3, 3, 3]);
  });
});

/** A seven-handed tournament hand (0.5/1 BB, 1 BB big-blind ante) with each seat's stack in BB hundredths. */
function tournamentSpot(stacks: Record<number, number>, actions: HandAction[], options: {
  board?: Card[]; pressure?: TournamentPressure; traits?: Record<number, OpponentTraits>;
} = {}): HandRecord {
  const hand = newHand({ ...BUILT_IN_PRESETS[1].settings, tableSize: 7, defaultStack: 10000 }, 'policy-3', now);
  for (const [seat, stack] of Object.entries(stacks)) hand.seats[Number(seat) - 1].stack = stack;
  hand.actions = actions;
  hand.board = options.board ?? [];
  hand.origin = { kind: 'simulated', start: { kind: 'fresh' }, seed: 1, firstHeroAction: null,
    opponents: hand.seats.map(({ seat }) => ({ seat, type: 'regular' as const, profileRevision: 1,
      ...(options.traits?.[seat] ? { traits: options.traits[seat] } : {}) })),
    ...(options.pressure ? { pressure: options.pressure } : {}) };
  return hand;
}

function viewFor(hand: HandRecord, hole: [Card, Card]): OpponentView {
  const replay = replayHand(hand);
  expect(replay.ok).toBe(true);
  hand.holeCards[replay.next!.seat] = hole;
  return opponentView(hand, replay, replay.next!.seat);
}

const folds = [3, 4, 5, 6].map((seat): HandAction => ({ seat, type: 'fold' }));

describe('facing a shove that covers the player', () => {
  it('calls 8 BB more with kings whatever the size of the shove, as the chart does', () => {
    for (const shove of [1000, 1500, 20000]) {
      // The big blind has 10 BB including its ante; the button shoves and the small blind folds.
      const hand = tournamentSpot({ 2: 1000, 7: Math.max(shove, 1000) }, [...folds, { seat: 7, type: 'raise', to: shove }, { seat: 1, type: 'fold' }]);
      const view = viewFor(hand, ['Kd', 'Ks']);
      expect(view.legal.toCall).toBe(800);
      for (const profile of [regular, unknown, rookie]) expect(profileActionFrequencies(profile, view)[0].action.type).toBe('call');
    }
  });

  it('defends the same range against a 15 BB and a 200 BB shove for the same 8 BB', () => {
    const range = (shove: number) => {
      const hand = tournamentSpot({ 2: 1000, 7: Math.max(shove, 1000) }, [...folds, { seat: 7, type: 'raise', to: shove }, { seat: 1, type: 'fold' }]);
      const view = viewFor(hand, ['Kd', 'Ks']);
      return ALL_CLASSES.reduce((sum, c) => sum + comboCount(c) * Number(profileActionFrequencies(unknown, { ...view, holeCards: classCombos(c)[0] })[0].action.type === 'call'), 0);
    };
    expect(range(20000)).toBe(range(1500));
  });
});

describe('locked river boards', () => {
  const riverBet = (board: Card[], hole: [Card, Card]) => {
    const hand = tournamentSpot({}, [...folds, { seat: 7, type: 'raise', to: 250 }, { seat: 1, type: 'fold' }, { seat: 2, type: 'call' },
      { seat: 2, type: 'check' }, { seat: 7, type: 'check' }, { seat: 2, type: 'check' }, { seat: 7, type: 'check' }, { seat: 2, type: 'bet', to: 650 }], { board });
    return profileActionFrequencies(regular, viewFor(hand, hole));
  };

  it('never folds a guaranteed split on a royal flush board', () => {
    const board: Card[] = ['Ah', 'Kh', 'Qh', 'Jh', 'Th'];
    expect(riverLock(['2c', '3c'], board)).toBe('split');
    expect(fold(riverBet(board, ['2c', '3c']))).toBe(0);
    expect(calls(riverBet(board, ['2c', '3c']))).toBe(100);
  });

  it('never folds locked quads where the ace kicker plays for everyone', () => {
    const board: Card[] = ['7c', '7d', '7h', '7s', 'Ad'];
    expect(riverLock(['2c', '3d'], board)).toBe('split');
    expect(fold(riverBet(board, ['2c', '3d']))).toBe(0);
  });

  it('still folds a weak hand on a four-flush board where a better hand is possible', () => {
    const board: Card[] = ['Ah', 'Kh', '9h', '4h', '2c'];
    expect(riverLock(['3c', '3d'], board)).toBeNull();
    expect(fold(riverBet(board, ['3c', '3d']))).toBeGreaterThan(0);
    // The nut flush cannot lose and raises most of the time.
    expect(riverLock(['Qh', 'Jd'], board)).toBe('nuts');
    expect(fold(riverBet(board, ['Qh', 'Jd']))).toBe(0);
  });
});

describe('overlapping bet sizes', () => {
  it('lets every strength group use several sizes, so no river size gives the hand away', () => {
    const opening = sevenMaxDeepTournamentCharts(now, [100]).find(({ spot }) => spot.tableSize === 7 && spot.scenario === 'open' &&
      spot.heroPosition === 'BTN' && spot.depth === 10000)!;
    const hand = tournamentSpot({}, [...folds, { seat: 7, type: 'raise', to: 250 }, { seat: 1, type: 'fold' }, { seat: 2, type: 'call' },
      { seat: 2, type: 'check' }, { seat: 7, type: 'check' }, { seat: 2, type: 'check' }, { seat: 7, type: 'check' }, { seat: 2, type: 'check' }],
    { board: ['As', '9c', '6d', '4s', '2h'] });
    if (hand.origin.kind !== 'simulated') throw new Error('simulated');
    hand.origin.opponents = [{ seat: 7, type: 'regular', profileRevision: 1 }];
    hand.origin.opponentChartActions = [{ actionIndex: 4, chartId: opening.id, chartRevision: 1, chartName: opening.name }];
    hand.heroSeat = 2;
    const sizes = new Set<number>();
    for (const hole of [['Ac', 'Kc'], ['7h', '8h'], ['Ks', 'Qd'], ['6s', '6h']] as [Card, Card][]) {
      const view = viewFor({ ...hand, holeCards: {} }, hole);
      profileActionFrequencies(regular, view).filter(({ action }) => action.type === 'bet').forEach(({ action }) => sizes.add(action.to!));
    }
    const references = { charts: [{ chart: opening, revision: 1, savedAt: now, note: '' }], profiles: { regular: { profile: regular, revision: 1, savedAt: now, note: '' } } };
    for (const size of sizes) {
      const spot = { ...hand, holeCards: { 2: ['Ad', '5d'] as [Card, Card] }, actions: [...hand.actions, { seat: 7, type: 'bet' as const, to: size }] };
      const equity = reviewPracticeDecision(spot, replayHand(spot), { seat: 2, type: 'call' }, references)!.facts!
        .find(({ label }) => label === 'Modeled showdown equity')!.value;
      // Each size mixes value hands and bluffs, unlike policy 2's 0% and 92% sizes.
      expect(Number.parseFloat(equity), `${size}`).toBeGreaterThan(5);
      expect(Number.parseFloat(equity), `${size}`).toBeLessThan(95);
    }
    expect(sizes.size).toBeGreaterThanOrEqual(3);
  });
});

describe('tournament payout pressure', () => {
  // 21 entries pay 4 places.
  const payouts = [1600, 960, 690, 530];
  it('peaks on the money bubble, fades away from it, and follows pay jumps in the money', () => {
    expect(payoutPressure(5, payouts)).toBe(1);
    expect(payoutPressure(21, payouts)).toBe(0);
    expect(payoutPressure(7, payouts)).toBeGreaterThan(0);
    expect(payoutPressure(7, payouts)).toBeLessThan(payoutPressure(6, payouts));
    expect(payoutPressure(3, payouts)).toBeGreaterThan(0);
    expect(payoutPressure(3, [1000])).toBe(0);
  });

  it('makes a 12 BB middle stack call a covering shove tighter on the bubble than far from the money', () => {
    // The 12 BB big blind faces a 40 BB button shove while a 2 BB stack sits at another table.
    const callingCombos = (playersLeft: number) => {
      const pressure = { playersLeft, payouts, averageStack: 1500, shortestStack: 200 };
      const hand = tournamentSpot({ 2: 1200, 7: 4000 }, [...folds, { seat: 7, type: 'raise', to: 4000 }, { seat: 1, type: 'fold' }], { pressure });
      const view = viewFor(hand, ['Kd', 'Ks']);
      expect(view.pressure).toMatchObject({ covered: true, shorterElsewhere: true });
      return ALL_CLASSES.reduce((sum, c) => sum + comboCount(c) * Number(profileActionFrequencies(unknown, { ...view, holeCards: classCombos(c)[0] })[0].action.type === 'call'), 0);
    };
    const far = callingCombos(21);
    const bubble = callingCombos(5);
    expect(bubble).toBeLessThan(far);
    expect(bubble).toBeGreaterThan(0);
  });
});

describe('short stacks and personal traits', () => {
  it('shoves instead of raising small with 10 BB or less', () => {
    const hand = tournamentSpot({ 7: 900 }, [...folds]);
    const view = viewFor(hand, ['Ad', 'Kd']);
    const [{ action }] = profileActionFrequencies(rookie, view);
    expect(action).toMatchObject({ type: 'raise', to: view.legal.maxTo });
  });

  it('keeps traits within range, labels clear leanings and lets a sticky player call more', () => {
    const sticky = { loose: 0, aggressive: -0.2, sticky: 1 };
    const adjusted = withTraits(rookie.assumptions, { loose: 1, aggressive: 1, sticky: 1 });
    for (const value of [adjusted.limpPct, adjusted.callOpenPct, ...Object.values(adjusted.continuePct), ...Object.values(adjusted.betPct)]) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(100);
    }
    expect(adjusted.continuePct.monster).toBe(rookie.assumptions.continuePct.monster);
    expect(traitsLabel('rookie', sticky)).toBe('calling station');
    expect(traitsLabel('regular', { loose: 0, aggressive: 0.6, sticky: 0 })).toBe('aggressive regular');
    expect(traitsLabel('rookie', { loose: -0.6, aggressive: 0, sticky: 0 })).toBe('tight recreational');
    expect(traitsLabel('maniac', { loose: 0.2, aggressive: 0.5, sticky: 0 })).toBe('wild gambler');
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 50; i++) {
      for (const value of Object.values(drawTraits(random))) {
        expect(Math.abs(value)).toBeLessThanOrEqual(1);
        expect(Object.is(value, -0)).toBe(false);
      }
    }
    // A middle pair facing a pot-size river bet.
    const river = (traits?: OpponentTraits) => {
      const hand = tournamentSpot({}, [...folds, { seat: 7, type: 'raise', to: 250 }, { seat: 1, type: 'fold' }, { seat: 2, type: 'call' },
        { seat: 2, type: 'check' }, { seat: 7, type: 'check' }, { seat: 2, type: 'check' }, { seat: 7, type: 'check' }, { seat: 2, type: 'bet', to: 650 }],
      { board: ['Ks', '9c', '6d', '4s', '2h'], ...(traits ? { traits: { 7: traits } } : {}) });
      return calls(profileActionFrequencies(rookie as OpponentProfile, viewFor(hand, ['9h', '8h'])));
    };
    expect(river(sticky)).toBeGreaterThan(river());
  });
});
