import type { Chart, ChartSpot } from './charts.ts';
import { makeStudyChart } from './lowStakesCharts.ts';
import { remainingCalls } from './range.ts';
import { SEVEN_MAX_35_BTN_BB_PLAY, SEVEN_MAX_35_RESHOVE, SEVEN_MAX_35_SB_OPEN_SHOVE,
  SEVEN_MAX_DEEP_DEFENSE, SEVEN_MAX_DEEP_DEPTHS, SEVEN_MAX_DEEP_OPENS, type SevenMaxDeepDepth } from './sevenMaxDeepTournamentRanges.ts';
import { SEVEN_MAX_SB_PLAY } from './sevenMaxTournamentRanges.ts';
import { UNITS_PER_BB } from './types.ts';

const NOTE = 'Equal-stack 7-max chip EV. Opening ranges and sizes are informed by Exploit It’s seven-handed 50 and 100 BB studies. The defense and 4-bet ranges use rounded study sizes, checked against seven-handed benchmarks and PokerData’s 1 BB big-blind-ante study. LJ acts second.';
const NOTE_35 = 'Equal-stack 35 BB seven-handed chip EV study. Mixed frequencies and fixed sizes are informed by Exploit It’s 30 and 40 BB seven-handed solutions and PokerData’s big-blind-ante benchmarks. Selected blind reshoves bridge the two published depths. LJ acts second.';
const SINGLE_OPEN = 'Assumes a single open raise and folds so far. Overcalls and squeezes change the decision.';
const SB_PLAY_35 = `${SEVEN_MAX_SB_PLAY}, 32s, J3o, T4o:75, 93o:25, 83o:50, 73o:50, 62o:25, 42o:25`;
const units = (bb: number) => Math.round(bb * UNITS_PER_BB);
type Move = { size?: number; hands: string };

const VS_THREE_BET = {
  UTG: {
    continue: '77+, ATs+, A5s-A4s:50, AJo:50, AQo+, KTs+, QTs+, JTs, T9s:50, KQo:50',
    inPosition: '66:50, A9s-A7s:50, K9s:50, J9s:50, T9s:75, 98s:50',
    raise50: 'QQ+, AKs, AKo:75, A5s:50, A4s:25',
    raise100: 'KK+, QQ:50, AKs, AKo:50, A5s:50, A4s:25',
  },
  LJ: {
    continue: '66+, ATs+, A9s-A8s:50, A5s-A4s:50, AJo:50, AQo+, KTs+, QTs+, JTs, T9s:50, 98s:50, KQo:50',
    inPosition: '55:50, A7s-A6s:50, K9s:75, Q9s:50, J9s:75, T9s, 98s:75, 87s:50',
    raise50: 'QQ+, AKs, AKo:75, JJ:25, A5s:50, A4s:25',
    raise100: 'KK+, QQ:50, AKs, AKo:50, A5s:50, A4s:25',
  },
  HJ: {
    continue: '66+, A9s+, A8s-A7s:50, A5s-A4s:50, AJo+, ATo:50, KTs+, K9s:50, KQo, QTs+, Q9s:50, J9s+, T9s, 98s:75, 87s:50',
    inPosition: '55:75, 44:50, A6s-A3s:50, K9s, K8s:50, Q9s, T8s:50, 98s, 87s:75, 76s:50, KJo:50',
    raise50: 'QQ+, JJ:50, AKs, AKo:75, AQs:25, A5s:50, A4s:25',
    raise100: 'KK+, QQ:75, JJ:25, AKs, AKo:50, A5s:50, A4s:25',
  },
  CO: {
    continue: '55+, 44:50, A8s+, A7s-A6s:50, A5s-A2s:75, ATo+, K9s+, K8s:50, KJo+, Q9s+, Q8s:50, QJo, J9s+, T8s+, 97s+, 87s, 76s:50, 65s:50',
    inPosition: '44:75, 33-22:50, A7s-A6s:75, K8s, K7s:50, Q8s:75, J8s:75, 86s:50, 76s, 65s:75, 54s:50, KTo:50, QTo:50, JTo:75',
    raise50: 'QQ+, JJ:50, TT:25, AKs, AKo, AQs:50, AQo:25, A5s-A4s:50, KQs:25',
    raise100: 'KK+, QQ:75, JJ:25, AKs, AKo:75, AQs:25, A5s-A3s:50, KQs:25',
  },
  BTN: {
    continue: '44+, 33-22:50, A2s+, A9o+, A8o-A5o:50, K6s+, K5s-K2s:50, KTo+, K9o:50, Q7s+, Q6s-Q5s:50, QTo+, J7s+, JTo, J9o:50, T7s+, T9o:50, 96s+, 86s+, 75s+, 65s, 54s:75',
    inPosition: '',
    raise50: 'QQ+, JJ:75, TT:25, AKs, AKo, AQs:50, AQo:50, A5s-A3s:50, KQs:50, KJs:25',
    raise100: 'QQ+, JJ:50, AKs, AKo:75, AQs:25, AQo:25, A5s-A3s:50, KQs:25, KJs:25',
  },
  SB: {
    continue: '55+, 44-22:50, A2s+, ATo+, A9o-A8o:50, K8s+, K7s-K6s:50, KTo+, Q8s+, Q7s:50, QTo+, J8s+, JTo, T8s+, 97s+, 87s, 76s:75, 65s:50, 54s:50',
    inPosition: '',
    raise50: 'QQ+, JJ:75, TT:25, AKs, AKo, AQs:75, AQo:50, A5s-A3s:50, KQs:50',
    raise100: 'QQ+, JJ:50, AKs, AKo:75, AQs:50, AQo:25, A5s-A3s:50, KQs:25',
  },
};

const BLIND_LIMP = {
  50: {
    raiseTo: 3,
    raise: '66+, 55-22:50, A2s+, A2o+, K5s+, K4s-K2s:50, K5o+, K4o-K2o:50, Q6s+, Q5s-Q2s:50, Q8o+, Q7o-Q5o:50, J7s+, J6s-J3s:50, J9o+, J8o-J6o:50, T7s+, T6s-T4s:50, T9o, T8o-T7o:50, 96s+, 95s:50, 98o, 97o:50, 86s+, 85s:50, 87o:50, 75s+, 76o:50, 65s, 64s:50, 54s, 53s:50, 43s:50, 94o:50, 83o:50, 72o:50',
    reraiseTo: 10,
    reraise: 'QQ+, JJ:50, AKs, AKo:75, AQs:50, A5s-A4s:50, KQs:25, 76s:25',
  },
  100: {
    raiseTo: 3.1,
    raise: '55+, 44-22:75, A2s+, A2o+, K3s+, K2s:50, K4o+, K3o-K2o:75, Q5s+, Q4s-Q2s:50, Q7o+, Q6o-Q5o:50, J6s+, J5s-J3s:50, J8o+, J7o-J6o:50, T6s+, T5s-T4s:50, T8o+, T7o:50, 95s+, 98o-97o, 96o:50, 85s+, 87o, 86o:50, 75s+, 76o:50, 65s, 64s:75, 54s, 53s:75, 43s:75, 94o:50, 83o:50, 72o:50',
    reraiseTo: 11,
    reraise: 'KK+, QQ:75, JJ:25, AKs, AKo:50, AQs:50, A5s-A3s:50, KQs:25, KJs:25, 76s:25, 65s:25',
  },
};
const SB_ISO_CONTINUE = '22+, A2s+, A2o+, K2s+, K7o+, K6o-K5o:50, Q4s+, Q3s-Q2s:50, Q8o+, Q7o:50, J6s+, J5s-J4s:50, J9o+, J8o:50, T6s+, T8o+, T7o:50, 96s+, 98o, 97o:50, 85s+, 87o, 86o:50, 74s+, 76o:50, 64s+, 65o:50, 54s, 53s:50, 43s:50';

function threeBetSize35(opener: string, defender: string): number {
  if (opener === 'SB') return 8.5;
  if (defender === 'BB') return opener === 'BTN' ? 8.25 : 8;
  if (defender === 'SB') return opener === 'BTN' ? 7 : 7.5;
  return opener === 'CO' ? 6 : 5.5;
}

export function sevenMaxDeepTournamentCharts(now: string, depths: readonly SevenMaxDeepDepth[] = SEVEN_MAX_DEEP_DEPTHS): Chart[] {
  return depths.flatMap((depth) => {
    const is35 = depth === 35;
    const add = (key: string, name: string, spot: Partial<ChartSpot> & Pick<ChartSpot, 'heroPosition'>, moves: Move[], note = '') =>
      makeStudyChart('tournament', depth, `7-max ${depth} BB · ${name}`, `7max-${depth}-${key.toLowerCase()}`,
        { tableSize: 7, ...spot }, moves, now, [is35 ? NOTE_35 : NOTE, note].filter(Boolean).join(' '));
    const openSizes = new Map(SEVEN_MAX_DEEP_OPENS[depth].map(([seat, size]) => [seat, size]));
    const openings = SEVEN_MAX_DEEP_OPENS[depth].map(([heroPosition, size, hands]) => {
      const isSB = heroPosition === 'SB';
      const jam = is35 && isSB ? SEVEN_MAX_35_SB_OPEN_SHOVE : '';
      const small = jam ? remainingCalls(hands, jam) : hands;
      return add(`${heroPosition}-open`, `${heroPosition} first in`, { heroPosition }, [
        { hands: isSB ? remainingCalls(is35 ? SB_PLAY_35 : SEVEN_MAX_SB_PLAY, small, jam) : '' },
        { size, hands: small }, { size: depth, hands: jam },
      ]);
    });
    const pairs = SEVEN_MAX_DEEP_DEFENSE.flatMap(([opener, defender, sizes, raises, continueRange, deep]) => {
      const openTo = units(openSizes.get(opener)!);
      const threeBet = is35 ? threeBetSize35(opener, defender) : sizes[depth === 50 ? 0 : 1];
      const jam = is35 ? SEVEN_MAX_35_RESHOVE[`${opener}-${defender}`] ?? '' : '';
      const raise = jam ? remainingCalls(raises, jam) : depth === 100 ? deep?.threeBet ?? raises : raises;
      const defend = is35 && opener === 'BTN' && defender === 'BB' ? SEVEN_MAX_35_BTN_BB_PLAY
        : depth === 100 ? deep?.continueRange ?? continueRange : continueRange;
      const openerHasPosition = opener !== 'SB' && (defender === 'SB' || defender === 'BB');
      const fourBetMultiplier = is35 ? openerHasPosition ? 2.1 : 2.2 : openerHasPosition ? 2.2 : depth === 50 ? 2.35 : 2.55;
      const fourBet = Math.round(threeBet * fourBetMultiplier * 2) / 2;
      const reply = VS_THREE_BET[opener];
      const reraises = depth === 100 ? reply.raise100 : reply.raise50;
      const continues = openerHasPosition && reply.inPosition ? `${reply.continue}, ${reply.inPosition}` : reply.continue;
      const shoveTo = defender === 'BB' ? depth - 1 : depth;
      const vsThreeBet = { heroPosition: opener, villainPosition: defender, scenario: 'vs-3bet' as const, openTo };
      const response = [
        add(`${defender}-vs-${opener}`, `${defender} vs ${opener} open`,
          { heroPosition: defender, villainPosition: opener, scenario: 'vs-open', openTo },
          [{ hands: remainingCalls(defend, raise, jam) }, { size: threeBet, hands: raise }, { size: shoveTo, hands: jam }], SINGLE_OPEN),
        add(`${opener}-vs-${defender}-3bet`, `${opener} vs ${defender} 3-bet`,
          { ...vsThreeBet, threeBetTo: units(threeBet) },
          [{ hands: remainingCalls(continues, reraises) }, { size: fourBet, hands: reraises }]),
      ];
      if (jam) response.push(add(`${opener}-vs-${defender}-3bet-jam`, `${opener} vs ${defender} 3-bet shove`,
        { ...vsThreeBet, threeBetTo: units(shoveTo) }, []));
      return response;
    });
    const limp = is35 ? { ...BLIND_LIMP[50], reraiseTo: 9 } : BLIND_LIMP[depth];
    const openJamResponses = is35 ? [
      add('bb-vs-sb-jam', 'BB vs SB open shove', { heroPosition: 'BB', villainPosition: 'SB', scenario: 'vs-open', openTo: units(depth) }, []),
    ] : [];
    return [
      ...openings, ...pairs, ...openJamResponses,
      add('bb-vs-sb-limp', 'BB vs SB limp', { heroPosition: 'BB', villainPosition: 'SB', scenario: 'vs-limp' },
        [{ size: limp.raiseTo, hands: limp.raise }]),
      add('sb-vs-bb-iso', 'SB vs BB isolation raise',
        { heroPosition: 'SB', villainPosition: 'BB', scenario: 'vs-iso', threeBetTo: units(limp.raiseTo) },
        [{ hands: remainingCalls(SB_ISO_CONTINUE, limp.reraise) }, { size: limp.reraiseTo, hands: limp.reraise }]),
    ];
  });
}

const SIX_MAX_NOTE = 'Six-handed copy of the seven-handed line. Each seat uses the 7-max chart for the seat with the same players still to act, so 6-max UTG plays the 7-max LJ ranges and nothing here copies 7-max UTG. The extra folded seat’s card removal is ignored.';
const CORE_LINES = new Set<ChartSpot['scenario']>(['open', 'vs-open', 'vs-3bet']);
const toSixMax = (position: string | null) => position === 'LJ' ? 'UTG' : position;

/**
 * Six-handed tournament opens, defenses and 3-bet replies at the deep 7-max depths. A six-handed table is the
 * seven-handed table without its first seat, so every chart is the seven-handed one for the seat with the same players
 * behind. The blind-versus-blind limp lines come from sixMaxBlindLimpCharts.
 */
export function sixMaxDeepTournamentCharts(sevenMax: Chart[]): Chart[] {
  return sevenMax.filter(({ spot }) => spot.gameType === 'tournament' && spot.tableSize === 7 && CORE_LINES.has(spot.scenario) &&
    spot.heroPosition !== 'UTG' && spot.villainPosition !== 'UTG')
    .map((chart) => ({
      ...chart,
      id: chart.id.replace('7max', '6max').replace(/\blj\b/g, 'utg'),
      name: chart.name.replace('7-max', '6-max').replace(/\bLJ\b/g, 'UTG'),
      spot: { ...chart.spot, tableSize: 6, heroPosition: toSixMax(chart.spot.heroPosition)!, villainPosition: toSixMax(chart.spot.villainPosition) },
      provenance: { ...chart.provenance, note: `${chart.provenance.note.replace(' LJ acts second.', '')} ${SIX_MAX_NOTE}` },
    }));
}
