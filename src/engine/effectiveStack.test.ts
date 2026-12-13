import { describe, expect, it } from 'vitest';
import { BUILT_IN_PRESETS, newHand } from './hand.ts';
import { multiwayCharts } from './multiwayCharts.ts';
import { reviewPracticeDecision } from './practiceReview.ts';
import { replayHand } from './replay.ts';
import { SEVEN_MAX_CALL_RANGES } from './sevenMaxTournamentCalls.ts';
import { sevenMaxTournamentCharts, withSevenMaxCallRanges } from './sevenMaxTournamentCharts.ts';
import type { HandAction, HandRecord } from './types.ts';

const at = '2026-12-12T00:00:00.000Z';
const library = [...withSevenMaxCallRanges(sevenMaxTournamentCharts(at), SEVEN_MAX_CALL_RANGES), ...multiwayCharts(at)]
  .map((chart) => ({ chart, revision: 1, savedAt: at, note: '' }));
const references = { charts: library };

/** Seven 100 BB stacks with the default tournament blinds; seats 3–5 (UTG, LJ, HJ) fold. Seat 6 is CO, 7 BTN, 1 SB, 2 BB. */
function sevenHanded(heroSeat: number, cards: [string, string]): HandRecord {
  const hand = newHand({ ...BUILT_IN_PRESETS[1].settings, tableSize: 7, defaultStack: 10000 }, 'stacks', at);
  hand.heroSeat = heroSeat;
  hand.holeCards = { [heroSeat]: cards };
  hand.actions = [3, 4, 5].map((seat): HandAction => ({ seat, type: 'fold' }));
  return hand;
}
const stack = (hand: HandRecord, seat: number, units: number | null) => { hand.seats.find((s) => s.seat === seat)!.stack = units; };
const review = (hand: HandRecord, action: HandAction) => reviewPracticeDecision(hand, replayHand(hand), action, references)!;

describe('one effective-stack rule for oversized raises', () => {
  it('leaves a 100 BB shove over a 10 BB open ungraded when the blinds cover it', () => {
    const hand = sevenHanded(7, ['5d', '5s']);
    stack(hand, 6, 1000);
    hand.actions.push({ seat: 6, type: 'raise', to: 200 });
    const result = review(hand, { seat: 7, type: 'raise', to: 10000 });
    expect(result).toMatchObject({ kind: 'uncovered', frequency: null, alternatives: [] });
    expect(result.explanation).toContain('SB (100 BB) and BB (99 BB) can still call more');
    expect(result.explanation).toContain('Raising to 10 BB would match the chart’s all-in');
    // Raising exactly to the opener's stack is the chart's all-in.
    expect(review(hand, { seat: 7, type: 'raise', to: 1000 })).toMatchObject({ kind: 'chart', frequency: 100 });
  });

  it('still credits a shove past the effective stack when nobody left can call the excess', () => {
    const hand = sevenHanded(7, ['5d', '5s']);
    stack(hand, 6, 1000);
    stack(hand, 1, 800);
    stack(hand, 2, 900);
    hand.actions.push({ seat: 6, type: 'raise', to: 200 });
    const result = review(hand, { seat: 7, type: 'raise', to: 10000 });
    expect(result).toMatchObject({ kind: 'chart', frequency: 100 });
    expect(result.explanation).toContain('counts as the chart’s all-in');
  });

  it('does not grade an overshove when a stack behind is unknown', () => {
    const hand = sevenHanded(7, ['5d', '5s']);
    stack(hand, 6, 1000);
    stack(hand, 1, 800);
    stack(hand, 2, null);
    hand.actions.push({ seat: 6, type: 'raise', to: 200 });
    // The unknown stack prevents a depth for later decisions too, so nothing claims the shove was supported.
    expect(review(hand, { seat: 7, type: 'raise', to: 10000 }).kind).toBe('uncovered');
  });
});

describe('facing a shove that covers the hero', () => {
  /** BB with 10 BB including the ante faces a BTN shove after the SB folds. */
  function bigBlindFacing(shove: number) {
    const hand = sevenHanded(2, ['Kd', 'Ks']);
    stack(hand, 2, 1000);
    stack(hand, 7, Math.max(shove, 1000));
    hand.actions.push({ seat: 6, type: 'fold' }, { seat: 7, type: 'raise', to: shove }, { seat: 1, type: 'fold' });
    return hand;
  }

  it('uses the effective-stack shove chart for 10, 15 and 200 BB shoves', () => {
    for (const shove of [1000, 1500, 20000]) {
      const hand = bigBlindFacing(shove);
      expect(replayHand(hand).next!.toCall).toBe(800);
      const result = review(hand, { seat: 2, type: 'call' });
      expect(result).toMatchObject({ kind: 'chart', frequency: 100, reference: expect.stringContaining('BB vs BTN open shove') });
      if (shove > 1000) expect(result.explanation).toContain('graded as the chart’s 10 BB shove');
      else expect(result.explanation).not.toContain('excess returns');
    }
  });

  it('keeps a side pot between deeper players out of the hero’s chart', () => {
    // BTN shoves 15 BB, the SB with 20 BB calls, and the 10 BB big blind faces a shove plus a caller.
    const hand = bigBlindFacing(1500);
    stack(hand, 1, 2000);
    hand.actions[hand.actions.length - 1] = { seat: 1, type: 'call' };
    const result = review(hand, { seat: 2, type: 'call' });
    expect(result).toMatchObject({ kind: 'chart', reference: expect.stringContaining('BB vs all-in and 1 caller') });
    expect(result.explanation).toContain('You can contest 9 BB in total this street');
  });
});

describe('saved grades made under the old rule', () => {
  it('keep the saved grade and show a separately labeled recalculation', async () => {
    const { reviewsForReplay } = await import('./practiceReview.ts');
    const hand = sevenHanded(7, ['5d', '5s']);
    stack(hand, 6, 1000);
    hand.actions.push({ seat: 6, type: 'raise', to: 200 }, { seat: 7, type: 'raise', to: 10000 });
    const chartRef = library.find(({ chart }) => chart.name.includes('10 BB · BTN vs CO open'))!;
    const saved = { actionIndex: 4, street: 'preflop' as const, chosen: 'All-in (10 BB)', frequency: 100, alternatives: [{ label: 'All-in', frequency: 100 }],
      reference: `${chartRef.chart.name} · chart revision 1`, explanation: 'Supported.', kind: 'chart' as const, chart: { id: chartRef.chart.id, revision: 1 } };
    hand.decisionReviews = [saved];
    const [review] = reviewsForReplay(hand, { charts: [], gradedCharts: [chartRef] });
    expect(review).toMatchObject({ ...saved, recalculated: { kind: 'uncovered', frequency: null, reference: expect.stringMatching(/^Recalculated with current rules/) } });
    expect(review.recalculated!.explanation).toContain('Not graded');
    // A grade that still holds gets no recalculation.
    hand.actions[hand.actions.length - 1] = { seat: 7, type: 'raise', to: 1000 };
    expect(reviewsForReplay(hand, { charts: [], gradedCharts: [chartRef] })[0].recalculated).toBeUndefined();
  });
});
