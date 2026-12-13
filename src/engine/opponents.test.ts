import { expect, it } from 'vitest';
import { BUILT_IN_PRESETS, newHand } from './hand.ts';
import { defaultProfiles, profileActionFrequencies, profileDecider, type OpponentProfile, type OpponentView } from './opponents.ts';
import { ALL_CLASSES, classCombos, comboCount } from './range.ts';
import { checkAction, replayHand } from './replay.ts';
import { opponentView } from './sim.ts';
import type { Card, HandAction } from './types.ts';

// These cases describe the contextual policy 2; policy 3 has its own tests in opponentPolicy3.test.ts.
const [regular, , rookie] = defaultProfiles('2026-12-01T00:00:00Z').map((profile): OpponentProfile => ({ ...profile, policyVersion: 2 }));
const legacy: OpponentProfile = { ...regular, policyVersion: undefined };
const open = (seat: number, to: number): HandAction => ({ seat, type: 'raise', to });
const call = (seat: number): HandAction => ({ seat, type: 'call' });
const check = (seat: number): HandAction => ({ seat, type: 'check' });

function atDecision(hole: [Card, Card], actions: HandAction[], board: Card[] = [], tableSize = 2, stacks?: number[]) {
  const hand = newHand({ ...BUILT_IN_PRESETS[0].settings, tableSize }, 'opponent-audit');
  hand.actions = actions;
  hand.board = board;
  if (stacks) hand.seats.forEach((seat, i) => { seat.stack = stacks[i]; });
  const replay = replayHand(hand);
  expect(replay.ok).toBe(true);
  hand.holeCards[replay.next!.seat] = hole;
  return { view: opponentView(hand, replay, replay.next!.seat), replay };
}

const betChance = (view: OpponentView) => profileActionFrequencies(regular, view).find(({ action }) => action.type === 'bet')!;
const continues = (profile: typeof regular, view: OpponentView) => profileActionFrequencies(profile, view)
  .filter(({ action }) => action.type !== 'fold').reduce((sum, { frequency }) => sum + frequency, 0);

it('defends fewer starting hands against an oversized open and retains the rookie calling tendency', () => {
  const small = atDecision(['As', 'Kd'], [open(2, 250)]).view;
  const large = atDecision(['As', 'Kd'], [open(2, 1000)]).view;
  const combos = (profile: typeof regular, view: OpponentView) => ALL_CLASSES.reduce((sum, hand) =>
    sum + comboCount(hand) * continues(profile, { ...view, holeCards: classCombos(hand)[0] }) / 100, 0);
  expect(combos(regular, large)).toBeLessThan(combos(regular, small));
  expect(combos(rookie, large)).toBeGreaterThan(combos(regular, large));
  expect(combos(legacy, large)).toBe(combos(legacy, small));
});

it('checks more often and uses a smaller fraction of the pot with a weak multiway c-bet', () => {
  const board: Card[] = ['Ah', '7c', '2d'];
  const headsUp = atDecision(['9c', '8d'], [open(2, 250), call(1), check(1)], board).view;
  const multiway = atDecision(['9c', '8d'], [open(3, 250), call(1), call(2), check(1), check(2)], board, 3).view;
  expect(multiway.playersInHand).toBe(3);
  expect(betChance(multiway).frequency).toBeLessThan(betChance(headsUp).frequency);
  expect(betChance(multiway).action.to! / multiway.potTotal).toBeLessThan(betChance(headsUp).action.to! / headsUp.potTotal);
  expect(betChance(headsUp).frequency).toBeLessThan(regular.assumptions.cbetPct);
});

it('folds a marginal pair more often against a river overbet than a half-pot bet', () => {
  const board: Card[] = ['Ah', 'Kc', '2d', 'Js', '6h'];
  const line = [call(2), check(1), check(1), check(2), check(1), check(2), check(1)];
  const facing = (to: number) => atDecision(['2c', '8d'], [...line, { seat: 2, type: 'bet', to }], board).view;
  expect(continues(regular, facing(800))).toBeLessThan(continues(regular, facing(100)));
  expect(continues(rookie, facing(800))).toBeGreaterThan(continues(regular, facing(800)));
  expect(continues(legacy, facing(800))).toBe(continues(legacy, facing(100)));
});

it('ignores unmatched chips when deciding whether to call off a turn draw', () => {
  const board: Card[] = ['4s', '7d', '9h', '2h'];
  const line = [call(2), check(1), check(1), check(2), check(1)];
  const { view } = atDecision(['Ah', 'Qh'], [...line, { seat: 2, type: 'bet', to: 4500 }], board, 2, [1000, 10000]);
  expect(view).toMatchObject({ potTotal: 4700, contestablePot: 1100, legal: { toCall: 900, callIsAllIn: true } });
  expect(continues(regular, view)).toBeLessThan(5);
});

it('keeps a legal ordinary bet available when it commits most of a short stack', () => {
  const { view, replay } = atDecision(['As', 'Kd'], [call(2), check(1)], ['Ah', '7c', '2d'], 2, [300, 300]);
  expect(betChance(view).action).toMatchObject({ type: 'bet', to: 120 });
  expect(profileActionFrequencies(legacy, view).find(({ action }) => action.type === 'bet')?.action.to).toBe(200);
  for (const roll of [0, 0.2, 0.9, 0.999]) {
    const action = profileDecider(regular)(view, () => roll);
    expect(checkAction(replay.final!, replay.next, action, String)).toBeNull();
  }
});
