import { describe, expect, it } from 'vitest';
import type { TournamentSummary } from './tournament.ts';
import { eventStats, groupStats, overallStats, periodOf, postflopAgreement, type StatsHand } from './tournamentStats.ts';
import type { PracticeDecisionReview } from './types.ts';

const review = (actionIndex: number, patch: Partial<PracticeDecisionReview>): PracticeDecisionReview =>
  ({ actionIndex, street: 'preflop', chosen: '', frequency: null, alternatives: [], reference: '', explanation: '', ...patch });
const postflop = (actionIndex: number, facts: [string, string][]) =>
  review(actionIndex, { street: 'river', kind: 'postflop', facts: facts.map(([label, value]) => ({ label, value })) });

function summary(id: string, createdAt: string, buyIn: number, fieldSize: number, finish: TournamentSummary['finish']): TournamentSummary {
  return { id, name: id, createdAt, buyIn, fieldSize, randomized: false, remaining: finish ? 0 : 3, level: 1, completed: 5, finish };
}

describe('tournament stats', () => {
  it('grades a postflop call or fold by the payout estimate first, then chip EV, and skips raises', () => {
    const call = { seat: 1, type: 'call' as const };
    const fold = { seat: 1, type: 'fold' as const };
    expect(postflopAgreement(postflop(0, [['Modeled call EV vs fold', '+≈9.02 BB before rake']]), call)).toBe(true);
    expect(postflopAgreement(postflop(0, [['Modeled call EV vs fold', '≈-1.15 BB before rake']]), call)).toBe(false);
    expect(postflopAgreement(postflop(0, [['Modeled call EV vs fold', '-3.05 BB before rake']]), fold)).toBe(true);
    // A chip-EV call that loses payout equity on the bubble counts against the call.
    expect(postflopAgreement(postflop(0, [['Modeled call EV vs fold', '+≈4.3 BB before rake'], ['ICM call EV vs fold', '-$3.76']]), call)).toBe(false);
    expect(postflopAgreement(postflop(0, [['Modeled call EV vs fold', '+1 BB before rake']]), { seat: 1, type: 'raise', to: 900 })).toBeNull();
    expect(postflopAgreement(postflop(0, [['Call cost', '2 BB']]), call)).toBeNull();
  });

  it('counts only the hero’s graded decisions, and places ties in the middle of their places', () => {
    const hands: StatsHand[] = [{
      tournamentId: 'a', heroSeat: 1,
      actions: [{ seat: 2, type: 'fold' }, { seat: 1, type: 'raise', to: 200 }, { seat: 3, type: 'call' }, { seat: 1, type: 'call' }],
      decisionReviews: [
        review(0, { kind: 'chart', frequency: 0 }),
        review(1, { kind: 'chart', frequency: 50 }),
        review(2, { kind: 'uncovered' }),
        postflop(3, [['Modeled call EV vs fold', '-2 BB before rake']]),
      ],
    }, { tournamentId: 'b', heroSeat: 1, actions: [{ seat: 1, type: 'fold' }], decisionReviews: [review(0, { kind: 'chart', frequency: 0 })] }];
    const [a, b, c] = eventStats([
      summary('a', '2026-12-01T18:00:00.000Z', 200, 21, { place: 1, tied: 1, prize: 1600 }),
      summary('b', '2026-12-01T20:00:00.000Z', 200, 21, { place: 10, tied: 3, prize: 0 }),
      summary('c', '2026-12-02T18:00:00.000Z', 300, 7, null),
    ], hands);
    expect(a).toMatchObject({ finished: true, beatField: 100, cashed: true, preflop: { graded: 1, agreed: 1 }, postflop: { graded: 1, agreed: 0 } });
    // Tied for 10th of 21 across three places: middle place 11, ahead of 10 of the other 20.
    expect(b).toMatchObject({ beatField: 50, cashed: false, preflop: { graded: 1, agreed: 0 } });
    expect(c).toMatchObject({ finished: false, prize: null, beatField: null, cashed: null });
  });

  it('groups by local day, week and month with running ROI over finished events', () => {
    const rows = eventStats([
      summary('a', new Date(2026, 11, 1, 12).toISOString(), 200, 10, { place: 1, tied: 1, prize: 1000 }),
      summary('b', new Date(2026, 11, 1, 20).toISOString(), 200, 10, { place: 10, tied: 1, prize: 0 }),
      summary('c', new Date(2026, 11, 3, 12).toISOString(), 400, 10, { place: 5, tied: 1, prize: 0 }),
      summary('d', new Date(2026, 11, 3, 13).toISOString(), 400, 10, null),
    ], []);
    const days = groupStats(rows, 'day');
    expect(days.map((d) => [d.events, d.buyIns, d.prizes, d.profit])).toEqual([[2, 400, 1000, 600], [2, 800, 0, -400]]);
    expect(days[0].roi).toBe(150);
    // Running: 1,000 won on 800 of finished buy-ins.
    expect(days[1].cumulativeRoi).toBe(25);
    expect(days[1].cashRate).toBe(0);
    // Monday 30 November starts the week of Tuesday 1 and Thursday 3 December.
    expect(groupStats(rows, 'week')).toHaveLength(1);
    expect(periodOf(new Date(2026, 11, 3), 'week').key).toBe('2026-11-30');
    expect(groupStats(rows, 'month')[0]).toMatchObject({ events: 4, buyIns: 1200, finished: 3 });
    expect(overallStats(rows)).toMatchObject({ events: 4, finished: 3, buyIns: 1200, profit: 200, roi: 25 });
  });

  it('leaves out events watched without entering and books prizes in the period the hero finished', () => {
    const watched = { ...summary('w', new Date(2026, 11, 2, 12).toISOString(), 200, 21, null), entryStatus: 'waiting' as const };
    const missed = { ...summary('m', new Date(2026, 11, 2, 13).toISOString(), 200, 21, null), entryStatus: 'missed' as const };
    const late = { ...summary('l', new Date(2026, 11, 2, 14).toISOString(), 200, 21, { place: 3, tied: 1, prize: 900 }),
      finishedAt: new Date(2026, 11, 3, 1).toISOString() };
    // An event saved without a finish time uses the hero's last hand in it.
    const old = summary('o', new Date(2026, 11, 2, 20).toISOString(), 200, 21, { place: 9, tied: 1, prize: 0 });
    const rows = eventStats([watched, missed, late, old],
      [{ tournamentId: 'o', heroSeat: 1, actions: [], createdAt: new Date(2026, 11, 3, 2).toISOString() }]);
    expect(rows.map((row) => row.id)).toEqual(['l', 'o']);
    expect(overallStats(rows)).toMatchObject({ events: 2, buyIns: 400 });
    const days = groupStats(rows, 'day');
    expect(days.map((d) => [d.key, d.events, d.buyIns, d.finished, d.prizes])).toEqual([
      ['2026-12-02', 2, 400, 0, 0], ['2026-12-03', 0, 0, 2, 900],
    ]);
    expect(days[1]).toMatchObject({ profit: 500, cumulativeProfit: 500 });
  });
});
