import { describe, expect, it } from 'vitest';
import type { ChartRevision } from './charts.ts';
import { BUILT_IN_PRESETS, newHand } from './hand.ts';
import { lowStakesCharts } from './lowStakesCharts.ts';
import { observeHand } from './observed.ts';
import {
  compareActions, evidenceFromHands, handClassMix, handsToDrill, MIN_DECISIONS, spotTrends, type TrendAction, type TrendEvidence, type TrendSample,
} from './trends.ts';
import { replayHand } from './replay.ts';
import type { Card, HandAction, HandRecord } from './types.ts';

const now = '2026-12-02T00:00:00.000Z';
const charts: ChartRevision[] = lowStakesCharts(now).map((chart) => ({ chart, revision: 3, savedAt: now, note: '' }));
const bbVsBtn = charts.find((r) => r.chart.id === 'starter-cash-bb-vs-btn')!.chart;

/** Synthetic evidence for the statistics tests. */
function ev(action: TrendAction, reference: Partial<Record<TrendAction, number>>, over: Partial<TrendEvidence> = {}): TrendEvidence {
  return {
    sample: 'real-cash', source: { kind: 'drill' }, date: '2026-12-01', chartId: bbVsBtn.id, chartRevision: 3, chartName: bbVsBtn.name,
    spot: bbVsBtn.spot, handClass: 'AJo', action, reference: { fold: 0, check: 0, call: 0, raise: 0, ...reference }, count: 1, depth: 10000, ...over,
  };
}
const times = (n: number, e: () => TrendEvidence) => Array.from({ length: n }, e);

describe('comparing action rates with the chart', () => {
  it('uses each hand\'s mix, so both sides of a mixed strategy are expected', () => {
    // AJo: call 50 / raise 50. Calling all 10 times is 5 more calls and 5 fewer raises than expected.
    const c = compareActions(times(10, () => ev('call', { call: 50, raise: 50 })));
    expect(c.map((x) => x.action)).toEqual(['call', 'raise']); // fold and check never apply here
    const call = c.find((x) => x.action === 'call')!;
    expect([call.actual, call.expected, call.excess]).toEqual([10, 5, 5]);
    expect(call.sd).toBeCloseTo(Math.sqrt(2.5));
    expect(call.z).toBeCloseTo(5 / Math.sqrt(2.5));
    const [t] = spotTrends(times(10, () => ev('call', { call: 50, raise: 50 })));
    expect(t.findings.map((f) => f.title)).toEqual([
      'More calls than the chart: Cash 6-max, 100 BB · BB facing an open',
      'Fewer raises than the chart: Cash 6-max, 100 BB · BB facing an open',
    ]);
  });

  it('flags possible overfolding and explains why, with the numbers', () => {
    // 12 hands the chart folds half the time; the player folded 11.
    const list = [...times(11, () => ev('fold', { fold: 50, call: 50 })), ev('call', { fold: 50, call: 50 })];
    const [t] = spotTrends(list);
    const f = t.findings[0];
    expect(f.title).toBe('Possible overfolding: Cash 6-max, 100 BB · BB facing an open');
    expect(f.why).toBe('You chose to fold in 11 of 12 decisions (92%). For the same hands, the chart\'s frequencies add up to 6 (50%), ' +
      'so you folded 5 more times than expected. That gap is 2.9 standard deviations from what following the chart\'s mix would produce by chance (flagged at 2).');
    expect(t.pending).toBeNull();
  });

  it('does not flag small samples, small gaps, or gaps that chance explains', () => {
    const [few] = spotTrends(times(MIN_DECISIONS - 1, () => ev('fold', { call: 100 })));
    expect(few.findings).toEqual([]);
    expect(few.pending).toBe('9 of the 10 decisions needed before a trend can be flagged');
    // Chart never folds: one fold out of 12 is a departure but below the minimum gap of 2.
    const [one] = spotTrends([ev('fold', { call: 100 }), ...times(11, () => ev('call', { call: 100 }))]);
    expect(one.findings).toEqual([]);
    // 7 folds of 12 against a 50% chart: +1 fold, well within chance.
    const [chance] = spotTrends([...times(7, () => ev('fold', { fold: 50, call: 50 })), ...times(5, () => ev('call', { fold: 50, call: 50 }))]);
    expect(chance.findings).toEqual([]);
  });

  it('treats folds the chart never makes as certain departures', () => {
    const [t] = spotTrends([...times(2, () => ev('fold', { call: 100 })), ...times(10, () => ev('call', { call: 100 }))]);
    expect(t.findings[0].comparison.z).toBe(Infinity);
    expect(t.findings[0].why).toContain("The chart's action is pure for every one of these hands (it always or never folds), so the gap cannot be chance");
  });

  it('keeps samples and spots apart, and counts aggregated drill rows by their count', () => {
    const samples: TrendSample[] = ['real-cash', 'drill'];
    const list = samples.flatMap((sample) => times(3, () => ev('fold', { call: 100 }, { sample })));
    list.push(ev('fold', { call: 100 }, { sample: 'drill', count: 9 }));
    const trends = spotTrends(list);
    expect(trends.map((t) => [t.sample, t.decisions])).toEqual([['drill', 12], ['real-cash', 3]]);
    expect(trends[0].findings[0].comparison.actual).toBe(12);
  });

  it('suggests drilling the hands behind a finding and summarises each hand class', () => {
    const list = [
      ...times(6, () => ev('fold', { fold: 50, call: 50 }, { handClass: 'K9o' })),
      ...times(4, () => ev('fold', { call: 100 }, { handClass: 'T8s' })),
      ...times(2, () => ev('fold', { fold: 100 }, { handClass: '72o' })),
    ];
    const [t] = spotTrends(list);
    expect(handsToDrill(t, t.findings[0])).toEqual(['K9o', 'T8s']); // 72o is a chart fold, nothing to practise
    expect(handClassMix(list)[0]).toEqual({ handClass: 'K9o', decisions: 6, actual: { fold: 6, check: 0, call: 0, raise: 0 }, reference: { fold: 50, check: 0, call: 50, raise: 0 } });
  });
});

/** 6-max cash: 1 SB, 2 BB (hero), 3 UTG, 4 HJ, 5 CO, 6 BTN. BTN opens to 2.5 BB and the BB responds. */
function bbHand(id: string, cards: [Card, Card] | null, response: HandAction, more: Partial<HandRecord> = {}): HandRecord {
  const f = (seat: number): HandAction => ({ seat, type: 'fold' });
  return {
    ...newHand(BUILT_IN_PRESETS[0].settings, id, now), label: id, heroSeat: 2,
    holeCards: cards ? { 2: cards } : {}, actions: [f(3), f(4), f(5), { seat: 6, type: 'raise', to: 250 }, f(1), response], ...more,
  };
}

describe('evidence from logged hands', () => {
  it('matches each decision with the current chart revision and lists missing cards as uncovered', () => {
    const session = { origin: { kind: 'real' as const, selection: 'session' as const } };
    const hands = [bbHand('fold-k9o', ['Kh', '9d'], { seat: 2, type: 'fold' }, session), bbHand('no-cards', null, { seat: 2, type: 'fold' }, session)]
      .map((h) => observeHand(h)!);
    const { evidence, uncovered } = evidenceFromHands(hands, charts);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]).toMatchObject({
      sample: 'real-cash', chartId: 'starter-cash-bb-vs-btn', chartRevision: 3, handClass: 'K9o', action: 'fold',
      reference: { fold: 0, call: 100, raise: 0 }, source: { kind: 'hand', handId: 'fold-k9o', actionIndex: 5 },
    });
    expect(uncovered).toEqual([expect.objectContaining({ handId: 'no-cards', reason: "The hero's cards were not recorded" })]);
  });

  it('keeps hands picked for review in their own sample, which is never flagged', () => {
    // Twelve picked folds the chart always calls would be a strong overfolding flag in a session sample.
    const picked = Array.from({ length: 12 }, (_, i) => bbHand(`picked-${i}`, ['Kh', '9d'], { seat: 2, type: 'fold' }));
    const legacy = { ...picked[0], id: 'legacy', origin: { kind: 'real' } } as HandRecord; // saved before the choice existed
    const { evidence } = evidenceFromHands([...picked, legacy].map((h) => observeHand(h)!), charts);
    expect(new Set(evidence.map((e) => e.sample))).toEqual(new Set(['picked']));
    const [trend] = spotTrends(evidence);
    expect(trend.decisions).toBe(13);
    expect(trend.findings).toEqual([]);
    expect(trend.pending).toBe('Picked hands are compared one by one, not flagged');
    const session = picked.map((h) => ({ ...h, origin: { kind: 'real' as const, selection: 'session' as const } }));
    expect(spotTrends(evidenceFromHands(session.map((h) => observeHand(h)!), charts).evidence)[0].findings[0]).toMatchObject({ action: 'fold', direction: 'more' });
  });

  it('judges a decision the same whether the hand was later won or lost', () => {
    const k = (seat: number): HandAction => ({ seat, type: 'check' });
    const checkdown = [k(2), k(6), k(2), k(6), k(2), k(6)];
    const won = bbHand('won', ['Kh', '9d'], { seat: 2, type: 'call' }, {
      holeCards: { 2: ['Kh', '9d'], 6: ['Qc', 'Jc'] }, board: ['Ks', '9c', '2h', '5d', '7s'], actions: [...bbHand('x', null, { seat: 2, type: 'call' }).actions, ...checkdown],
    });
    const lost = { ...won, id: 'lost', label: 'lost', holeCards: { 2: ['Kh', '9d'] as [Card, Card], 6: ['Kc', 'Kd'] as [Card, Card] } };
    // The same preflop decision: one hand is won with two pair, the other lost to a set.
    expect(replayHand(won).outcome?.net?.[2]).toBeGreaterThan(0);
    expect(replayHand(lost).outcome?.net?.[2]).toBeLessThan(0);
    const [a, b] = evidenceFromHands([observeHand(won)!, observeHand(lost)!], charts).evidence;
    const strip = (e: TrendEvidence) => ({ ...e, source: null });
    expect(strip(a)).toEqual(strip(b));
    expect(spotTrends([a]).map((t) => t.comparisons)).toEqual(spotTrends([b]).map((t) => t.comparisons));
  });
});
