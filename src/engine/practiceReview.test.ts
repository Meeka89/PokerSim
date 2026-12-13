import { describe, expect, it } from 'vitest';
import { BUILT_IN_PRESETS, newHand } from './hand.ts';
import { defaultProfiles } from './opponents.ts';
import { practiceDeparture, reviewPracticeDecision, reviewsForReplay } from './practiceReview.ts';
import { replayHand } from './replay.ts';
import { starterCharts } from './starterCharts.ts';
import { lowStakesCharts } from './lowStakesCharts.ts';
import { sevenMaxTournamentCharts } from './sevenMaxTournamentCharts.ts';
import { tournamentStackCharts } from './tournamentStackCharts.ts';
import type { HandRecord } from './types.ts';

const now = '2026-11-28T00:00:00Z';
// Saved hands keep the policy they were played with; these cases were recorded against policy 2.
const benchmark = { profile: { ...defaultProfiles(now)[0], policyVersion: 2 as const }, revision: 3, savedAt: now, note: '' };
const chart = starterCharts(now).find((entry) => entry.id === 'starter-cash-btn-vs-co')!;
const reference = { chart, revision: 2, savedAt: now, note: '' };
const references = { charts: [reference], profiles: { regular: benchmark } };

function buttonAgainstCutoff() {
  const hand = newHand(BUILT_IN_PRESETS[0].settings, 'decision', now);
  hand.heroSeat = 6;
  hand.holeCards = { 6: ['Ah', 'Jd'] };
  hand.actions = [{ seat: 3, type: 'fold' }, { seat: 4, type: 'fold' }, { seat: 5, type: 'raise', to: 250 }];
  return hand;
}

describe('practice decision feedback', () => {
  it('shows both supported sides of a mix and separates a sizing departure', () => {
    const hand = buttonAgainstCutoff();
    const state = replayHand(hand);
    const review = reviewPracticeDecision(hand, state, { seat: 6, type: 'call' }, references);
    expect(review).toMatchObject({
      street: 'preflop', actionIndex: 3, chosen: 'Call', frequency: 50,
      alternatives: [{ label: 'Call', frequency: 50 }, { label: '3-bet to 8 BB', frequency: 50 }],
      reference: 'BTN vs CO open · chart revision 2', chart: { id: chart.id, revision: 2 },
    });
    expect(reviewPracticeDecision(hand, state, { seat: 6, type: 'raise', to: 800 }, references)?.frequency).toBe(50);
    const sizing = reviewPracticeDecision(hand, state, { seat: 6, type: 'raise', to: 820 }, references)!;
    expect(sizing).toMatchObject({ departure: 'sizing', frequency: 0, explanation: expect.stringContaining('Sizing departure') });
    expect(practiceDeparture(sizing)).toBe('sizing');
    expect(practiceDeparture({ ...sizing, departure: undefined })).toBe('sizing');
    const fold = reviewPracticeDecision(hand, state, { seat: 6, type: 'fold' }, references)!;
    expect(fold).toMatchObject({ departure: 'action', frequency: 0 });
    expect(practiceDeparture({ ...fold, departure: undefined })).toBe('action');
    expect(practiceDeparture(review!)).toBeNull();
  });

  it('grades the flop using visible cards only and leaves an incomplete board unrated', () => {
    const hand = buttonAgainstCutoff();
    hand.actions.push(
      { seat: 6, type: 'call' }, { seat: 1, type: 'fold' }, { seat: 2, type: 'fold' }, { seat: 5, type: 'bet', to: 300 },
    );
    hand.board = ['As', '7c', '2d'];
    const action = { seat: 6, type: 'call' as const };
    const review = reviewPracticeDecision(hand, replayHand(hand), action, references);
    expect(review).toMatchObject({ street: 'flop', kind: 'postflop', frequency: null, alternatives: [] });
    expect(review?.facts).toContainEqual({ label: 'Break-even pot share before rake', value: '24.2%' });
    expect(review?.facts?.some((fact) => fact.label === 'Modeled call EV vs fold')).toBe(false);
    const losingRunout = { ...hand, board: [...hand.board, 'Kd', 'Kh'], holeCards: { ...hand.holeCards, 5: ['Ks', 'Kc'] as [string, string] } };
    expect(reviewPracticeDecision(losingRunout, replayHand(losingRunout), action, references)).toEqual(review);
    hand.board[2] = null;
    expect(reviewPracticeDecision(hand, replayHand(hand), action, references))
      .toMatchObject({ frequency: null, alternatives: [] });
  });

  it('uses exact capped pot odds and action-weighted showdown EV for a closing call', () => {
    const hand = buttonAgainstCutoff();
    hand.seats[5].stack = 400;
    // 2.3 BB is the Regular's dry-board c-bet; the 1.5 BB left behind caps the call.
    hand.actions.push(
      { seat: 6, type: 'call' }, { seat: 1, type: 'fold' }, { seat: 2, type: 'fold' }, { seat: 5, type: 'bet', to: 230 },
    );
    hand.board = ['As', '7c', '2d'];
    hand.origin = { kind: 'simulated', start: { kind: 'fresh' }, seed: 6, firstHeroAction: 3,
      opponents: [{ seat: 5, type: 'regular', profileRevision: 3 }] };
    const action = { seat: 6, type: 'call' as const };
    const review = reviewPracticeDecision(hand, replayHand(hand), action, references);
    expect(review?.facts).toEqual(expect.arrayContaining([
      { label: 'Call cost', value: '1.5 BB' },
      { label: 'Break-even pot share before rake', value: '16.0%' },
      { label: 'Modeled showdown equity', value: expect.stringMatching(/%$/) },
      { label: 'Modeled call EV vs fold', value: expect.stringMatching(/BB before rake$/) },
    ]));
    expect(review?.reference).toBe('Regular opponent model · revision 3');
    const losingRunout = { ...hand, board: [...hand.board, 'Kd', 'Kh'], holeCards: { ...hand.holeCards, 5: ['Ks', 'Kc'] as [string, string] } };
    expect(reviewPracticeDecision(losingRunout, replayHand(losingRunout), action, references)).toEqual(review);
    const unavailable = reviewPracticeDecision(hand, replayHand(hand), action, { charts: [] });
    expect(unavailable?.facts?.some((fact) => fact.label === 'Modeled showdown equity')).toBe(false);
    // A 10 BB bet is a size the Regular never chooses here, so its range cannot be inferred.
    const oversized = { ...hand, actions: [...hand.actions.slice(0, -1), { seat: 5, type: 'bet' as const, to: 1000 }] };
    expect(reviewPracticeDecision(oversized, replayHand(oversized), action, references)?.facts)
      .toContainEqual({ label: 'Modeled showdown equity', value: 'Unavailable' });
  });

  it('counts a board-only royal flush as a split when evaluating a river call', () => {
    const hand = buttonAgainstCutoff();
    hand.seats[5].stack = 550;
    hand.holeCards[6] = ['As', 'Jd'];
    hand.actions.push(
      { seat: 6, type: 'call' }, { seat: 1, type: 'fold' }, { seat: 2, type: 'fold' },
      { seat: 5, type: 'check' }, { seat: 6, type: 'check' },
      { seat: 5, type: 'check' }, { seat: 6, type: 'check' },
      // This saved (v2) Regular rates broadway cards on a royal board as monsters and bets 5.2 BB with them.
      { seat: 5, type: 'bet', to: 520 },
    );
    hand.board = ['Th', 'Jh', 'Qh', 'Kh', 'Ah'];
    hand.origin = { kind: 'simulated', start: { kind: 'fresh' }, seed: 6, firstHeroAction: 3,
      opponents: [{ seat: 5, type: 'regular', profileRevision: 3 }] };
    const review = reviewPracticeDecision(hand, replayHand(hand), { seat: 6, type: 'call' }, references);
    expect(review?.facts).toEqual(expect.arrayContaining([
      { label: 'Modeled showdown equity', value: '50.0%' },
      { label: 'Modeled call EV vs fold', value: '+3.2 BB before rake' },
    ]));
  });

  it('leaves an off-chart size unrated instead of substituting a profile frequency', () => {
    const hand = buttonAgainstCutoff();
    hand.actions[2].to = 300;
    expect(reviewPracticeDecision(hand, replayHand(hand), { seat: 6, type: 'call' }, references)).toMatchObject({
      kind: 'uncovered', frequency: null, alternatives: [], explanation: expect.stringContaining('No chart for these raise sizes'),
    });
  });

  it('uses the selected chart at the first decision of chart-targeted practice', () => {
    const hand = buttonAgainstCutoff();
    hand.origin = { kind: 'simulated', start: { kind: 'chart', chartId: chart.id, chartRevision: 2 }, seed: 9, opponents: [], firstHeroAction: 3 };
    const revision3 = { ...reference, revision: 3, chart: { ...chart, frequencies: { ...chart.frequencies, AJo: { fold: 100 } } } };
    const action = { seat: 6, type: 'call' as const };
    const before = replayHand(hand);
    expect(reviewPracticeDecision(hand, before, action, { charts: [revision3], startingChart: reference }))
      .toMatchObject({ chart: { id: chart.id, revision: 2 }, frequency: 50 });
    expect(reviewPracticeDecision(hand, before, action, { charts: [revision3] }))
      .toMatchObject({ kind: 'uncovered', frequency: null });
  });

  it('replays a pinned chart revision and replaces a legacy fallback only in the review display', () => {
    const hand = buttonAgainstCutoff();
    hand.actions.push({ seat: 6, type: 'call' });
    const legacy = {
      actionIndex: 3, street: 'preflop' as const, chosen: 'Call', frequency: 100, alternatives: [],
      reference: 'Regular practice model · revision 3', explanation: 'Legacy model explanation',
    };
    hand.decisionReviews = [legacy];
    expect(reviewsForReplay(hand, references)[0]).toMatchObject({
      frequency: 50, reference: expect.stringContaining('Current library'),
    });
    expect(hand.decisionReviews).toEqual([legacy]);
    const pinned = { ...legacy, reference: 'BTN vs CO open · chart revision 2' };
    hand.decisionReviews = [pinned];
    expect(reviewsForReplay(hand, { charts: [] }, [reference])[0]).toMatchObject({
      frequency: 50, reference: pinned.reference,
    });
  });
});

describe('short-handed and vacant-seat preflop references', () => {
  const at = '2026-12-06T00:00:00.000Z';
  const library = [...lowStakesCharts(at), ...tournamentStackCharts(at), ...sevenMaxTournamentCharts(at)]
    .map((entry) => ({ chart: entry, revision: 1, savedAt: at, note: '' }));
  const seatNamed = (hand: HandRecord, name: string) => Number(Object.entries(replayHand(hand).positions).find(([, n]) => n === name)![0]);

  it('grades a four-handed cash hand against the six-max cash chart', () => {
    const hand: HandRecord = { ...newHand({ ...BUILT_IN_PRESETS[0].settings, tableSize: 4 }, 'cash4', at) };
    const hero = seatNamed(hand, 'CO');
    Object.assign(hand, { heroSeat: hero, holeCards: { [hero]: ['As', 'Kd'] } });
    const review = reviewPracticeDecision(hand, replayHand(hand), { seat: hero, type: 'raise', to: 250 }, { charts: library })!;
    expect(review).toMatchObject({ kind: 'chart', reference: expect.stringContaining('CO open') });
    expect(review.explanation).toContain('4-player cash game uses the 6-max reference for CO');
  });

  it('keeps the seven-handed names when the button seat is empty and says what differs', () => {
    // Six players at a seven-seat table with the button seat empty: UTG, LJ, HJ, CO, SB and BB.
    const settings = BUILT_IN_PRESETS.find((p) => p.settings.game.type === 'tournament')!.settings;
    const hand: HandRecord = { ...newHand({ ...settings, tableSize: 6, defaultStack: 2000 }, 'dead', at), vacantPositions: { deadButton: true, deadSmallBlind: false } };
    hand.seats.forEach((seat) => { seat.stack = 2000; });
    expect(Object.values(replayHand(hand).positions).sort()).toEqual(['BB', 'CO', 'HJ', 'LJ', 'SB', 'UTG']);
    const hero = seatNamed(hand, 'CO');
    Object.assign(hand, { heroSeat: hero, holeCards: { [hero]: ['As', 'Kd'] },
      actions: ['UTG', 'LJ', 'HJ'].map((name) => ({ seat: seatNamed(hand, name), type: 'fold' as const })) });
    const review = reviewPracticeDecision(hand, replayHand(hand), { seat: hero, type: 'raise', to: 200 }, { charts: library })!;
    expect(review).toMatchObject({ kind: 'chart', reference: expect.stringContaining('7-max 20 BB · CO') });
    expect(review.explanation).toContain('button seat is empty this hand');
    expect(review.explanation).not.toContain('uses the 7-max reference');
  });
});

describe('shoves past the effective stack', () => {
  const at = '2026-12-07T00:00:00.000Z';
  const library = tournamentStackCharts(at).map((entry) => ({ chart: entry, revision: 1, savedAt: at, note: '' }));
  const settings = BUILT_IN_PRESETS.find((p) => p.settings.game.type === 'tournament')!.settings;

  /** Six-handed, hero on the CO with 15 BB and 22; everyone else has 10 BB, so the effective stack is 10 BB. */
  function coShove() {
    const hand: HandRecord = newHand({ ...settings, tableSize: 6 }, 'shove', at);
    const positions = replayHand(hand).positions;
    const seatOf = (name: string) => Number(Object.entries(positions).find(([, n]) => n === name)![0]);
    const hero = seatOf('CO');
    hand.seats.forEach((seat) => { seat.stack = seat.seat === hero ? 1500 : 1000; });
    Object.assign(hand, { heroSeat: hero, holeCards: { [hero]: ['2s', '2d'] },
      actions: ['UTG', 'HJ'].map((name) => ({ seat: seatOf(name), type: 'fold' as const })) });
    return { hand, hero };
  }

  it('grades a 15 BB shove into 10 BB stacks as the chart’s 10 BB all-in, with a note', () => {
    const { hand, hero } = coShove();
    const review = reviewPracticeDecision(hand, replayHand(hand), { seat: hero, type: 'raise', to: 1500 }, { charts: library })!;
    expect(review).toMatchObject({ kind: 'chart', frequency: 100, chosen: 'All-in (15 BB)' });
    expect(review.departure).toBeUndefined();
    expect(review.explanation).toContain('Your 15 BB raise covers the 10 BB effective stack');
  });

  it('still calls a raise smaller than the effective stack a sizing departure', () => {
    const { hand, hero } = coShove();
    const review = reviewPracticeDecision(hand, replayHand(hand), { seat: hero, type: 'raise', to: 600 }, { charts: library })!;
    expect(review).toMatchObject({ kind: 'chart', frequency: 0, departure: 'sizing' });
  });
});
