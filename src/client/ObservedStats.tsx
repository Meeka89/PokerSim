import { useState } from 'react';
import { classFrequencies, optionLabel, spotLabel, type ChartRevision } from '../engine/charts.ts';
import { formatBB } from '../engine/money.ts';
import { blindDefense, STAT_NAMES, type HandSample, type ObservedDecision, type ObservedHand, type Stat, type StatOpportunity } from '../engine/observed.ts';

export function replayDecisionHref(handId: string, actionIndex: number) {
  return `#/hand/${encodeURIComponent(handId)}?action=${actionIndex}`;
}

export function observedDate(hand: ObservedHand): string | null {
  if (hand.playedAt || hand.sample === 'real' || hand.sample === 'picked') return hand.playedAt;
  const created = new Date(hand.createdAt);
  if (Number.isNaN(created.getTime())) return null;
  return `${created.getFullYear()}-${String(created.getMonth() + 1).padStart(2, '0')}-${String(created.getDate()).padStart(2, '0')}`;
}

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const ratio = (count: number, total: number) => `${total ? percent.format(count / total) : '—'} (${count}/${total})`;
const depthText = (depth: number | null) => depth === null ? 'Unknown' : formatBB(depth);
const definitions: Record<Stat, string> = {
  vpip: 'Voluntarily put chips in preflop. Forced blinds and antes are excluded.',
  pfr: 'Raised at least once preflop.',
  threeBet: 'Reraised the first preflop raise when legally able to raise.',
  foldToThreeBet: 'Folded when facing a 3-bet after opening the pot.',
  flopCBet: 'Made the first flop bet as the last preflop aggressor when able to bet.',
};

export function ObservedStats({ rows, sample }: {
  rows: { hand: ObservedHand; opportunity: StatOpportunity }[];
  sample: HandSample;
}) {
  const [selected, setSelected] = useState<Stat | null>(null);
  const selectedRows = selected ? rows.filter(({ opportunity }) => opportunity.stat === selected) : [];
  return (
    <section className="panel" aria-labelledby="observed-stats-heading">
      <h2 id="observed-stats-heading">Action rates</h2>
      {sample === 'targeted' && <p className="muted small">Targeted practice counts actions after you take control. VPIP and PFR here describe that portion of preflop play.</p>}
      <div className="observed-stat-grid">
        {(Object.keys(STAT_NAMES) as Stat[]).map((stat) => {
          const eligible = rows.filter(({ opportunity }) => opportunity.stat === stat);
          const count = eligible.filter(({ opportunity }) => opportunity.counted).length;
          return (
            <button key={stat} type="button" className={selected === stat ? 'primary' : ''} aria-pressed={selected === stat}
              onClick={() => setSelected((previous) => previous === stat ? null : stat)}>
              <span>{STAT_NAMES[stat]}</span>
              <strong>{ratio(count, eligible.length)}</strong>
            </button>
          );
        })}
      </div>
      {selected && (
        <>
          <h3>{STAT_NAMES[selected]} opportunities</h3>
          <p className="muted small">{definitions[selected]}</p>
          {selectedRows.length === 0 ? <p>No eligible actions in this sample.</p> : (
            <div className="coverage-wrap">
              <table className="library">
                <thead><tr><th>Hand</th><th>Date</th><th>Game</th><th>Position</th><th>Depth</th><th>Recorded action</th><th>Counted</th></tr></thead>
                <tbody>{selectedRows.map(({ hand, opportunity }) => (
                  <tr key={`${hand.id}-${opportunity.actionIndex}`}>
                    <td><a href={replayDecisionHref(hand.id, opportunity.actionIndex)}>{hand.label || '(no label)'}</a></td>
                    <td>{observedDate(hand) ?? 'Unknown'}</td>
                    <td>{hand.gameType === 'cash' ? 'Cash' : 'Tournament'}</td>
                    <td>{hand.heroPosition}</td><td>{depthText(opportunity.depth)}</td>
                    <td>{opportunity.action}</td><td>{opportunity.counted ? 'Yes' : 'No'}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function BlindDefenseReport({ decisions, charts, dates }: {
  decisions: ObservedDecision[];
  charts: ChartRevision[];
  dates: Map<string, string | null>;
}) {
  const { groups, uncovered } = blindDefense(decisions, charts);
  const covered = groups.reduce((total, group) => total + group.reviews.length, 0);
  const total = covered + uncovered.length;
  return (
    <section className="panel" aria-labelledby="blind-defense-heading">
      <h2 id="blind-defense-heading">Big blind vs button opens</h2>
      {total === 0 ? <p className="muted">No recorded big-blind decisions facing a button open in this sample.</p> : (
        <>
          <p>{covered} of {total} {total === 1 ? 'decision' : 'decisions'} covered. The reference rate averages the chart’s fold frequencies for the hands you held.</p>
          {groups.map(({ reference, reviews, folds, chartFoldTotal }) => {
            const handsToDrill = [...new Set(reviews.filter(({ decision, chartFold }) => decision.action.kind === 'fold' && chartFold < 100)
              .map(({ decision }) => decision.handClass!))];
            const drill = `#/drill/${encodeURIComponent(reference.chart.id)}${handsToDrill.length ? `?mode=selected&hands=${handsToDrill.join(',')}` : ''}`;
            const delta = (folds * 100 - chartFoldTotal) / reviews.length;
            return (
              <details className="observed-report" key={reference.chart.id}>
                <summary>{spotLabel(reference.chart.spot)} · <strong>{ratio(folds, reviews.length)}</strong> folded · {percent.format(chartFoldTotal / (reviews.length * 100))} chart
                  {delta > 0 && <span className="badge badge-invalid">{number.format(delta)} percentage points above chart</span>}
                </summary>
                <p className="small">
                  <a href={`#/charts/${encodeURIComponent(reference.chart.id)}`}>Chart revision {reference.revision}</a> · {number.format(chartFoldTotal / 100)} expected folds across these decisions.
                  {' '}<a href={drill}>{handsToDrill.length ? 'Drill the hands you folded' : 'Drill this spot'}</a>
                </p>
                <p className="muted small">This comparison describes the filtered hands. A fold can be supported when the chart mixes actions.</p>
                <div className="coverage-wrap">
                  <table className="library">
                    <thead><tr><th>Hand</th><th>Date</th><th>Cards</th><th>Depth</th><th>Recorded action</th><th>Chart fold</th><th>Chart continues</th></tr></thead>
                    <tbody>{reviews.map(({ decision, chartFold }) => {
                      const mix = classFrequencies(reference.chart, decision.handClass!);
                      const continued = reference.chart.options.filter(({ kind, key }) => kind !== 'fold' && mix[key] > 0);
                      return (
                        <tr key={`${decision.handId}-${decision.actionIndex}`}>
                          <td><a href={replayDecisionHref(decision.handId, decision.actionIndex)}>{decision.handLabel || '(no label)'}</a></td>
                          <td>{dates.get(decision.handId) ?? 'Unknown'}</td><td>{decision.handClass}</td><td>{depthText(decision.depth)}</td>
                          <td>{decision.action.kind === 'raise' ? `Raise to ${formatBB(decision.action.to ?? 0)}` : decision.action.kind === 'fold' ? 'Fold' : 'Call'}</td>
                          <td>{chartFold}%</td>
                          <td>{continued.map((option) => `${optionLabel(option, reference.chart.spot)} ${mix[option.key]}%`).join(' · ') || '—'}</td>
                        </tr>
                      );
                    })}</tbody>
                  </table>
                </div>
              </details>
            );
          })}
          {uncovered.length > 0 && (
            <details className="observed-report">
              <summary>{uncovered.length} {uncovered.length === 1 ? 'decision' : 'decisions'} without a comparable reference</summary>
              <ul>{uncovered.map(({ decision, reason }) => (
                <li key={`${decision.handId}-${decision.actionIndex}`}>
                  <a href={replayDecisionHref(decision.handId, decision.actionIndex)}>{decision.handLabel || '(no label)'}</a> · {reason}
                </li>
              ))}</ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
