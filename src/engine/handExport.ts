import { cardLabel, isCard } from './cards.ts';
import { formatBB, stakesLabel } from './money.ts';
import { describeAction, potTotal, replayHand } from './replay.ts';
import { outcomeSummary } from './showdown.ts';
import type { HandRecord, MaybeCard } from './types.ts';
import type { TournamentHandSelection, TournamentReviewHand } from './tournamentReview.ts';

const cardsText = (cards: MaybeCard[]) => cards.map((card) => card === null || isCard(card) ? cardLabel(card) : card).join(' ') || 'unknown';

const reviewPrompt = 'Please review this no-limit Texas Hold’em hand street by street. Explain the alternatives, sizing, and any assumptions you need. Judge each decision using what was known at the time.';

export function exportHandForReview(hand: HandRecord): string {
  return `${reviewPrompt}\n\n${handHistory(hand)}`;
}

export function exportTournamentHandsForReview(name: string, selection: TournamentHandSelection, hands: TournamentReviewHand[]): string {
  const label = selection === 'won' ? 'winning' : 'losing';
  const prompt = 'Please review these simulated no-limit Hold’em tournament hands. Judge each decision using the information available at the time. Explain alternative lines and sizing and identify the most useful spots to study.';
  const records = hands.map(({ number, record }) => record ? handHistory(record) : `Hand ${number}: saved replay unavailable.`);
  return [prompt, `${name} · ${hands.length} ${label} ${hands.length === 1 ? 'hand' : 'hands'}`, ...records].join('\n\n');
}

function handHistory(hand: HandRecord): string {
  const bb = hand.settings.blinds.bb;
  const fmt = (amount: number) => formatBB(amount, bb);
  const rep = replayHand(hand, fmt);
  const positions = rep.positions;
  const seatName = (seat: number) => positions[seat] ? `${positions[seat]} (seat ${seat})` : `Seat ${seat}`;
  const lines = [
    'HAND', hand.label || 'Untitled hand', stakesLabel(hand.settings),
    `Played ${hand.playedAt ?? 'on an unknown date'} · ${hand.settings.tableSize} seats · ${hand.origin.kind}`,
    `Button ${hand.vacantPositions?.deadButton ? 'vacant' : seatName(hand.buttonSeat)} · Hero ${seatName(hand.heroSeat)}`,
  ];
  const game = hand.settings.game;
  if (game.type === 'tournament') {
    lines.push(`Tournament format ${game.format ?? 'unknown'} · level ${game.level ?? 'unknown'} · players remaining ${game.playersRemaining ?? 'unknown'}`);
  }
  if (hand.origin.kind === 'simulated') {
    const { start, seed, opponents } = hand.origin;
    if (start.kind === 'hand') lines.push(`Practice from hand ${start.sourceHandId}, action ${start.sourceActionIndex + 1}`);
    else if (start.kind === 'chart') lines.push(`Practice from chart ${start.chartId}, revision ${start.chartRevision}`);
    else if (start.kind === 'tournament') lines.push(`Tournament practice · hand ${start.handNumber}${start.tableNumber === undefined ? '' : ` · table ${start.tableNumber}`}`);
    else if (start.random) lines.push(`Random ${game.type} practice · ${start.random.opponents} opponent selection`);
    lines.push(`Deal seed ${seed} · ${opponents.map((p) => `${seatName(p.seat)} ${p.type} (rev ${p.profileRevision})`).join(', ')}`);
  }
  if (hand.origin.kind === 'practice') lines.push(`Practice from hand ${hand.origin.sourceHandId}, action ${hand.origin.sourceActionIndex + 1}`);

  lines.push('', 'STARTING STACKS AND RECORDED HOLE CARDS');
  for (const seat of hand.seats) {
    const player = seat.seat === hand.heroSeat ? 'Hero' : seat.type;
    lines.push(`${seatName(seat.seat)} ${seat.name ? `· ${seat.name} ` : ''}· ${player} · ${seat.stack === null ? 'stack unknown' : fmt(seat.stack)} · ${cardsText(hand.holeCards[String(seat.seat)] ?? [])}`);
  }
  lines.push('', 'RECORDED BOARD');
  if (hand.board.length) {
    lines.push(`Flop ${cardsText(hand.board.slice(0, 3))} · Turn ${cardsText(hand.board.slice(3, 4))} · River ${cardsText(hand.board.slice(4, 5))}`);
  } else lines.push('No board cards recorded.');
  lines.push('', 'ACTION');
  let street = '';
  for (const entry of rep.actions) {
    if (entry.street && entry.street !== street) {
      street = entry.street;
      lines.push(street.toUpperCase());
    }
    const prefix = `${entry.index + 1}.${hand.decisionPoint === entry.index ? ' [Marked hero decision]' : ''}`;
    const position = seatName(entry.action.seat);
    if (entry.status === 'ok' && entry.before) {
      const call = entry.legal?.toCall ? `, ${fmt(entry.legal.toCall)} to call` : '';
      lines.push(`${prefix} ${describeAction(position, entry.action, entry, fmt)} (pot before ${fmt(potTotal(entry.before))}${call})`);
    } else {
      const amount = entry.action.to === undefined ? '' : ` to ${fmt(entry.action.to)}`;
      lines.push(`${prefix} ${position} ${entry.action.type}${amount} · ${entry.status} (${entry.message})`);
    }
  }
  if (hand.decisionPoint === hand.actions.length) lines.push('Marked hero decision at the end of the recording.');
  if (rep.unrecordedRemainder) lines.push('The rest of the hand was not recorded.');
  const refunds = rep.frames.filter((frame) => frame.label.includes('uncalled returned')).map((frame) => frame.label);
  if (refunds.length) lines.push('', 'UNCALLED CHIPS', ...refunds);
  if (rep.outcome) {
    const net = rep.outcome.net?.[hand.heroSeat];
    lines.push('', 'RESULT', outcomeSummary(rep.outcome, rep.positions, fmt));
    if (net !== undefined) lines.push(`Hero net ${net > 0 ? '+' : ''}${fmt(net)}`);
  }
  if (hand.decisionReviews?.length) {
    lines.push('', 'PRACTICE FEEDBACK');
    for (const review of hand.decisionReviews) {
      const options = review.alternatives.map((option) => `${option.label} ${option.frequency}%`).join(', ');
      lines.push(`Action ${review.actionIndex + 1} · ${review.street} · ${review.chosen} · ${review.reference}`);
      lines.push(`Reference frequencies ${options || 'unavailable'}. ${review.explanation}`);
      if (review.facts?.length) lines.push(review.facts.map(({ label, value }) => `${label}: ${value}`).join(' · '));
      const now = review.recalculated;
      if (now) {
        lines.push(`Recalculated with corrected rules (saved grade above is kept): ${now.chosen} · ${now.frequency === null ? 'not graded' : `${now.frequency}%`} · ${now.reference}`);
        lines.push(now.explanation);
        if (now.facts?.length) lines.push(now.facts.map(({ label, value }) => `${label}: ${value}`).join(' · '));
      }
    }
  }
  const issues = [...rep.setupErrors, ...rep.issues.filter((i) => i.level === 'error' && i.actionIndex === undefined).map((i) => i.message)];
  if (issues.length) lines.push('', 'RECORDING ISSUES', ...issues);
  if (hand.notes) lines.push('', 'NOTES', hand.notes);
  return lines.join('\n');
}
