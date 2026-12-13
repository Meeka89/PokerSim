// Run with Node 24+ from the repository root. Only the in-memory store is used.
import { Store } from '../server/db.ts';
import { ALL_CARDS } from '../src/engine/cards.ts';
import { evaluate } from '../src/engine/evaluator.ts';
import { BUILT_IN_PRESETS, newHand } from '../src/engine/hand.ts';
import { profileActionFrequencies } from '../src/engine/opponents.ts';
import { reviewPracticeDecision } from '../src/engine/practiceReview.ts';
import { cardsToClass } from '../src/engine/range.ts';
import { replayHand } from '../src/engine/replay.ts';
import { opponentView } from '../src/engine/sim.ts';
import { actInTournament, dealTournamentHand, MTT_DEFAULTS, newTournament, presetLevels } from '../src/engine/tournament.ts';

const db = new Store(':memory:');
const charts = db.listCharts();
const profiles = Object.fromEntries(db.listProfiles().map(entry => [entry.profile.id, entry]));
db.close();

function sevenHanded(heroSeat, cards) {
  const hand = newHand({ ...BUILT_IN_PRESETS[1].settings, tableSize: 7, defaultStack: 10000 }, 'audit');
  hand.heroSeat = heroSeat;
  hand.holeCards[heroSeat] = cards;
  hand.actions = [3, 4, 5].map(seat => ({ seat, type: 'fold' }));
  return hand;
}

function grade(hand, action) {
  const result = reviewPracticeDecision(hand, replayHand(hand), { seat: hand.heroSeat, ...action }, { charts, profiles });
  if (!result) throw new Error('Check the audit hand and legal actions.');
  return result;
}

function testStacks() {
  const hand = sevenHanded(7, ['5d', '5s']);
  hand.seats[5].stack = 1000;
  hand.actions.push({ seat: 6, type: 'raise', to: 200 });
  const shove = grade(hand, { type: 'raise', to: 10000 });
  console.log('BTN 100 BB shove with 55, CO 10 BB, blinds 100 BB', shove.reference, shove.frequency);

  for (const to of [1000, 1500, 20000]) {
    const bb = sevenHanded(2, ['Kd', 'Ks']);
    bb.seats[1].stack = 1000;
    bb.seats[6].stack = to;
    bb.actions.push({ seat: 6, type: 'fold' }, { seat: 7, type: 'raise', to }, { seat: 1, type: 'fold' });
    const rep = replayHand(bb);
    const fallback = profileActionFrequencies(profiles.regular.profile, opponentView(bb, rep, 2));
    console.log('KK facing BTN shove in BB', { shoveBB: to / 100, callBB: rep.next.toCall / 100,
      reference: grade(bb, { type: 'call' }).reference, profileOnly: fallback[0].action.type });
  }
}

function testRiver() {
  const hand = sevenHanded(2, ['Ad', '5d']);
  const opening = charts.find(({ chart: { spot: s } }) => s.gameType === 'tournament' && s.tableSize === 7 &&
    s.scenario === 'open' && s.heroPosition === 'BTN' && s.depth === 10000);
  const regular = profiles.regular;
  hand.origin = { kind: 'simulated', start: { kind: 'fresh' }, seed: 42, firstHeroAction: 6,
    opponents: [{ seat: 7, type: 'regular', profileRevision: regular.revision }],
    opponentChartActions: [{ actionIndex: 4, chartId: opening.chart.id, chartRevision: opening.revision, chartName: opening.chart.name }] };
  hand.board = ['As', '9c', '6d', '4s', '2h'];
  hand.actions.push({ seat: 6, type: 'fold' }, { seat: 7, type: 'raise', to: 250 },
    { seat: 1, type: 'fold' }, { seat: 2, type: 'call' });
  const views = [];
  for (const count of [3, 4, 5]) {
    hand.actions.push({ seat: 2, type: 'check' });
    // The placeholder is replaced with each candidate pair before querying the profile.
    const spot = { ...hand, board: hand.board.slice(0, count), holeCards: { 7: hand.holeCards[2] } };
    views.push(opponentView(spot, replayHand(spot), 7));
    if (count < 5) hand.actions.push({ seat: 7, type: 'check' });
  }
  const deck = ALL_CARDS.filter(c => ![...hand.board, ...hand.holeCards[2]].includes(c));
  const hero = evaluate([...hand.board, ...hand.holeCards[2]]).score;
  const buckets = new Map();
  for (const [i, a] of deck.entries()) for (const b of deck.slice(i + 1)) {
    const cards = [a, b];
    let weight = (opening.chart.frequencies[cardsToClass(a, b)]['raise:250'] ?? 0) / 100;
    if (!weight) continue;
    for (const view of views) {
      const actions = profileActionFrequencies(regular.profile, { ...view, holeCards: cards });
      if (view.street !== 'river') {
        weight *= (actions.find(({ action }) => action.type === 'check')?.frequency ?? 0) / 100;
        if (!weight) break;
        continue;
      }
      for (const { action, frequency } of actions) {
        if (action.type !== 'bet' || !frequency) continue;
        const bucket = buckets.get(action.to) ?? { weight: 0, wins: 0, combos: 0 };
        const probability = weight * frequency / 100;
        bucket.weight += probability;
        bucket.combos++;
        const score = evaluate([...hand.board, ...cards]).score;
        bucket.wins += probability * (hero > score ? 1 : hero === score ? 0.5 : 0);
        buckets.set(action.to, bucket);
      }
    }
  }
  console.table([...buckets].map(([to, bucket]) => {
    const spot = { ...hand, actions: [...hand.actions, { type: 'bet', to, seat: 7 }] };
    const result = grade(spot, { type: 'call' });
    const fact = label => result.facts.find(f => f.label === label)?.value;
    const equity = bucket.wins / bucket.weight;
    const ev = equity * (views.at(-1).potTotal + 2 * to) - to;
    return { betBB: to / 100, combos: bucket.combos, displayedEquity: fact('Modeled showdown equity'),
      displayedEV: fact('Modeled call EV vs fold'), sizeEquityPct: (100 * equity).toFixed(1), sizeEVBB: (ev / 100).toFixed(2) };
  }));
}

function sample(buyIn) {
  let n = 0, voluntary = 0, raises = 0, limps = 0, usedChart = 0;
  for (let seed = 1; seed <= 16; seed++) {
    const event = newTournament('audit', seed, { ...MTT_DEFAULTS, stacks: Array(21).fill(10000),
      buyIn, levels: presetLevels('regular'), opponentMix: 'buy-in',
      registration: { entry: 'regular', fee: 20, lateEntries: 5, lateEntriesMax: 15, lateLevels: 4,
        lateStack: 10000, structure: 'standard' } }, profiles);
    for (let round = 0; round < 40; round++) {
      let hand = dealTournamentHand(event, profiles, charts, seed);
      while (!hand) {
        const { next } = replayHand(event.current.sim.hand);
        hand = actInTournament(event, { seat: next.seat, type: next.canCheck ? 'check' : 'fold' }, profiles, charts);
      }
      const pre = replayHand(hand).actions.filter(a => a.street === 'preflop');
      for (const { seat } of hand.seats) {
        if (seat === hand.heroSeat) continue;
        const actions = pre.filter(a => a.action.seat === seat);
        const first = actions[0];
        if (!first) continue;
        n++;
        if (actions.some(a => ['raise', 'call'].includes(a.action.type))) voluntary++;
        if (actions.some(a => a.action.type === 'raise')) raises++;
        if (first.action.type === 'call' && !pre.slice(0, first.index).some(a => a.action.type === 'raise')) limps++;
        if (hand.origin.opponentChartActions?.some(a => a.actionIndex === first.index)) usedChart++;
      }
    }
  }
  const rate = count => (count * 100 / n).toFixed(2);
  return { dollars: buyIn / 100, n, voluntaryPct: rate(voluntary), raisePct: rate(raises),
    limpPct: rate(limps), firstActionChartPct: rate(usedChart) };
}

testStacks();
testRiver();
if (process.argv.includes('--sample')) console.table([100, 200, 300, 1000, 1100, 5500, 10000].map(sample));
