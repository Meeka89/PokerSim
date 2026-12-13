/**
 * Extracts the hero's preflop decisions from logged hands as observed-play
 * evidence. Each decision is classified into a chart spot or marked
 * uncovered with the reason.
 */
import { coveringRaise, isMultiwayLine, namedTableSize, type ChosenAction, type Scenario, type SpotQuery } from './charts.ts';
import { isCard } from './cards.ts';
import { cardsToClass, type HandClass } from './range.ts';
import { replayHand, type Replay, type TableState } from './replay.ts';
import { UNITS_PER_BB, type HandAction, type HandRecord, type HandOrigin, type Units } from './types.ts';

export interface PreflopDecision {
  handId: string;
  handLabel: string;
  playedAt: string | null;
  origin: HandOrigin['kind'];
  actionIndex: number;
  isDecisionPoint: boolean;
  gameType: 'cash' | 'tournament';
  tableSize: number;
  heroPosition: string;
  /** Null when the hero's cards were not recorded. */
  handClass: HandClass | null;
  /** The chart key this decision belongs to, or null when it isn't a charted situation. */
  spot: SpotQuery | null;
  /** Plain description of what the hero faced. */
  situation: string;
  depth: Units | null;
  action: ChosenAction;
}

interface Classified {
  scenario: Scenario | null;
  villainSeat: number | null;
  openTo: Units | null;
  threeBetTo: Units | null;
  reason: string | null;
  /** Limpers or callers already in on a multiway line. */
  others?: number;
}

function classify(prior: HandAction[], hero: number, blindBattle: boolean): Classified {
  const none = (reason: string): Classified => ({ scenario: null, villainSeat: null, openTo: null, threeBetTo: null, reason });
  const firstRaise = prior.findIndex((a) => a.type === 'raise');
  const raises = prior.filter((a) => a.type === 'raise');
  const heroPrior = prior.filter((a) => a.seat === hero);
  const limps = prior.slice(0, firstRaise < 0 ? prior.length : firstRaise).filter((a) => a.type === 'call');
  const callsAfter = (from: number) => prior.slice(from + 1).filter((a) => a.type === 'call' && a.seat !== hero).length;

  if (blindBattle) {
    const line = prior.filter((a) => a.type !== 'fold');
    if (line.length === 1 && line[0].type === 'call' && line[0].seat !== hero) {
      return { scenario: 'vs-limp', villainSeat: line[0].seat, openTo: null, threeBetTo: null, reason: null };
    }
    if (line.length === 2 && line[0].type === 'call' && line[0].seat === hero && line[1].seat !== hero && line[1].type === 'raise') {
      return { scenario: 'vs-iso', villainSeat: line[1].seat, openTo: null, threeBetTo: line[1].to ?? null, reason: null };
    }
  }
  if (heroPrior.length === 0) {
    if (raises.length === 0) {
      return limps.length ? { scenario: 'vs-limpers', villainSeat: null, openTo: null, threeBetTo: null, reason: null, others: limps.length }
        : { scenario: 'open', villainSeat: null, openTo: null, threeBetTo: null, reason: null };
    }
    if (raises.length === 1) {
      const callers = callsAfter(firstRaise);
      if (limps.length) {
        return { scenario: 'vs-raise-limpers', villainSeat: raises[0].seat, openTo: raises[0].to ?? null, threeBetTo: null, reason: null, others: limps.length + callers };
      }
      if (callers) return { scenario: 'vs-open-callers', villainSeat: raises[0].seat, openTo: raises[0].to ?? null, threeBetTo: null, reason: null, others: callers };
      return { scenario: 'vs-open', villainSeat: raises[0].seat, openTo: raises[0].to ?? null, threeBetTo: null, reason: null };
    }
    if (raises.length === 2 && !limps.length && prior.every((a) => a.type !== 'call')) {
      return { scenario: 'vs-cold-3bet', villainSeat: raises[1].seat, openTo: raises[0].to ?? null, threeBetTo: raises[1].to ?? null, reason: null };
    }
    return none(raises.length === 2 ? 'Facing a 3-bet with limpers or callers before acting' : 'Facing a 4-bet or more before acting');
  }
  if (heroPrior.length === 1 && heroPrior[0].type === 'raise' && raises.length === 2 && raises[0].seat === hero && !limps.length) {
    if (callsAfter(firstRaise) > 0) return none('Multiway 3-bet pot');
    return { scenario: 'vs-3bet', villainSeat: raises[1].seat, openTo: raises[0].to ?? null, threeBetTo: raises[1].to ?? null, reason: null };
  }
  if (heroPrior.some((a) => a.type === 'call') && raises.length) return none('Facing a raise after limping');
  return none('A later preflop decision (facing a 4-bet or more)');
}

/** Uses public actions and stacks at the decision, for both reviews and simulated seats. */
export function preflopContext(hand: HandRecord, positions: Replay['positions'], state: TableState, seat: number, prior: HandAction[]) {
  const live = state.seats.filter((s) => !s.folded);
  const blindBattle = live.length === 2 && live.every((s) => ['BTN/SB', 'SB', 'BB'].includes(s.position));
  const c = classify(prior, seat, blindBattle);
  const start = (s: number) => hand.seats.find((entry) => entry.seat === s)?.stack ?? null;
  const heroStack = start(seat);
  let depth: Units | null = null;
  if (c.scenario === 'open' || c.scenario === 'vs-limpers') {
    const others = state.seats.filter((s) => s.seat !== seat && !s.folded).map((s) => start(s.seat));
    depth = heroStack === null || others.some((x) => x === null) ? null : Math.min(heroStack, Math.max(0, ...(others as number[])));
  } else if (c.villainSeat !== null) {
    const v = start(c.villainSeat);
    depth = heroStack === null || v === null ? null : Math.min(heroStack, v);
  }
  const heroPosition = positions[seat];
  const villainPosition = c.villainSeat === null ? null : positions[c.villainSeat];
  const blinds = hand.settings.blinds;
  const normalized = (amount: Units) => amount * UNITS_PER_BB / blinds.bb;
  // A raise the hero cannot fully match is the chart's effective-stack shove; the excess goes back to the raiser.
  const faced = c.threeBetTo ?? c.openTo;
  const heroState = state.seats.find((s) => s.seat === seat);
  const villainState = c.villainSeat === null ? undefined : state.seats.find((s) => s.seat === c.villainSeat);
  const covering = faced !== null && depth !== null && heroState?.stack != null && hand.settings.tableSize !== 2
    // Multiway charts define their shove as a raise of the whole effective depth, so they keep that threshold.
    ? coveringRaise(faced, depth, isMultiwayLine(c.scenario!) ? depth : heroState.stack + heroState.street, villainState?.ante ?? 0) : null;
  const chartFaced = covering?.faced ?? faced;
  const chartOpen = c.openTo === null ? null : normalized(c.threeBetTo === null ? chartFaced! : c.openTo);
  const chartThreeBet = c.threeBetTo === null ? null : normalized(chartFaced!);
  const covered = covering && faced !== null && covering.faced !== faced
    ? { faced: normalized(faced), chart: normalized(covering.faced), contested: normalized(heroState!.stack! + heroState!.street) } : null;
  const chartDepth = depth === null ? null : normalized(depth);
  const chartBlinds = { ...blinds, bb: UNITS_PER_BB, sb: normalized(blinds.sb), ante: normalized(blinds.ante) };
  const forcedAllIn = live.some((player) => player.allIn && !prior.some((action) => action.seat === player.seat));
  // An empty button or small blind seat keeps the full table's position names, so the charts for that size apply.
  const spot: SpotQuery | null = c.scenario && !forcedAllIn
    ? { gameType: hand.settings.game.type, tableSize: namedTableSize(hand.settings.tableSize, hand.vacantPositions), heroPosition, scenario: c.scenario, villainPosition,
      depth: chartDepth, openTo: chartOpen, threeBetTo: chartThreeBet,
      blinds: chartBlinds, ...(c.others ? { others: c.others } : {}) }
    : null;
  if (spot?.gameType === 'tournament' && spot.tableSize === 2) {
    const sb = state.seats.find((s) => s.position === 'BTN/SB');
    const bb = state.seats.find((s) => s.position === 'BB');
    if (sb?.startStack != null && bb?.startStack != null) {
      const pushDepth = Math.min(sb.startStack + bb.ante, bb.startStack);
      spot.headsUpPushDepth = normalized(pushDepth);
      const raiseTo = c.threeBetTo ?? c.openTo;
      spot.headsUpAllInFaced = raiseTo !== null && raiseTo >= pushDepth - bb.ante;
    }
  }
  if (spot && c.villainSeat !== null && (chartOpen !== null || chartThreeBet !== null)) {
    spot.allInFaced = live.find((player) => player.seat === c.villainSeat)?.allIn || covering?.allIn;
  }
  const situation = forcedAllIn ? 'A player is already all-in from forced posts'
    : describe({ ...c, openTo: c.openTo === null ? null : normalized(c.openTo), threeBetTo: c.threeBetTo === null ? null : normalized(c.threeBetTo) }, heroPosition, villainPosition);
  return { spot, heroPosition, depth: chartDepth, situation, covered };
}

/** Every valid preflop action taken by the hero in a hand. */
export function preflopDecisions(hand: HandRecord, rep: Replay = replayHand(hand)): PreflopDecision[] {
  if (rep.setupErrors.length) return [];
  const hero = hand.heroSeat;
  const cards = hand.holeCards[String(hero)];
  const handClass = cards && isCard(cards[0]) && isCard(cards[1]) && cards[0] !== cards[1] ? cardsToClass(cards[0], cards[1]) : null;
  const out: PreflopDecision[] = [];
  for (const r of rep.actions) {
    if (r.status !== 'ok' || r.street !== 'preflop' || r.action.seat !== hero || !r.before) continue;
    const prior = rep.actions.slice(0, r.index).map((x) => x.action);
    const context = preflopContext(hand, rep.positions, r.before, hero, prior);
    const a = r.action;
    const action = a.type === 'raise' ? { kind: 'raise' as const, to: r.to * UNITS_PER_BB / hand.settings.blinds.bb } : a.type === 'check' ? { kind: 'check' as const, to: null } : { kind: a.type === 'fold' ? 'fold' as const : 'call' as const, to: null };
    out.push({
      handId: hand.id,
      handLabel: hand.label,
      playedAt: hand.playedAt,
      origin: hand.origin.kind,
      actionIndex: r.index,
      isDecisionPoint: hand.decisionPoint === r.index,
      gameType: hand.settings.game.type,
      tableSize: hand.settings.tableSize,
      handClass,
      ...context,
      action,
    });
  }
  return out;
}

function describe(c: Classified, hero: string, villain: string | null): string {
  const bb = (u: Units | null) => `${(u ?? 0) / 100} BB`;
  if (c.scenario === 'open') return `${hero} first in`;
  if (c.scenario === 'vs-open') return `${hero} vs ${villain} open to ${bb(c.openTo)}`;
  if (c.scenario === 'vs-3bet') return `${hero} opened ${bb(c.openTo)}, ${villain} 3-bet to ${bb(c.threeBetTo)}`;
  if (c.scenario === 'vs-limp') return `${hero} vs ${villain} limp`;
  if (c.scenario === 'vs-iso') return `${hero} limped, ${villain} raised to ${bb(c.threeBetTo)}`;
  const count = (n: number | undefined, noun: string) => `${n ?? 0} ${noun}${(n ?? 0) === 1 ? '' : 's'}`;
  if (c.scenario === 'vs-limpers') return `${hero} vs ${count(c.others, 'limper')}`;
  if (c.scenario === 'vs-raise-limpers') return `${hero} vs ${villain} raise to ${bb(c.openTo)} over ${count(c.others, 'limper or caller')}`.replace('limper or callers', 'limpers or callers');
  if (c.scenario === 'vs-open-callers') return `${hero} vs ${villain} open to ${bb(c.openTo)} and ${count(c.others, 'caller')}`;
  if (c.scenario === 'vs-cold-3bet') return `${hero} vs a ${bb(c.openTo)} open and ${villain} 3-bet to ${bb(c.threeBetTo)}`;
  return `${hero}: ${c.reason}`;
}
