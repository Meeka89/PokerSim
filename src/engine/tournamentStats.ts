/**
 * Tournament results and decision quality over time: buy-ins, prizes and ROI, where the player finished in the field,
 * and how often their preflop and postflop decisions agreed with the app's references.
 */
import { heroEntered, type TournamentSummary } from './tournament.ts';
import type { HandAction, PracticeDecisionReview } from './types.ts';

/** The parts of a saved tournament hand the stats read. */
export interface StatsHand {
  tournamentId: string;
  heroSeat: number;
  actions: HandAction[];
  decisionReviews?: PracticeDecisionReview[];
  /** When the hand was dealt (ISO). */
  createdAt?: string;
}

export interface DecisionTally { graded: number; agreed: number }

export interface EventStats {
  id: string;
  name: string;
  /** When the event started (ISO). */
  createdAt: string;
  /** When the hero's finish was recorded (ISO); null while the hero is still playing. */
  finishedAt: string | null;
  buyIn: number;
  entries: number;
  finished: boolean;
  /** Prize in cents for a finished event; null while it runs. */
  prize: number | null;
  place: number | null;
  tied: number;
  /** Share of the other entries finished ahead of, 0–100: first is 100, last is 0. Ties take the middle of their places. */
  beatField: number | null;
  cashed: boolean | null;
  preflop: DecisionTally;
  postflop: DecisionTally;
}

/** Reads a signed estimate such as "+≈9.02 BB before rake", "≈-1.15 BB" or "-$3.76". */
function signedEstimate(value: string): number | null {
  const parsed = Number.parseFloat(value.replace(/[≈$,\s]/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Whether a postflop call or fold agreed with the modeled estimate of calling instead of folding. Payout EV decides
 * when the review has it (tournament all-ins with locked payouts); otherwise chip EV does. A call agrees when calling
 * is worth at least as much as folding. Other decisions, and reviews without an estimate, are not graded.
 */
export function postflopAgreement(review: PracticeDecisionReview, action: HandAction | undefined): boolean | null {
  if (review.kind !== 'postflop' || !action || (action.type !== 'call' && action.type !== 'fold')) return null;
  const fact = (label: string) => review.facts?.find((entry) => entry.label === label)?.value;
  const icm = fact('ICM call EV vs fold');
  const estimate = icm !== undefined ? signedEstimate(icm) : (() => {
    const chip = fact('Modeled call EV vs fold');
    return chip === undefined ? null : signedEstimate(chip);
  })();
  if (estimate === null) return null;
  return action.type === 'call' ? estimate >= 0 : estimate < 0;
}

function tally(hands: StatsHand[]) {
  const preflop: DecisionTally = { graded: 0, agreed: 0 };
  const postflop: DecisionTally = { graded: 0, agreed: 0 };
  for (const hand of hands) {
    for (const review of hand.decisionReviews ?? []) {
      const action = hand.actions[review.actionIndex];
      if (!action || action.seat !== hand.heroSeat) continue;
      if (review.kind === 'chart' && review.frequency !== null) {
        preflop.graded++;
        if (review.frequency > 0) preflop.agreed++;
      }
      const agreed = postflopAgreement(review, action);
      if (agreed !== null) {
        postflop.graded++;
        if (agreed) postflop.agreed++;
      }
    }
  }
  return { preflop, postflop };
}

/**
 * One row per event the hero entered, with the decisions from the player's own hands in it. Events watched without
 * registering cost nothing and are left out, as in the bankroll.
 */
export function eventStats(events: TournamentSummary[], hands: StatsHand[]): EventStats[] {
  const byEvent = new Map<string, StatsHand[]>();
  for (const hand of hands) byEvent.set(hand.tournamentId, [...(byEvent.get(hand.tournamentId) ?? []), hand]);
  return events.filter(heroEntered).map((event) => {
    const finish = event.finish;
    const entries = event.fieldSize;
    const middle = finish ? finish.place + (finish.tied - 1) / 2 : null;
    // Events saved before finish times were recorded use the hero's last hand, which is when they busted or won.
    const lastHand = (byEvent.get(event.id) ?? []).reduce<string | null>((latest, hand) =>
      hand.createdAt && (!latest || hand.createdAt > latest) ? hand.createdAt : latest, null);
    return {
      id: event.id, name: event.name, createdAt: event.createdAt, finishedAt: finish ? event.finishedAt ?? lastHand ?? event.createdAt : null,
      buyIn: event.buyIn, entries,
      finished: !!finish, prize: finish?.prize ?? null, place: finish?.place ?? null, tied: finish?.tied ?? 1,
      beatField: middle === null ? null : entries > 1 ? 100 * (entries - middle) / (entries - 1) : 100,
      cashed: finish ? finish.prize > 0 : null,
      ...tally(byEvent.get(event.id) ?? []),
    };
  });
}

/* ---------------- Grouping by date ---------------- */

export type Period = 'day' | 'week' | 'month';

/** The local calendar period an event belongs to; weeks start on Monday. */
export function periodOf(date: Date, period: Period): { key: string; label: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (period === 'month') {
    return { key: `${date.getFullYear()}-${pad(date.getMonth() + 1)}`,
      label: date.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) };
  }
  if (period === 'week') {
    const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate() - ((date.getDay() + 6) % 7));
    return { key: ymd(monday), label: `Week of ${monday.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` };
  }
  return { key: ymd(date), label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) };
}

export interface PeriodStats {
  key: string;
  label: string;
  events: number;
  finished: number;
  /** All buy-ins paid in the period, finished or not, in cents. */
  buyIns: number;
  /** Prizes from events finished in the period, in cents. */
  prizes: number;
  /** Profit and ROI use the events that finished. */
  profit: number;
  roi: number | null;
  /** Running totals over every finished event up to the end of the period. */
  cumulativeProfit: number;
  cumulativeRoi: number | null;
  beatField: number | null;
  cashRate: number | null;
  preflop: DecisionTally & { rate: number | null };
  postflop: DecisionTally & { rate: number | null };
}

const rate = ({ graded, agreed }: DecisionTally) => graded ? 100 * agreed / graded : null;
const average = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

/**
 * Totals per period in date order, with running profit and ROI. Buy-ins and decisions belong to the period the event
 * started in; prizes, profit, ROI and placement to the period the hero finished in.
 */
export function groupStats(rows: EventStats[], period: Period): PeriodStats[] {
  const groups = new Map<string, { label: string; rows: EventStats[]; finished: EventStats[] }>();
  const groupFor = (date: string) => {
    const { key, label } = periodOf(new Date(date), period);
    const group = groups.get(key) ?? { label, rows: [], finished: [] };
    groups.set(key, group);
    return group;
  };
  for (const row of [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    groupFor(row.createdAt).rows.push(row);
    if (row.finished) groupFor(row.finishedAt ?? row.createdAt).finished.push(row);
  }
  let spentFinished = 0;
  let won = 0;
  return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([key, { label, rows: inPeriod, finished }]) => {
    const finishedBuyIns = finished.reduce((sum, row) => sum + row.buyIn, 0);
    const prizes = finished.reduce((sum, row) => sum + (row.prize ?? 0), 0);
    spentFinished += finishedBuyIns;
    won += prizes;
    const sum = (pick: (row: EventStats) => DecisionTally) =>
      inPeriod.reduce((total, row) => ({ graded: total.graded + pick(row).graded, agreed: total.agreed + pick(row).agreed }), { graded: 0, agreed: 0 });
    const preflop = sum((row) => row.preflop);
    const postflop = sum((row) => row.postflop);
    return {
      key, label, events: inPeriod.length, finished: finished.length,
      buyIns: inPeriod.reduce((total, row) => total + row.buyIn, 0), prizes,
      profit: prizes - finishedBuyIns, roi: finishedBuyIns ? 100 * (prizes - finishedBuyIns) / finishedBuyIns : null,
      cumulativeProfit: won - spentFinished, cumulativeRoi: spentFinished ? 100 * (won - spentFinished) / spentFinished : null,
      beatField: average(finished.flatMap((row) => row.beatField === null ? [] : [row.beatField])),
      cashRate: finished.length ? 100 * finished.filter((row) => row.cashed).length / finished.length : null,
      preflop: { ...preflop, rate: rate(preflop) }, postflop: { ...postflop, rate: rate(postflop) },
    };
  });
}

/** Totals for the whole selection, for the summary line. */
export function overallStats(rows: EventStats[]) {
  const finished = rows.filter((row) => row.finished);
  const spent = finished.reduce((sum, row) => sum + row.buyIn, 0);
  const prizes = finished.reduce((sum, row) => sum + (row.prize ?? 0), 0);
  const total = (pick: (row: EventStats) => DecisionTally) =>
    rows.reduce((sum, row) => ({ graded: sum.graded + pick(row).graded, agreed: sum.agreed + pick(row).agreed }), { graded: 0, agreed: 0 });
  const preflop = total((row) => row.preflop);
  const postflop = total((row) => row.postflop);
  return {
    events: rows.length, finished: finished.length, buyIns: rows.reduce((sum, row) => sum + row.buyIn, 0),
    profit: prizes - spent, roi: spent ? 100 * (prizes - spent) / spent : null,
    cashRate: finished.length ? 100 * finished.filter((row) => row.cashed).length / finished.length : null,
    beatField: average(finished.flatMap((row) => row.beatField === null ? [] : [row.beatField])),
    preflop: { ...preflop, rate: rate(preflop) }, postflop: { ...postflop, rate: rate(postflop) },
  };
}
