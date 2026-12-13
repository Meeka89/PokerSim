/**
 * Simulated play. A simulation is an ordinary hand record plus the hidden
 * rest of the deal (the future board). Opponents act through the decision
 * interface, the hero acts through the same rules engine as hand entry, and
 * every random choice comes from the hand's seed so it can be reproduced.
 */
import { ALL_CARDS, boardCardsForStreet } from './cards.ts';
import { actionForChartOption, classFrequencies, matchChart, rangeOptionForAction, referenceTableSizes, type ChartRevision, type ChartSpot } from './charts.ts';
import { preflopContext } from './decisions.ts';
import { buildDrillHand, seededRandom } from './drill.ts';
import { BUILT_IN_PRESETS, newHand } from './hand.ts';
import { payoutPressure, profileActionFrequencies, profileDecider, preflopChoice, preflopSituation, studyChartShare, type DecisionMaker, type OpponentView, type PressureView, type ProfileRevision, type ViewAction } from './opponents.ts';
import { positionNames } from './positions.ts';
import { cardsToClass, classCombos, ALL_CLASSES, type HandClass } from './range.ts';
import { checkAction, largestOtherCommitment, legalOptions, potTotal, replayHand, type LegalOptions, type Replay, type TableState } from './replay.ts';
import { CLASSIC_OPPONENT_TYPES, OPPONENT_TYPES, type Card, type GameSettings, type HandAction, type HandRecord, type MaybeCard, type OpponentTraits, type OpponentType,
  type PracticeOpponentCards, type RandomOpponentChoice, type TournamentPressure, type SeatSetup, type SimulationStart, type Street, type Units } from './types.ts';

export interface SimConfig {
  id: string;
  label: string;
  settings: GameSettings;
  buttonSeat: number;
  vacantPositions?: HandRecord['vacantPositions'];
  heroSeat: number;
  seats: SeatSetup[];
  start: SimulationStart;
  /** Actions that already happened and stay fixed. */
  prior: HandAction[];
  /** Hole cards that stay fixed (the hero's, and any known opponent cards). */
  knownHole: HandRecord['holeCards'];
  /** Board cards already dealt at the starting decision. */
  knownBoard: MaybeCard[];
  /** Opponent type per non-hero seat. */
  types: Record<string, OpponentType>;
  profiles: Record<OpponentType, ProfileRevision>;
  preflopCharts?: ChartRevision[];
  seed: number;
  /** Lasting traits per non-hero seat, for players who keep an identity (tournaments). */
  traits?: Record<string, OpponentTraits>;
  /** Tournament payout and field facts at the deal. */
  pressure?: TournamentPressure;
}

export interface Simulation {
  hand: HandRecord;
  /** All five board cards, revealed street by street. */
  fullBoard: Card[];
  /** Plain-language notes about how hidden cards were chosen. */
  notes: string[];
  preflopCharts?: ChartRevision[];
}

export type SimStatus = { kind: 'hero'; replay: Replay } | { kind: 'done'; replay: Replay };

/** Fisher–Yates shuffle with the seeded generator. */
function shuffle<T>(items: T[], random: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Mixes the hand seed with a step number so each decision gets its own reproducible stream. */
export function stepSeed(seed: number, step: number): number {
  let h = (seed ^ Math.imul(step + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}

function viewHistory(rep: Pick<Replay, 'actions' | 'positions'>): ViewAction[] {
  return rep.actions.filter((r) => r.status === 'ok').map((r) => ({
    seat: r.action.seat, position: rep.positions[r.action.seat], street: r.street as Street, type: r.action.type, to: r.action.type === 'bet' || r.action.type === 'raise' ? r.to : undefined,
  }));
}

/** Tournament payout pressure as one seat sees it, from the facts saved on the hand. */
function pressureView(hand: HandRecord, state: TableState, seat: number): PressureView | undefined {
  const facts = hand.origin.kind === 'simulated' ? hand.origin.pressure : undefined;
  if (!facts || facts.averageStack <= 0) return undefined;
  const chipsOf = (player: TableState['seats'][number]) => (player.stack ?? 0) + player.total;
  const actor = state.seats.find((player) => player.seat === seat)!;
  const mine = chipsOf(actor);
  return {
    payout: payoutPressure(facts.playersLeft, facts.payouts),
    covered: state.seats.some((player) => player.seat !== seat && !player.folded && player.street > actor.street && chipsOf(player) >= mine),
    stackRatio: mine / facts.averageStack,
    shorterElsewhere: facts.shortestStack * 3 < mine,
  };
}

function publicDecisionView(hand: HandRecord, state: TableState, seat: number, legal: LegalOptions, history: ViewAction[]): Omit<OpponentView, 'holeCards'> {
  const street = state.phase as Street;
  const actor = state.seats.find((player) => player.seat === seat)!;
  const traits = hand.origin.kind === 'simulated' ? hand.origin.opponents.find((entry) => entry.seat === seat)?.traits : undefined;
  const pressure = pressureView(hand, state, seat);
  const live = state.seats.filter((player) => !player.folded);
  const order = (seat: number) => (seat - hand.buttonSeat - 1 + state.seats.length) % state.seats.length;
  const maxContribution = actor.total + legal.toCall;
  return {
    seat: actor.seat,
    position: actor.position,
    board: hand.board.slice(0, boardCardsForStreet(street)) as Card[],
    street,
    history,
    legal,
    potTotal: potTotal(state),
    bb: hand.settings.blinds.bb,
    gameType: hand.settings.game.type,
    tableSize: hand.settings.tableSize,
    stack: actor.stack,
    playersInHand: live.length,
    lastToAct: live.every((player) => player.allIn || order(player.seat) <= order(actor.seat)),
    contestablePot: legal.toCall === 0 ? potTotal(state)
      : state.dead + state.seats.reduce((total, player) => total + Math.min(player.total, maxContribution), 0),
    committed: actor.street,
    ...(traits ? { traits } : {}),
    ...(pressure ? { pressure } : {}),
  };
}

/** Builds what one opponent can see. Only that seat's own hole cards are included. */
export function opponentView(hand: HandRecord, rep: Replay, seat: number): OpponentView {
  const cards = hand.holeCards[String(seat)] as [Card, Card];
  return { ...publicDecisionView(hand, rep.final!, seat, rep.next!, viewHistory(rep)), holeCards: [cards[0], cards[1]] };
}

/**
 * Picks an opponent's hidden cards from the hands its type would have played
 * the way it did preflop and, for contextual profiles, the action types it took
 * on later streets (a real player's sizes are not modeled). Falls back to any
 * two cards (with a note) when the recorded actions fall outside the type's ranges.
 */
function sampleConsistentHand(seat: number, config: SimConfig, hand: HandRecord, priorReplay: Replay, deck: Card[], random: () => number, notes: string[]): [Card, Card] {
  const profile = config.profiles[config.types[String(seat)]].profile;
  const preflop = priorReplay.actions.filter((r) => r.status === 'ok' && r.street === 'preflop' && r.action.seat === seat);
  const fixed = config.knownHole[String(seat)]?.find((card) => card !== null);
  const live = new Set(deck);
  const combosOf = (c: HandClass) => classCombos(c).filter(([a, b]) =>
    fixed ? (a === fixed && live.has(b)) || (b === fixed && live.has(a)) : live.has(a) && live.has(b));
  const references = new Set<string>();
  const weights = preflop.map((r) => {
    const prior = priorReplay.actions.slice(0, r.index);
    const match = findPreflopChart(config.preflopCharts, hand, priorReplay.positions, r.before, seat, prior.map((x) => x.action));
    const entry = match?.revision;
    const legal = r.before && legalOptions(r.before, hand.settings.blinds.bb);
    const option = entry && legal && rangeOptionForAction(entry.chart, legal, r.action, hand.settings.blinds.bb, match?.depthDifference,
      r.before ? largestOtherCommitment(r.before, seat) : null);
    if (entry && option) {
      references.add(`${entry.chart.name} (rev ${entry.revision})`);
      return (c: HandClass) => (entry.chart.frequencies[c]?.[option.key] ?? 0) / 100;
    }
    references.add(profile.name);
    const history = viewHistory({ positions: priorReplay.positions, actions: prior });
    if (profile.policyVersion !== undefined && r.before && legal) {
      const view = publicDecisionView(hand, r.before, seat, legal, history);
      return (c: HandClass) => {
        const actions = profileActionFrequencies(profile, { ...view, holeCards: classCombos(c)[0] });
        return (actions.find(({ action }) => action.type === r.action.type)?.frequency ?? 0) / 100;
      };
    }
    const situation = preflopSituation(history, seat);
    return (c: HandClass) => {
      const want = preflopChoice(profile.assumptions, situation, priorReplay.positions[seat], c);
      return Number(r.action.type === 'check' ? want !== 'raise' : want === (r.action.type === 'bet' ? 'raise' : r.action.type));
    };
  });
  // Later streets: how likely the profile is to take each recorded action type with these exact cards on that board.
  const boardHand = { ...hand, board: config.knownBoard };
  const postflop = profile.policyVersion === undefined ? [] : priorReplay.actions.filter((r) =>
    r.status === 'ok' && r.street && r.street !== 'preflop' && r.action.seat === seat && r.before && r.legal &&
    config.knownBoard.slice(0, boardCardsForStreet(r.street)).every((card) => card !== null));
  const comboWeights = postflop.map((r) => {
    const history = viewHistory({ positions: priorReplay.positions, actions: priorReplay.actions.slice(0, r.index) });
    const view = publicDecisionView(boardHand as HandRecord, r.before!, seat, r.legal!, history);
    return (cards: [Card, Card]) => profileActionFrequencies(profile, { ...view, holeCards: cards })
      .filter(({ action }) => action.type === r.action.type).reduce((sum, { frequency }) => sum + frequency, 0) / 100;
  });
  const combos = ALL_CLASSES.flatMap((c) => {
    const weight = weights.reduce((p, frequency) => p * frequency(c), 1);
    if (weight <= 0) return [];
    return combosOf(c).map((cards) => ({ cards, weight: comboWeights.reduce((p, frequency) => p * frequency(cards), weight) }))
      .filter((combo) => combo.weight > 0);
  });
  if (!combos.length) {
    notes.push(`${priorReplay.positions[seat]}'s unknown cards were dealt at random because no available hand fits the preflop ranges.`);
    const fallback = ALL_CLASSES.flatMap(combosOf);
    return fallback[Math.floor(random() * fallback.length)];
  }
  if (comboWeights.length) {
    notes.push(`${priorReplay.positions[seat]}'s unknown cards were dealt using the recorded actions and ${[...references].join(', ')}. Later streets narrow the range by action type only.`);
  } else if (weights.length) notes.push(`${priorReplay.positions[seat]}'s unknown cards were dealt using the recorded preflop actions and ${[...references].join(', ')}.`);
  let pick = random() * combos.reduce((total, { weight }) => total + weight, 0);
  for (const combo of combos) {
    pick -= combo.weight;
    if (pick < 0) return combo.cards;
  }
  return combos.at(-1)!.cards;
}

export function createSimulation(config: SimConfig): Simulation {
  const random = seededRandom(config.seed);
  const notes: string[] = [];
  const known = new Set([...Object.values(config.knownHole).flat(), ...config.knownBoard]);
  let deck = shuffle(ALL_CARDS.filter((c) => !known.has(c)), random);
  const take = (n: number) => {
    const out = deck.slice(0, n);
    deck = deck.slice(n);
    return out;
  };

  const hand: HandRecord = {
    ...newHand(config.settings, config.id),
    label: config.label,
    buttonSeat: config.buttonSeat,
    ...(config.vacantPositions ? { vacantPositions: config.vacantPositions } : {}),
    heroSeat: config.heroSeat,
    seats: config.seats.map((s) => ({ ...s })),
    actions: [...config.prior],
    holeCards: {},
    board: [],
    decisionPoint: null,
  };
  // Replay the fixed history once (with only the known board) to read each seat's preflop actions.
  const priorReplay = replayHand({ ...hand, holeCards: config.knownHole, board: config.knownBoard });
  if (!priorReplay.ok) {
    const errors = priorReplay.issues.filter((i) => i.level === 'error').map((i) => i.message);
    throw new Error(`The starting spot is not a valid hand: ${[...priorReplay.setupErrors, ...errors].join(', ')}`);
  }

  for (const seat of hand.seats.map((s) => s.seat)) {
    const fixed = config.knownHole[String(seat)];
    if (fixed?.[0] && fixed[1]) {
      hand.holeCards[String(seat)] = [fixed[0], fixed[1]];
      continue;
    }
    if (seat === config.heroSeat) {
      hand.holeCards[String(seat)] = [fixed?.[0] ?? take(1)[0], fixed?.[1] ?? take(1)[0]];
      continue;
    }
    const cards = sampleConsistentHand(seat, config, hand, priorReplay, deck, random, notes);
    deck = deck.filter((c) => c !== cards[0] && c !== cards[1]);
    const swap = (fixed?.[0] === cards[1] || fixed?.[1] === cards[0]);
    hand.holeCards[String(seat)] = swap ? [cards[1], cards[0]] : cards;
  }
  const fullBoard = Array.from({ length: 5 }, (_, index) => config.knownBoard[index] ?? take(1)[0]);
  hand.origin = {
    kind: 'simulated',
    start: config.start,
    seed: config.seed,
    opponents: hand.seats.filter((s) => s.seat !== config.heroSeat).map((s) => ({
      seat: s.seat, type: config.types[String(s.seat)], profileRevision: config.profiles[config.types[String(s.seat)]].revision,
      ...(config.traits?.[String(s.seat)] ? { traits: config.traits[String(s.seat)] } : {}),
    })),
    firstHeroAction: null,
    ...(config.pressure ? { pressure: config.pressure } : {}),
  };
  hand.seats.forEach((s) => { if (s.seat !== config.heroSeat) s.type = config.types[String(s.seat)]; });
  const sizes = referenceTableSizes(hand.settings.game.type, hand.settings.tableSize, hand.vacantPositions);
  return { hand, fullBoard, notes, preflopCharts: config.preflopCharts?.filter(({ chart }) => sizes.includes(chart.spot.tableSize)) };
}

function findPreflopChart(refs: ChartRevision[] | undefined, hand: HandRecord, positions: Replay['positions'],
  state: Replay['final'], seat: number, prior: HandAction[], applicable?: Parameters<typeof matchChart>[2]) {
  const { tableSize, game } = hand.settings;
  if (!refs?.length || state?.phase !== 'preflop' || (tableSize !== 2 && (game.type !== 'tournament' || tableSize > 7))) return null;
  const { spot } = preflopContext(hand, positions, state, seat, prior);
  if (!spot) return null;
  const match = matchChart(refs.map(({ chart }) => chart), spot, applicable);
  const revision = refs.find(({ chart }) => chart === match?.chart);
  return match && revision ? { revision, depthDifference: match.depthDifference ?? 0 } : null;
}

function preflopChartDecision(sim: Simulation, rep: Replay, view: OpponentView, random: () => number) {
  const handClass = cardsToClass(...view.holeCards);
  const choicesFor = (chart: ChartRevision['chart'], depthDifference: Units) => {
    const frequencies = classFrequencies(chart, handClass);
    return chart.options.filter((o) => frequencies[o.key] > 0).map((o) => ({
      action: actionForChartOption(o, chart.spot, view.legal, view.bb, depthDifference), frequency: frequencies[o.key],
    }));
  };
  const match = findPreflopChart(sim.preflopCharts, sim.hand, rep.positions, rep.final, view.seat, sim.hand.actions,
    (chart, depthDifference) => {
      const choices = choicesFor(chart, depthDifference);
      return !!choices.length && choices.every(({ action }) => !checkAction(rep.final!, rep.next, action, String));
    });
  if (!match) return null;
  const choices = choicesFor(match.revision.chart, match.depthDifference);
  let roll = random() * 100;
  for (const { action, frequency } of choices) {
    roll -= frequency;
    if (roll < 0) return { action, ...match };
  }
  return null;
}

/** Whether this decision follows a matching study chart. A separate stream keeps the deal and other choices unchanged. */
function followsStudyChart(profile: ProfileRevision['profile'], seed: number, actionIndex: number): boolean {
  const share = studyChartShare(profile.assumptions);
  return share >= 100 || (share > 0 && seededRandom(stepSeed(stepSeed(seed, actionIndex), -5))() * 100 < share);
}

/** Reveals board cards and lets opponents act until the hero must decide or the hand ends. */
export function advance(sim: Simulation, profiles: Record<OpponentType, ProfileRevision>, deciders: Partial<Record<OpponentType, DecisionMaker>> = {}): SimStatus {
  return advanceSimulation(sim, profiles, deciders, true);
}

/** Use the same opponent decisions for every seat at an unattended tournament table. */
export function playUnattendedHand(sim: Simulation, profiles: Record<OpponentType, ProfileRevision>): Replay {
  return advanceSimulation(sim, profiles, {}, false).replay;
}

function advanceSimulation(sim: Simulation, profiles: Record<OpponentType, ProfileRevision>, deciders: Partial<Record<OpponentType, DecisionMaker>>,
  stopAtHero: boolean): SimStatus {
  const { hand } = sim;
  const origin = hand.origin.kind === 'simulated' ? hand.origin : null;
  if (!origin) throw new Error('Not a simulated hand');
  for (let guard = 0; guard < 500; guard++) {
    const rep = replayHand(hand);
    if (!rep.ok) throw new Error([...rep.setupErrors, ...rep.issues.filter((i) => i.level === 'error').map((i) => i.message)].join(', '));
    // Deal the board first: an all-in hand reaches showdown before its runout is dealt.
    if (rep.boardMissing > 0) {
      hand.board = sim.fullBoard.slice(0, hand.board.length + rep.boardMissing);
      continue;
    }
    if (rep.outcome) return { kind: 'done', replay: rep };
    const next = rep.next;
    if (!next) return { kind: 'done', replay: rep };
    if (stopAtHero && next.seat === hand.heroSeat) {
      if (origin.firstHeroAction === null) {
        origin.firstHeroAction = hand.actions.length;
        hand.decisionPoint = hand.actions.length;
      }
      return { kind: 'hero', replay: rep };
    }
    const type = hand.seats.find((s) => s.seat === next.seat)!.type;
    const view = opponentView(hand, rep, next.seat);
    const random = seededRandom(stepSeed(origin.seed, hand.actions.length));
    const chartDecision = deciders[type] || !followsStudyChart(profiles[type].profile, origin.seed, hand.actions.length)
      ? null : preflopChartDecision(sim, rep, view, random);
    const decide = deciders[type] ?? profileDecider(profiles[type].profile);
    let action = chartDecision?.action ?? decide(view, random);
    if (action.seat !== next.seat || checkAction(rep.final!, next, action, String)) {
      // A decision maker must never stall or break the hand: fall back to the cheapest legal action.
      action = { seat: next.seat, type: next.canCheck ? 'check' : 'fold' };
    } else if (chartDecision) {
      const { chart, revision } = chartDecision.revision;
      (origin.opponentChartActions ??= []).push({
        actionIndex: hand.actions.length, chartId: chart.id, chartRevision: revision, chartName: chart.name,
        ...(chartDecision.depthDifference ? { depthDifference: chartDecision.depthDifference } : {}),
        ...(chart.spot.tableSize !== hand.settings.tableSize ? { referenceTableSize: chart.spot.tableSize } : {}),
      });
    }
    hand.actions.push(action);
  }
  throw new Error('The simulation did not finish');
}

/** Applies the hero's action; returns an error message instead when it is not legal. */
export function heroAct(sim: Simulation, action: HandAction, profiles: Record<OpponentType, ProfileRevision>): { error: string } | SimStatus {
  const rep = replayHand(sim.hand);
  if (!rep.next || rep.next.seat !== sim.hand.heroSeat) return { error: 'It is not your turn' };
  const problem = checkAction(rep.final!, rep.next, action, String);
  if (problem) return { error: problem };
  sim.hand.actions.push(action);
  return advance(sim, profiles);
}

/* ---------------- Starting points ---------------- */

interface Common {
  id: string;
  seed: number;
  profiles: Record<OpponentType, ProfileRevision>;
  /** Opponent type per seat; seats left out use `defaultType`. */
  types?: Record<string, OpponentType>;
  defaultType: OpponentType;
}

function typesFor(seats: SeatSetup[], hero: number, c: Common): Record<string, OpponentType> {
  return Object.fromEntries(seats.filter((s) => s.seat !== hero).map((s) => [String(s.seat), c.types?.[String(s.seat)] ?? c.defaultType]));
}

function newDeal(c: Common, settings: GameSettings, buttonSeat: number, heroSeat: number, stacks: Units[],
  start: Extract<SimulationStart, { kind: 'fresh' }>): SimConfig {
  const seats = stacks.map((stack, i) => ({ seat: i + 1, name: '', stack, type: 'unknown' as const }));
  const position = positionNames(buttonSeat, settings.tableSize)[heroSeat];
  const mode = start.random ? (settings.game.type === 'cash' ? 'Random Cash' : 'Random Tournament') : 'fresh deal';
  return {
    id: c.id, label: `Practice: ${position}, ${mode}`, settings, buttonSeat, heroSeat, seats,
    start, prior: [], knownHole: {}, knownBoard: [], types: typesFor(seats, heroSeat, c), profiles: c.profiles, seed: c.seed,
  };
}

/** A fresh deal: everyone has `stack`, opponents act first where the hero is not first to act. */
export function freshDealConfig(c: Common & { settings: GameSettings; heroPosition: string; stack: Units }): SimConfig {
  const size = c.settings.tableSize;
  const names = positionNames(size, size);
  const heroSeat = Number(Object.entries(names).find(([, n]) => n === c.heroPosition)?.[0]);
  if (!heroSeat) throw new Error(`${c.heroPosition} is not a position at a ${size}-handed table`);
  return newDeal(c, { ...c.settings, defaultStack: c.stack }, size, heroSeat, Array(size).fill(c.stack), { kind: 'fresh' });
}

export const RANDOM_STACK_BB = { cash: [40, 150], tournament: [5, 35] } as const;

/** Randomize the table before the deal using a stream separate from cards and actions. */
export function randomDealConfig(c: Pick<Common, 'id' | 'seed' | 'profiles'> & {
  gameType: GameSettings['game']['type']; opponents: RandomOpponentChoice;
}): SimConfig {
  const random = seededRandom(stepSeed(c.seed, -1));
  const integer = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const tableSize = integer(2, 6);
  const buttonSeat = integer(1, tableSize);
  const heroSeat = integer(1, tableSize);
  const preset = BUILT_IN_PRESETS.find(({ settings }) => settings.game.type === c.gameType)!.settings;
  const [min, max] = RANDOM_STACK_BB[c.gameType];
  const stacks = Array.from({ length: tableSize }, () => integer(min, max) * preset.blinds.bb);
  const types: Record<string, OpponentType> = {};
  if (c.opponents === 'mixed') {
    for (let seat = 1; seat <= tableSize; seat++) {
      // Random tables keep the original three types, so each saved seed still deals the same table.
      if (seat !== heroSeat) types[seat] = CLASSIC_OPPONENT_TYPES[integer(0, CLASSIC_OPPONENT_TYPES.length - 1)];
    }
  }
  const defaultType = c.opponents === 'mixed' ? 'unknown' : c.opponents;
  return newDeal({ ...c, types, defaultType }, { ...preset, tableSize, defaultStack: null }, buttonSeat, heroSeat, stacks,
    { kind: 'fresh', random: { opponents: c.opponents } });
}

/** A chart spot: the opener (and 3-bettor) act as the spot says; everyone else folds to the hero. */
export function chartSpotConfig(c: Common & { spot: ChartSpot; chartId: string; chartRevision: number; label: string }): SimConfig {
  const table = buildDrillHand(c.spot, ['2c', '7d']);
  const h = table.hand;
  return {
    id: c.id, label: `Practice: ${c.label}`, settings: h.settings, buttonSeat: h.buttonSeat, heroSeat: h.heroSeat, seats: h.seats,
    start: { kind: 'chart', chartId: c.chartId, chartRevision: c.chartRevision }, prior: h.actions, knownHole: {}, knownBoard: [],
    types: typesFor(h.seats, h.heroSeat, c), profiles: c.profiles, seed: c.seed,
  };
}

/**
 * A practice copy of a logged decision: the history up to the decision stays
 * fixed, as do the hero's cards, known opponent cards, and board cards already
 * dealt. Unknown cards and the rest of the board are dealt again.
 */
export function handDecisionConfig(c: Common & { source: HandRecord; actionIndex: number; opponentCards?: PracticeOpponentCards }): { config: SimConfig; notes: string[] } {
  const src = c.source;
  const rep = replayHand(src);
  const before = rep.actions[c.actionIndex]?.before ?? (c.actionIndex === src.actions.length ? rep.final : null);
  if (!before || rep.actions.slice(0, c.actionIndex).some((r) => r.status !== 'ok')) throw new Error('That decision is not reachable in the recorded hand');
  if (before.toAct !== src.heroSeat) throw new Error('The hero does not act at that point');
  const notes: string[] = [];
  const fallback = src.settings.defaultStack ?? 100 * src.settings.blinds.bb;
  const seats = src.seats.map((s) => {
    if (s.stack !== null) return { ...s };
    notes.push(`Seat ${s.seat}'s stack was not recorded, so it plays with ${fallback / src.settings.blinds.bb} BB.`);
    return { ...s, stack: fallback };
  });
  const opponentCards = c.opponentCards ?? 'sampled';
  const heroCards = src.holeCards[String(src.heroSeat)];
  const knownHole = opponentCards === 'shown' ? src.holeCards : heroCards ? { [String(src.heroSeat)]: heroCards } : {};
  if (!heroCards?.every((card) => card !== null)) notes.push("Any unrecorded hero cards were dealt at random.");
  if (opponentCards === 'sampled' && Object.entries(src.holeCards).some(([seat, cards]) => Number(seat) !== src.heroSeat && cards.some((card) => card !== null))) {
    notes.push("The opponents' recorded cards were set aside. Each opponent's cards were drawn again from its assumed range.");
  }
  const dealt = boardCardsForStreet(before.phase);
  const knownBoard = Array.from({ length: dealt }, (_, index) => src.board[index] ?? null);
  if (knownBoard.includes(null)) notes.push('Board cards that were not recorded were dealt at random.');
  const types = typesFor(seats, src.heroSeat, { ...c, types: { ...Object.fromEntries(seats.map((s) => [String(s.seat), s.type])), ...c.types } });
  return {
    notes,
    config: {
      id: c.id, label: `Practice: ${src.label || 'logged hand'}`, settings: src.settings, buttonSeat: src.buttonSeat, heroSeat: src.heroSeat, seats,
      vacantPositions: src.vacantPositions,
      start: { kind: 'hand', sourceHandId: src.id, sourceActionIndex: c.actionIndex, opponentCards }, prior: src.actions.slice(0, c.actionIndex),
      knownHole, knownBoard, types, profiles: c.profiles, seed: c.seed,
    },
  };
}

export const OPPONENT_LABEL: Record<OpponentType, string> = { regular: 'Regular', unknown: 'Unknown', rookie: 'Rookie', maniac: 'Maniac' };
