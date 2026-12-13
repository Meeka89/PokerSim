import { describe, expect, it } from 'vitest';
import { cardsToClass } from './range.ts';
import { BUILT_IN_PRESETS, newHand } from './hand.ts';
import { defaultProfiles, openingRange, preflopChoice, profileProblems, type DecisionMaker, type ProfileRevision } from './opponents.ts';
import { replayHand } from './replay.ts';
import { advance, chartSpotConfig, createSimulation, freshDealConfig, handDecisionConfig, heroAct, opponentView,
  RANDOM_STACK_BB, randomDealConfig, type Simulation } from './sim.ts';
import { inTopPercent, postflopStrength, PREFLOP_ORDER, preflopRank, topPercent } from './strength.ts';
import { ALL_CLASSES } from './range.ts';
import { starterCharts } from './starterCharts.ts';
import type { Card, HandAction, OpponentType } from './types.ts';

const now = '2026-11-28T00:00:00.000Z';
const profiles = Object.fromEntries(defaultProfiles(now).map((p) => [p.id, { profile: p, revision: 1, savedAt: now, note: '' }])) as Record<OpponentType, ProfileRevision>;
const regular = profiles.regular.profile.assumptions;
const rookie = profiles.rookie.profile.assumptions;
const cash = BUILT_IN_PRESETS[0].settings;
const ps = (s: string) => postflopStrength(s.split(' ').slice(0, 2) as [Card, Card], s.split(' ').slice(2) as Card[]);

describe('preflop strength', () => {
  it('ranks every class once, strongest first', () => {
    expect(new Set(PREFLOP_ORDER).size).toBe(169);
    expect(ALL_CLASSES.every((c) => PREFLOP_ORDER.includes(c))).toBe(true);
    expect([PREFLOP_ORDER[0], PREFLOP_ORDER.at(-1)]).toEqual(['AA', '32o']);
    expect(preflopRank('55')).toBeLessThan(preflopRank('K9o')); // small pairs are not undervalued
    expect(preflopRank('AKs')).toBeLessThan(preflopRank('AKo'));
  });
  it('turns percentages into ranges', () => {
    expect(topPercent(0)).toEqual([]);
    expect(topPercent(100)).toHaveLength(169);
    expect(topPercent(0.5)).toEqual(['AA']);
    expect(topPercent(1)).toEqual(['AA', 'KK']);
    expect(inTopPercent('72o', 50)).toBe(false);
    expect(topPercent(10).length).toBeLessThan(topPercent(20).length);
  });
});

describe('postflop strength (only what the hole cards add)', () => {
  it.each([
    ['7h 7d 7c Ks 2h', 'monster'], // set
    ['Kh 2d Kc 2s 9h', 'monster'], // two pair using both cards
    ['9h 8h 7c 6s 2d', 'draw'], // open-ended
    ['Ah Kh Qh 7h 2c', 'draw'], // nut flush draw
    ['As Kd Ah 7c 2d', 'strong'], // top pair, king kicker
    ['Ah 4d Ac 9s 2h', 'medium'], // top pair, weak kicker
    ['Qs Qd Jh 7c 2d', 'strong'], // overpair
    ['5s 5d Jh 7c 2d', 'medium'], // underpair
    ['9s 3d Jh 9c 2d', 'medium'], // middle pair
    ['Ah Kd 7c 7s 2d', 'weak'], // the pair is on the board
    ['9h 2d Jc Ts 4h', 'weak'], // gutshot only
    ['3h 4d Ah Kh Qh Jh 2c', 'monster'], // the hero's heart makes the flush
    ['As 3d Ah Kh Qh Jh 2c', 'medium'], // no heart: just top pair with a weak kicker
    ['8h 9d Th Jc Qs Ks 2d', 'monster'], // the 9 makes a king-high straight the board does not have
    ['2c 3d Ah Kh Qh Jh Th', 'weak'], // the board's royal flush plays
  ])('%s → %s', (cards, want) => {
    expect(ps(cards)).toBe(want);
  });
  it('river draws are just weak hands', () => {
    expect(ps('9h 8h 7c 6s 2d Kd Ac')).toBe('weak');
  });
});

describe('opponent types', () => {
  it('default profiles are valid and invalid values are reported', () => {
    for (const p of Object.values(profiles)) expect(profileProblems(p.profile)).toEqual([]);
    const bad = structuredClone(profiles.regular.profile);
    bad.assumptions.openPct.BTN = 140;
    bad.assumptions.threeBetPct = 80;
    bad.assumptions.callOpenPct = 40;
    expect(profileProblems(bad)).toEqual(['Open BTN must be a percent from 0 to 100', '3-bet plus call an open cannot exceed 100%']);
  });

  it('play their ranges preflop', () => {
    expect(preflopChoice(regular, 'unopened', 'UTG', 'AA')).toBe('raise');
    expect(preflopChoice(regular, 'unopened', 'UTG', '72o')).toBe('fold');
    expect(preflopChoice(regular, 'unopened', 'BTN', 'K9o')).toBe('raise');
    expect(preflopChoice(rookie, 'unopened', 'UTG', 'Q9o')).toBe('call'); // rookies limp
    expect(preflopChoice(regular, 'vs-open', 'BTN', 'AA')).toBe('raise');
    expect(preflopChoice(rookie, 'vs-open', 'BTN', 'K9o')).toBe('call'); // top 21%: inside a rookie's 34% continue range
    expect(preflopChoice(regular, 'vs-open', 'BTN', 'K9o')).toBe('fold'); // outside a regular's 18%
    expect(preflopChoice(regular, 'vs-3bet', 'CO', 'AA')).toBe('raise');
    expect(preflopChoice(regular, 'vs-3bet', 'CO', '65s')).toBe('fold');
    expect(openingRange(regular, 'UTG', ['AA', '72o'])).toEqual(['AA']);
    expect(openingRange(rookie, 'BTN', topPercent(100)).length).toBeLessThan(openingRange(regular, 'BTN', topPercent(100)).length);
  });
});

/** Plays the hero with a fixed rule until the hand ends. */
function playOut(sim: Simulation, hero: (legal: NonNullable<ReturnType<typeof replayHand>['next']>, seat: number) => HandAction) {
  let status = advance(sim, profiles);
  for (let i = 0; status.kind === 'hero' && i < 60; i++) {
    const next = status.replay.next!;
    const res = heroAct(sim, hero(next, sim.hand.heroSeat), profiles);
    if ('error' in res) throw new Error(res.error);
    status = res;
  }
  return status;
}
const checkCall = (l: { canCheck: boolean }, seat: number): HandAction => ({ seat, type: l.canCheck ? 'check' : 'call' });

describe('simulation', () => {
  const fresh = (seed: number, defaultType: OpponentType = 'unknown', heroPosition = 'BTN') =>
    createSimulation(freshDealConfig({ id: `s${seed}`, seed, profiles, defaultType, settings: cash, heroPosition, stack: 10000 }));

  it('is reproducible from its seed', () => {
    const a = fresh(7);
    const b = fresh(7);
    playOut(a, checkCall);
    playOut(b, checkCall);
    const strip = (s: Simulation) => ({ ...s.hand, createdAt: '', updatedAt: '', playedAt: '' });
    expect(strip(a)).toEqual(strip(b));
    expect(a.hand.actions.length).toBeGreaterThan(0);
    expect(fresh(8).hand.holeCards).not.toEqual(fresh(7).hand.holeCards);
  });

  it.each(['regular', 'unknown', 'rookie'] as OpponentType[])('finishes 300 hands against %s opponents with only legal actions', (type) => {
    for (let seed = 1; seed <= 300; seed++) {
      const sim = fresh(seed, type, ['UTG', 'CO', 'BTN', 'SB', 'BB'][seed % 5]);
      const end = playOut(sim, checkCall);
      expect(end.kind).toBe('done');
      const rep = end.replay;
      expect(rep.actions.every((r) => r.status === 'ok')).toBe(true);
      expect(rep.outcome?.unresolved ?? null).toBeNull();
      const total = Object.values(rep.outcome!.net!).reduce((x, y) => x + y, 0);
      expect(total).toBe(0); // chips are conserved
      const cards = [...Object.values(sim.hand.holeCards).flat(), ...sim.hand.board];
      expect(new Set(cards).size).toBe(cards.length);
    }
  });

  it('only reveals board cards for streets that were reached, and marks the hero\'s first decision', () => {
    const sim = fresh(3, 'rookie', 'UTG');
    const status = advance(sim, profiles);
    expect(status.kind).toBe('hero');
    expect(sim.hand.board).toEqual([]);
    expect(sim.hand.decisionPoint).toBe(0);
    expect(sim.fullBoard).toHaveLength(5);
  });

  it('deals the full runout when players are all-in before the river', () => {
    const sim = createSimulation(freshDealConfig({
      id: 'all-in', seed: 11, profiles, defaultType: 'rookie', settings: { ...cash, tableSize: 2 },
      heroPosition: 'BTN/SB', stack: 100,
    }));
    expect(advance(sim, profiles).kind).toBe('hero');
    const end = heroAct(sim, { seat: sim.hand.heroSeat, type: 'call' }, profiles);
    if ('error' in end) throw new Error(end.error);
    expect(end.kind).toBe('done');
    expect(end.replay.final?.phase).toBe('showdown');
    expect(sim.hand.board).toEqual(sim.fullBoard);
    expect(sim.hand.board).toHaveLength(5);
    expect(end.replay.outcome?.won).not.toBeNull();
  });

  it('rejects an illegal hero action without changing the hand', () => {
    const sim = fresh(5, 'regular', 'BTN');
    const status = advance(sim, profiles);
    const before = sim.hand.actions.length;
    const res = heroAct(sim, { seat: sim.hand.heroSeat, type: 'raise', to: 101 }, profiles);
    expect('error' in res && res.error).toMatch(/Minimum raise|There is already|Raise must/);
    expect(sim.hand.actions).toHaveLength(before);
    expect(status.kind).toBe('hero');
  });
});

describe('random cash and tournament deals', () => {
  it.each(['cash', 'tournament'] as const)('generates varied, replayable %s tables with legal actions and conserved chips', (gameType) => {
    const settings = BUILT_IN_PRESETS.find((preset) => preset.settings.game.type === gameType)!.settings;
    const tableSizes = new Set<number>();
    const positions = new Set<string>();
    const opponentTypes = new Set<string>();
    const [min, max] = RANDOM_STACK_BB[gameType];
    for (let seed = 1; seed <= 60; seed++) {
      const c = { id: 'random', seed, profiles, gameType, opponents: 'mixed' as const };
      const config = randomDealConfig(c);
      expect(randomDealConfig(c)).toEqual(config);
      expect(config.settings.blinds).toEqual(settings.blinds);
      expect(config.seats.every(({ stack }) => stack! >= min * settings.blinds.bb && stack! <= max * settings.blinds.bb)).toBe(true);
      expect(config.types[config.heroSeat]).toBeUndefined();
      tableSizes.add(config.settings.tableSize);
      Object.values(config.types).forEach((type) => opponentTypes.add(type));

      const sim = createSimulation(config);
      const end = playOut(sim, checkCall);
      expect(end.kind).toBe('done');
      expect(end.replay.actions.every(({ status }) => status === 'ok')).toBe(true);
      expect(Object.values(end.replay.outcome!.net!).reduce((total, units) => total + units, 0)).toBe(0);
      positions.add(end.replay.positions[config.heroSeat]);
      expect(sim.hand.origin).toMatchObject({ start: { kind: 'fresh', random: { opponents: 'mixed' } }, seed });
    }
    expect([...tableSizes].sort()).toEqual([2, 3, 4, 5, 6]);
    expect(positions).toEqual(new Set(['BTN/SB', 'BTN', 'SB', 'BB', 'CO', 'HJ', 'UTG']));
    expect([...opponentTypes].sort()).toEqual(['regular', 'rookie', 'unknown']);
  });

  it('lets fixed opponents use the same seeded table as mixed opponents', () => {
    const start = { id: 'random', seed: 4, profiles, gameType: 'cash' as const };
    const fixed = randomDealConfig({ ...start, opponents: 'rookie' });
    const mixed = randomDealConfig({ ...start, opponents: 'mixed' });
    expect(fixed.seats).toEqual(mixed.seats);
    expect(fixed.heroSeat).toEqual(mixed.heroSeat);
    expect(fixed.buttonSeat).toEqual(mixed.buttonSeat);
    expect(new Set(Object.values(fixed.types))).toEqual(new Set(['rookie']));
    expect(createSimulation(fixed).hand.holeCards).toEqual(createSimulation(mixed).hand.holeCards);
  });
});

describe('the decision interface', () => {
  it('shows an opponent only its own cards', () => {
    const sim = createSimulation(freshDealConfig({ id: 'v', seed: 21, profiles, defaultType: 'unknown', settings: cash, heroPosition: 'BB', stack: 10000 }));
    advance(sim, profiles);
    const rep = replayHand(sim.hand);
    // Build the view for a seat that still has cards (the SB is after the BB? use the button).
    const seat = 6;
    const view = opponentView(sim.hand, rep, seat);
    const json = JSON.stringify(view);
    for (const [s, cards] of Object.entries(sim.hand.holeCards)) {
      if (Number(s) === seat) continue;
      for (const c of cards) expect(json).not.toContain(`"${c}"`);
    }
    for (const c of sim.fullBoard.slice(sim.hand.board.length)) expect(view.board).not.toContain(c);
  });

  it('uses a plugged-in decision maker, and replaces an illegal decision with the cheapest legal action', () => {
    const allRaise: DecisionMaker = (v) => ({ seat: v.seat, type: 'raise', to: 1 }); // never legal
    const sim = createSimulation(freshDealConfig({ id: 'd', seed: 4, profiles, defaultType: 'regular', settings: cash, heroPosition: 'BB', stack: 10000 }));
    const status = advance(sim, profiles, { regular: allRaise });
    // Everyone before the BB could not legally "raise to 1", so each folded (fold is cheapest when a bet is faced).
    expect(sim.hand.actions.map((a) => a.type)).toEqual(['fold', 'fold', 'fold', 'fold', 'fold']);
    expect(status.kind).toBe('done');
    expect(sim.hand.origin).toMatchObject({ kind: 'simulated', firstHeroAction: null });
  });

  it('records the first hero decision after an opponent acts in a fresh deal', () => {
    const sim = createSimulation(freshDealConfig({
      id: 'first-hero', seed: 12, profiles, defaultType: 'regular', settings: { ...cash, tableSize: 2 },
      heroPosition: 'BB', stack: 10000,
    }));
    const status = advance(sim, profiles, { regular: (view) => ({ seat: view.seat, type: 'call' }) });
    expect(status.kind).toBe('hero');
    expect(sim.hand.decisionPoint).toBe(1);
    expect(sim.hand.origin).toMatchObject({ kind: 'simulated', firstHeroAction: 1 });
  });
});

describe('starting points', () => {
  const charts = starterCharts(now);

  it('fills unknown card slots in a logged decision without moving or redealing known cards', () => {
    const source = newHand(cash, 'partial-cards');
    source.heroSeat = 6;
    source.holeCards = { 5: [null, 'Ac'], 6: ['Ah', null] };
    source.board = [null, '7d', '2c', 'Ks'];
    source.actions = [
      { seat: 3, type: 'fold' }, { seat: 4, type: 'fold' }, { seat: 5, type: 'raise', to: 250 },
      { seat: 6, type: 'call' }, { seat: 1, type: 'fold' }, { seat: 2, type: 'fold' }, { seat: 5, type: 'check' },
    ];
    const { config } = handDecisionConfig({ id: 'copy', seed: 4, profiles, defaultType: 'regular', source, actionIndex: 7, opponentCards: 'shown' });
    const sim = createSimulation(config);
    expect(advance(sim, profiles).kind).toBe('hero');
    expect(sim.hand.holeCards['5'][1]).toBe('Ac');
    expect(sim.hand.holeCards['6'][0]).toBe('Ah');
    expect(sim.hand.board).toEqual([expect.any(String), '7d', '2c']);
    const cards = [...sim.fullBoard, ...Object.values(sim.hand.holeCards).flat()];
    expect(new Set(cards).size).toBe(cards.length);
    expect(source.board).toEqual([null, '7d', '2c', 'Ks']);
  });

  it('a chart spot keeps its prior action and deals the opener a hand from its type\'s opening range', () => {
    const chart = charts.find((c) => c.id === 'starter-cash-btn-vs-co')!;
    for (let seed = 1; seed <= 40; seed++) {
      const sim = createSimulation(chartSpotConfig({ id: 'c', seed, profiles, defaultType: 'regular', spot: chart.spot, chartId: chart.id, chartRevision: 1, label: chart.name }));
      const status = advance(sim, profiles);
      expect(status.kind).toBe('hero');
      expect(sim.hand.actions.slice(0, 3)).toEqual([{ seat: 3, type: 'fold' }, { seat: 4, type: 'fold' }, { seat: 5, type: 'raise', to: 250 }]);
      const co = sim.hand.holeCards['5'] as [Card, Card];
      expect(preflopChoice(regular, 'unopened', 'CO', cardsToClass(co[0], co[1]))).toBe('raise');
    }
  });

  it('a logged decision keeps its history and known cards, re-deals the rest, and uses the seat types', () => {
    const source = {
      ...newHand(cash, 'src'), label: 'BTN vs CO', heroSeat: 6,
      holeCards: { 6: ['Ah', 'Jd'] as [Card, Card] },
      board: ['Ks', '7d', '2c'] as Card[],
      actions: [{ seat: 3, type: 'fold' }, { seat: 4, type: 'fold' }, { seat: 5, type: 'raise', to: 250 }, { seat: 6, type: 'call' }, { seat: 1, type: 'fold' }, { seat: 2, type: 'fold' }, { seat: 5, type: 'bet', to: 300 }] as HandAction[],
      decisionPoint: 7,
    };
    source.seats[4].type = 'rookie';
    source.seats[0].stack = null;
    const turns = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      const { config, notes } = handDecisionConfig({ id: 'p', seed, profiles, defaultType: 'unknown', source, actionIndex: 7 });
      expect(notes).toContain("Seat 1's stack was not recorded, so it plays with 100 BB.");
      const sim = createSimulation(config);
      const status = advance(sim, profiles);
      expect(status.kind).toBe('hero');
      expect(sim.hand.actions.slice(0, 7)).toEqual(source.actions);
      expect(sim.hand.holeCards['6']).toEqual(['Ah', 'Jd']);
      expect(sim.hand.board).toEqual(['Ks', '7d', '2c']);
      expect(sim.hand.seats[4].type).toBe('rookie');
      expect(sim.hand.origin).toMatchObject({ kind: 'simulated', start: { kind: 'hand', sourceHandId: 'src', sourceActionIndex: 7 }, firstHeroAction: 7 });
      expect(sim.hand.origin.kind === 'simulated' && sim.hand.origin.opponents.find((o) => o.seat === 5)).toEqual({ seat: 5, type: 'rookie', profileRevision: 1 });
      turns.add(sim.fullBoard[3]);
    }
    expect(turns.size).toBeGreaterThan(1); // the future board is dealt again
    expect(() => handDecisionConfig({ id: 'p', seed: 1, profiles, defaultType: 'unknown', source, actionIndex: 6 })).toThrow('The hero does not act at that point');
  });
});
