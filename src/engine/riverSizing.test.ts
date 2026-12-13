import { describe, expect, it } from 'vitest';
import { BUILT_IN_PRESETS, newHand } from './hand.ts';
import { defaultProfiles, observedActionFrequency } from './opponents.ts';
import { reviewPracticeDecision } from './practiceReview.ts';
import { replayHand } from './replay.ts';
import { sevenMaxDeepTournamentCharts } from './sevenMaxDeepTournamentCharts.ts';
import type { HandAction, HandRecord } from './types.ts';

const now = '2026-12-12T00:00:00Z';
// The audit measured the policy 2 Regular, whose river size depends on its strength group.
const regular = { profile: { ...defaultProfiles(now)[0], policyVersion: 2 as const }, revision: 1, savedAt: now, note: '' };
const opening = sevenMaxDeepTournamentCharts(now, [100]).find(({ spot }) => spot.tableSize === 7 && spot.scenario === 'open' &&
  spot.heroPosition === 'BTN' && spot.depth === 10000)!;
const openingRevision = { chart: opening, revision: 1, savedAt: now, note: '' };
const references = { charts: [openingRevision], profiles: { regular } };

/** The audit's spot: BTN Regular opens 2.5 BB at 100 BB, BB calls with A♦5♦, checks to the river, BTN bets. */
function riverSpot(betTo: number, buttonStack = 10000): HandRecord {
  const hand = newHand({ ...BUILT_IN_PRESETS[1].settings, tableSize: 7, defaultStack: 10000 }, 'river', now);
  hand.heroSeat = 2;
  hand.holeCards = { 2: ['Ad', '5d'] };
  hand.seats.find((seat) => seat.seat === 7)!.stack = buttonStack;
  hand.board = ['As', '9c', '6d', '4s', '2h'];
  hand.origin = { kind: 'simulated', start: { kind: 'fresh' }, seed: 42, firstHeroAction: 7,
    opponents: [{ seat: 7, type: 'regular', profileRevision: 1 }],
    opponentChartActions: [{ actionIndex: 4, chartId: opening.id, chartRevision: 1, chartName: opening.name }] };
  hand.actions = [
    ...[3, 4, 5, 6].map((seat): HandAction => ({ seat, type: 'fold' })),
    { seat: 7, type: 'raise', to: 250 }, { seat: 1, type: 'fold' }, { seat: 2, type: 'call' },
    { seat: 2, type: 'check' }, { seat: 7, type: 'check' }, { seat: 2, type: 'check' }, { seat: 7, type: 'check' },
    { seat: 2, type: 'check' }, { seat: 7, type: 'bet', to: betTo },
  ];
  return hand;
}

const fact = (hand: HandRecord, label: string) => reviewPracticeDecision(hand, replayHand(hand), { seat: 2, type: 'call' }, references)
  ?.facts?.find((entry) => entry.label === label)?.value;

describe('river call estimates condition on the bet size', () => {
  it('matches the independent per-size calculation for each size the Regular can choose', () => {
    expect(fact(riverSpot(530), 'Modeled showdown equity')).toBe('0.0%');
    expect(fact(riverSpot(530), 'Modeled call EV vs fold')).toBe('-5.3 BB before rake');
    expect(fact(riverSpot(390), 'Modeled showdown equity')).toBe('83.9%');
    expect(fact(riverSpot(210), 'Modeled showdown equity')).toBe('92.1%');
  });

  it('shows an unavailable estimate for a size the saved model never chooses', () => {
    const hand = riverSpot(470);
    const review = reviewPracticeDecision(hand, replayHand(hand), { seat: 2, type: 'call' }, references)!;
    expect(review.facts).toContainEqual({ label: 'Modeled showdown equity', value: 'Unavailable' });
    expect(review.facts?.some((entry) => entry.label === 'Modeled call EV vs fold')).toBe(false);
    expect(review.explanation).toContain('No hand in the Regular model');
  });

  it('treats sizes that collapse into one capped all-in as the same action', () => {
    // A 4.5 BB stack behind the river caps every value size at the same all-in, so each strength group can produce it.
    const capped = riverSpot(450 + 0, 250 + 450);
    expect(fact(capped, 'Modeled showdown equity')).toMatch(/^\d+\.\d%$/);
    const choices = [{ action: { seat: 7, type: 'bet' as const, to: 450 }, frequency: 30 }, { action: { seat: 7, type: 'bet' as const, to: 450 }, frequency: 20 },
      { action: { seat: 7, type: 'check' as const }, frequency: 50 }];
    expect(observedActionFrequency(choices, { seat: 7, type: 'bet', to: 450 })).toBe(50);
    expect(observedActionFrequency(choices, { seat: 7, type: 'bet', to: 300 })).toBe(0);
  });

  it('keeps the estimate unchanged when the hidden cards change', () => {
    const hand = riverSpot(390);
    const shown = { ...hand, holeCards: { ...hand.holeCards, 7: ['Ah', 'Kh'] as [string, string] } };
    const review = (h: HandRecord) => reviewPracticeDecision(h, replayHand(h), { seat: 2, type: 'call' }, references);
    expect(review(shown)).toEqual(review(hand));
  });
});
