/**
 * Separates the quality of a decision from how the hand turned out. The verdict comes only from the decision's review,
 * which uses what the hero knew at the time; the result is reported next to it, never mixed into it.
 */
import { practiceDeparture } from './practiceReview.ts';
import { postflopAgreement } from './tournamentStats.ts';
import type { HandAction, PracticeDecisionReview } from './types.ts';

export type DecisionQuality = 'supported' | 'departure' | 'sizing' | 'ungraded';

/**
 * Preflop: the chart's frequency for the action. Postflop: a call or fold against the modeled call EV (payout EV when
 * the review has it). Anything else, including a review with missing inputs, has no verdict.
 */
export function decisionQuality(review: PracticeDecisionReview, action: HandAction | undefined): DecisionQuality {
  if (review.kind === 'postflop') {
    const agreed = postflopAgreement(review, action);
    return agreed === null ? 'ungraded' : agreed ? 'supported' : 'departure';
  }
  if (review.kind === 'uncovered' || review.street !== 'preflop' || review.frequency === null) return 'ungraded';
  if (review.frequency > 0) return 'supported';
  return practiceDeparture(review) === 'sizing' ? 'sizing' : 'departure';
}

export interface DecisionAndResult {
  quality: DecisionQuality;
  title: string;
  detail: string;
  tone: 'ok' | 'warning' | 'error' | 'decision';
}

const QUALITY_TITLE: Record<'chart' | 'estimate', Record<DecisionQuality, string>> = {
  chart: { supported: 'Supported decision', departure: 'Departure from the chart', sizing: 'Sizing departure', ungraded: 'No verdict on the decision' },
  estimate: { supported: 'Supported by the estimate', departure: 'Departs from the estimate', sizing: 'Sizing departure', ungraded: 'No verdict on the decision' },
};

/**
 * Pairs the verdict with the hero's net result in the hand (null when the hand did not finish or was not recorded).
 * Postflop verdicts come from a modeled estimate under an assumed opponent, so they are worded as the estimate's.
 */
export function decisionAndResult(quality: DecisionQuality, heroNet: number | null, kind?: PracticeDecisionReview['kind']): DecisionAndResult {
  const basis = kind === 'postflop' ? 'estimate' : 'chart';
  const source = basis === 'estimate' ? 'The modeled call EV, under the assumed opponent,' : 'The chart';
  const result = heroNet === null ? '' : heroNet < 0 ? ', losing result' : heroNet > 0 ? ', winning result' : ', break-even result';
  const title = `${QUALITY_TITLE[basis][quality]}${result}`;
  const lost = heroNet !== null && heroNet < 0;
  const won = heroNet !== null && heroNet > 0;
  let detail: string;
  if (quality === 'supported') {
    detail = lost
      ? `${source} supports this choice with what you knew then. The loss came from what the opponent held or the cards that followed, not from this decision.`
      : `${source} supports this choice with what you knew then.`;
  } else if (quality === 'departure') {
    detail = won
      ? `The hand won, but ${source[0].toLowerCase()}${source.slice(1)} prefers another action here. The win does not make the choice right.`
      : `${source} prefers another action here. Some of the loss may still be luck, so study the choice, not the result.`;
  } else if (quality === 'sizing') {
    detail = 'The chart takes this action at a different size. The result does not show whether the size mattered.';
  } else {
    detail = 'No chart or opponent estimate covers this decision with the recorded information, so the result says nothing about the decision either way.';
  }
  const tone = quality === 'supported' ? 'ok' : quality === 'departure' ? 'error' : quality === 'sizing' ? 'warning' : 'decision';
  return { quality, title, detail, tone };
}
