import { describe, expect, it } from 'vitest';
import { decisionAndResult, decisionQuality } from './decisionVerdict.ts';
import { BUILT_IN_PRESETS, newHand } from './hand.ts';
import { defaultProfiles } from './opponents.ts';
import { decisionSpot, reconsiderDecision, reviewPracticeDecision } from './practiceReview.ts';
import { replayHand } from './replay.ts';
import { createSimulation, handDecisionConfig } from './sim.ts';
import { starterCharts } from './starterCharts.ts';
import type { Card, HandAction, HandRecord, OpponentType } from './types.ts';
import type { ProfileRevision } from './opponents.ts';

const now = '2026-12-12T00:00:00Z';
const chart = starterCharts(now).find((entry) => entry.id === 'starter-cash-btn-vs-co')!;
const references = { charts: [{ chart, revision: 2, savedAt: now, note: '' }] };
const profiles = Object.fromEntries(defaultProfiles(now).map((profile) => [profile.id, { profile, revision: 4, savedAt: now, note: '' }])) as
  Record<OpponentType, ProfileRevision>;

const f = (seat: number): HandAction => ({ seat, type: 'fold' });
const x = (seat: number): HandAction => ({ seat, type: 'check' });

/**
 * A logged 6-max cash hand: CO (seat 5) opens to 2.5 BB and the hero on the BTN (seat 6) calls with AJo, a 50/50 mix
 * between calling and 3-betting in the chart. It checks down and the CO's kings win.
 */
function loggedLoss(): HandRecord {
  return {
    ...newHand(BUILT_IN_PRESETS[0].settings, 'logged', now), label: 'BTN vs CO', heroSeat: 6,
    holeCards: { 6: ['Ah', 'Jd'], 5: ['Kc', 'Kd'] },
    board: ['2s', '7d', '9c', '3h', '4s'],
    actions: [f(3), f(4), { seat: 5, type: 'raise', to: 250 }, { seat: 6, type: 'call' }, f(1), f(2), x(5), x(6), x(5), x(6), x(5), x(6)],
    decisionPoint: 3,
  };
}

describe('choosing again at a logged decision', () => {
  it('sees only what the hero knew: earlier actions, the board so far and the hero’s cards', () => {
    const hand = loggedLoss();
    const found = decisionSpot(hand, 3)!;
    expect(found.spot.actions).toHaveLength(3);
    expect(found.spot.board).toEqual([]);
    expect(found.spot.holeCards).toEqual({ 6: ['Ah', 'Jd'] });
    expect(found.before.next?.seat).toBe(6);
    expect(decisionSpot(hand, 2)).toBeNull(); // the CO acts there
    expect(decisionSpot(hand, 99)).toBeNull();
  });

  it('grades a mixed spot, keeps the recorded choice beside it, and separates the decision from the losing runout', () => {
    const hand = loggedLoss();
    const net = replayHand(hand).outcome?.net?.[6] ?? null;
    expect(net).toBeLessThan(0);
    const result = reconsiderDecision(hand, 3, { seat: 6, type: 'raise', to: 800 }, references);
    if ('error' in result) throw new Error(result.error);
    expect(result.review).toMatchObject({ chosen: '3-bet to 8 BB', frequency: 50, kind: 'chart' });
    expect(result.recorded).toEqual({ seat: 6, type: 'call' });
    expect(result.recordedReview).toMatchObject({ chosen: 'Call', frequency: 50 });
    const verdict = decisionAndResult(decisionQuality(result.recordedReview!, result.recorded!), net);
    expect(verdict).toMatchObject({ quality: 'supported', title: 'Supported decision, losing result', tone: 'ok' });
    expect(verdict.detail).toContain('not from this decision');

    const fold = reconsiderDecision(hand, 3, f(6), references);
    if ('error' in fold) throw new Error(fold.error);
    expect(decisionAndResult(decisionQuality(fold.review, f(6)), null)).toMatchObject({ quality: 'departure', title: 'Departure from the chart' });
  });

  it('gives the same grades whatever the later cards and actions were', () => {
    const hand = loggedLoss();
    const won = { ...hand, holeCards: { 6: ['Ah', 'Jd'] as [Card, Card], 5: ['Qc', 'Td'] as [Card, Card] }, board: ['As', '7d', '9c', 'Jh', '4s'] as Card[] };
    expect(replayHand(won).outcome?.net?.[6]).toBeGreaterThan(0);
    const action: HandAction = { seat: 6, type: 'call' };
    expect(reconsiderDecision(won, 3, action, references)).toEqual(reconsiderDecision(hand, 3, action, references));
  });

  it('refuses actions the hero could not take', () => {
    const hand = loggedLoss();
    expect(reconsiderDecision(hand, 3, { seat: 6, type: 'raise', to: 300 }, references)).toEqual({ error: 'Choose an action that is legal at this decision.' });
    expect(reconsiderDecision(hand, 3, f(5), references)).toEqual({ error: 'Choose an action for the hero.' });
    expect(reconsiderDecision(hand, 2, f(6), references)).toEqual({ error: 'The hero does not act at that point in this hand.' });
  });

  it('gives no verdict when the hero’s cards are missing, whatever the result', () => {
    const hand = { ...loggedLoss(), holeCards: { 5: ['Kc', 'Kd'] as [Card, Card] } };
    const result = reconsiderDecision(hand, 3, { seat: 6, type: 'call' }, references);
    if ('error' in result) throw new Error(result.error);
    expect(result.review.kind).toBe('uncovered');
    expect(decisionAndResult(decisionQuality(result.review, { seat: 6, type: 'call' }), -250)).toMatchObject({
      quality: 'ungraded', title: 'No verdict on the decision, losing result', tone: 'decision',
    });
  });
});

/** BTN hero calls a CO open, calls a flop bet, checks the turn and faces a river bet. */
function riverCall(type: OpponentType): HandRecord {
  const hand: HandRecord = {
    ...newHand(BUILT_IN_PRESETS[0].settings, 'river', now), heroSeat: 6,
    holeCards: { 6: ['Ah', 'Kd'] },
    board: ['Ks', '7d', '2c', '5h', '9s'],
    actions: [f(3), f(4), { seat: 5, type: 'raise', to: 250 }, { seat: 6, type: 'call' }, f(1), f(2),
      { seat: 5, type: 'bet', to: 330 }, { seat: 6, type: 'call' }, x(5), x(6), { seat: 5, type: 'bet', to: 1200 }],
  };
  hand.seats[4].type = type;
  return hand;
}

describe('postflop review of a logged hand', () => {
  it('models the real opponent with the seat’s assigned type, by action type only', () => {
    const hand = riverCall('regular');
    const call: HandAction = { seat: 6, type: 'call' };
    const review = reviewPracticeDecision(hand, replayHand(hand), call, { charts: [], profiles })!;
    const fact = (label: string) => review.facts?.find((entry) => entry.label === label)?.value;
    expect(fact('Modeled call EV vs fold')).toMatch(/BB before rake$/);
    expect(review.reference).toBe("Assumed Regular opponent model (the seat's type) · revision 4");
    expect(review.explanation).toContain('A real player chose these sizes');
    expect(decisionQuality(review, call)).not.toBe('ungraded');
  });

  it('leaves the call ungraded without an opponent model', () => {
    const hand = riverCall('regular');
    const call: HandAction = { seat: 6, type: 'call' };
    const review = reviewPracticeDecision(hand, replayHand(hand), call, { charts: [] })!;
    expect(review.facts?.some((entry) => entry.label === 'Modeled call EV vs fold')).toBe(false);
    expect(decisionQuality(review, call)).toBe('ungraded');
  });

  it('changes with the type assumed for the seat', () => {
    const ev = (type: OpponentType) => {
      const hand = riverCall(type);
      return reviewPracticeDecision(hand, replayHand(hand), { seat: 6, type: 'call' }, { charts: [], profiles })!
        .facts?.find((entry) => entry.label === 'Modeled call EV vs fold')?.value;
    };
    expect(ev('maniac')).not.toBe(ev('rookie'));
  });
});

describe('practice copies of a logged decision', () => {
  const source = (): HandRecord => ({ ...loggedLoss(), decisionPoint: 3 });

  it('draws new opponent cards by default and can keep the cards they showed', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      const { config, notes } = handDecisionConfig({ id: 'p', seed, profiles, defaultType: 'regular', source: source(), actionIndex: 3 });
      expect(notes).toContain("The opponents' recorded cards were set aside. Each opponent's cards were drawn again from its assumed range.");
      const sim = createSimulation(config);
      expect(sim.hand.holeCards['6']).toEqual(['Ah', 'Jd']);
      expect(sim.hand.origin).toMatchObject({ start: { kind: 'hand', sourceHandId: 'logged', sourceActionIndex: 3, opponentCards: 'sampled' } });
      seen.add(sim.hand.holeCards['5'].join(''));
    }
    expect(seen.size).toBeGreaterThan(1);
    expect(seen.has('KcKd') && seen.size === 1).toBe(false);
    for (let seed = 1; seed <= 4; seed++) {
      const { config } = handDecisionConfig({ id: 'p', seed, profiles, defaultType: 'regular', source: source(), actionIndex: 3, opponentCards: 'shown' });
      const sim = createSimulation(config);
      expect(sim.hand.holeCards['5']).toEqual(['Kc', 'Kd']);
      expect(sim.hand.origin).toMatchObject({ start: { opponentCards: 'shown' } });
    }
  });

  it('narrows drawn cards by the opponent’s later actions as well as preflop', () => {
    const hand = riverCall('regular');
    const { config } = handDecisionConfig({ id: 'p', seed: 3, profiles, defaultType: 'regular', source: hand, actionIndex: 11 });
    const sim = createSimulation(config);
    expect(sim.notes.some((note) => note.includes('Later streets narrow the range by action type only'))).toBe(true);
  });
});
