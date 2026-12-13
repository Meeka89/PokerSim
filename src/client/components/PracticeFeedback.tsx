import { practiceDeparture } from '../../engine/practiceReview.ts';
import type { PracticeDecisionReview, Street } from '../../engine/types.ts';

const streets: Street[] = ['preflop', 'flop', 'turn', 'river'];
const formatPercent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const pct = (value: number) => value > 0 && value < 0.01 ? '<0.01%' : `${formatPercent.format(value)}%`;

export function Decision({ review, recalculated = false }: { review: PracticeDecisionReview; recalculated?: boolean }) {
  const { frequency } = review;
  const sizing = practiceDeparture(review) === 'sizing';
  const status = review.kind === 'postflop' ? 'Evidence' : frequency === null ? 'Unrated' : frequency > 0 ? 'Supported' : sizing ? 'Sizing departure' : 'Action departure';
  const tone = review.kind === 'postflop' ? 'decision' : frequency === null || sizing ? 'warning' : frequency > 0 ? 'ok' : 'error';
  return (
    <div className={`alert ${tone}`}>
      <strong>{recalculated ? 'Recalculated: ' : ''}{review.chosen} · {status}{frequency === null ? '' : ` (${pct(frequency)})`}</strong>
      {review.alternatives.length > 0 && <div>{review.alternatives.map((option) => `${option.label} ${pct(option.frequency)}`).join(' · ')}</div>}
      <div className="small">{review.reference}. {review.explanation}</div>
      {!!review.facts?.length && <dl className="review-facts">
        {review.facts.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>}
      {review.recalculated && <>
        <p className="small"><strong>Saved grade above.</strong> The grading rules have since been corrected, and this decision grades differently now with the same chart revision and opponent assumptions. Accuracy totals keep the saved grade.</p>
        <Decision review={review.recalculated} recalculated />
      </>}
    </div>
  );
}

export function PracticeFeedback({ reviews, latestOnly = false }: { reviews: PracticeDecisionReview[]; latestOnly?: boolean }) {
  if (!reviews.length) return null;
  if (latestOnly) {
    const last = reviews[reviews.length - 1];
    return (
      <section className="panel" role="status">
        <h2>Last decision · {last.street}</h2>
        <Decision review={last} />
      </section>
    );
  }
  return (
    <section className="panel">
      <h2>Decision review by street</h2>
      {streets.map((street) => {
        const decisions = reviews.filter((review) => review.street === street);
        if (!decisions.length) return null;
        return (
          <section key={street}>
            <h3 className="street-heading">{street[0].toUpperCase() + street.slice(1)}</h3>
            {decisions.map((review) => <Decision key={review.actionIndex} review={review} />)}
          </section>
        );
      })}
    </section>
  );
}
