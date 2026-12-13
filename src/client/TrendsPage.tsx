import { useEffect, useMemo, useState } from 'react';
import type { ChartRevision } from '../engine/charts.ts';
import { formatBB } from '../engine/money.ts';
import type { ObservedHand } from '../engine/observed.ts';
import {
  addsToGap, evidenceFromHands, handClassMix, handsToDrill, MIN_DECISIONS, MIN_EXCESS, MIN_Z, spotTrends, TREND_ACTIONS, TREND_SAMPLES,
  type SpotTrend, type TrendAction, type TrendEvidence, type TrendSample, type UncoveredDecision,
} from '../engine/trends.ts';
import { api } from './api.ts';
import { replayDecisionHref } from './ObservedStats.tsx';

const SAMPLE_KEY = 'poker-practice.trend-sample';
const ACTION_LABEL: Record<TrendAction, string> = { fold: 'Fold', check: 'Check', call: 'Call', raise: 'Raise' };
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '—');
const one = (n: number) => (Math.round(n * 10) / 10).toString();

const CAVEAT: Record<TrendSample, string> = {
  'real-cash': 'Logged cash hands you marked as part of a fully recorded session, so wins, folds and losses all count. Each decision is compared with the current chart revision.',
  'real-tournament': 'Logged tournament hands you marked as part of a fully recorded session. Tournament references use chip EV and the current chart revision.',
  picked: 'Hands you logged to review, usually because they lost. A sample picked that way overstates mistakes, so no trend is flagged here; each decision is shown against the current chart revision instead. Mark a hand as part of a full session in the hand editor to count it in the session samples.',
  simulated: 'Practice hands against simulated opponents, counting only decisions you made. Each is compared with the current chart revision.',
  drill: 'Every drill decision, including archived departures. Each is judged against the chart revision you drilled.',
};

function mixText(reference: Record<TrendAction, number>): string {
  return TREND_ACTIONS.filter((a) => reference[a] > 0).map((a) => `${ACTION_LABEL[a]} ${one(reference[a])}%`).join(' · ');
}

export function TrendsPage() {
  const [hands, setHands] = useState<ObservedHand[] | null>(null);
  const [charts, setCharts] = useState<ChartRevision[]>([]);
  const [drills, setDrills] = useState<TrendEvidence[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sample, setSample] = useState<TrendSample | null>(() => {
    try {
      return sessionStorage.getItem(SAMPLE_KEY) as TrendSample | null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    Promise.all([api.observedHands(), api.listCharts(), api.drillEvidence()]).then(([h, c, d]) => {
      setHands(h);
      setCharts(c);
      setDrills(d);
    }, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const all = useMemo(() => {
    if (!hands) return null;
    const fromHands = evidenceFromHands(hands, charts);
    return { evidence: [...fromHands.evidence, ...drills], uncovered: fromHands.uncovered };
  }, [hands, charts, drills]);

  if (error) return <div className="alert error">Could not load trends: {error}</div>;
  if (!all) return <p>Loading…</p>;

  const counts = new Map(TREND_SAMPLES.map(({ id }) => [id, all.evidence.filter((e) => e.sample === id).reduce((n, e) => n + e.count, 0)]));
  const active = sample && TREND_SAMPLES.some((s) => s.id === sample) ? sample : TREND_SAMPLES.find(({ id }) => (counts.get(id) ?? 0) > 0)?.id ?? 'real-cash';
  const choose = (id: TrendSample) => {
    setSample(id);
    try {
      sessionStorage.setItem(SAMPLE_KEY, id);
    } catch {
      // Remembering the sample is a convenience only.
    }
  };
  const evidence = all.evidence.filter((e) => e.sample === active);
  const uncovered = all.uncovered.filter((u) => u.sample === active);
  const trends = spotTrends(evidence);
  const flagged = trends.filter((t) => t.findings.length > 0);
  const decisions = evidence.reduce((n, e) => n + e.count, 0);
  const dates = evidence.map((e) => e.date).filter((d): d is string => !!d).sort();

  return (
    <div className="trends">
      <div className="toolbar"><h1>Trends</h1></div>
      <p className="muted">Where your preflop fold, check, call and raise rates differ from the reference chart for the hands you held.</p>
      <div className="row wrap filter-chips" role="radiogroup" aria-label="Sample">
        {TREND_SAMPLES.map(({ id, label }) => (
          <button key={id} type="button" role="radio" aria-checked={active === id} className={active === id ? 'chip on' : 'chip'} onClick={() => choose(id)}>
            {label} <span className="muted">{counts.get(id) ?? 0}</span>
          </button>
        ))}
      </div>

      <section className="panel" aria-label="Sample">
        <div className="status-strip">
          <span><span className="strip-label">Decisions</span><strong>{decisions}</strong></span>
          <span><span className="strip-label">Spots</span><strong>{trends.length}</strong></span>
          <span><span className="strip-label">Flagged</span><strong>{flagged.length}</strong></span>
          <span><span className="strip-label">Not comparable</span><strong>{uncovered.length}</strong></span>
          <span><span className="strip-label">Dates</span>{dates.length ? `${dates[0]} – ${dates.at(-1)}` : '—'}</span>
        </div>
        <details className="compact-details">
          <summary>About this sample and how trends are flagged</summary>
          <p className="muted small">{CAVEAT[active]}</p>
          <p className="muted small">
            A trend is flagged when a spot has at least {MIN_DECISIONS} decisions and you took an action at least {MIN_EXCESS} times more or less than the
            chart&apos;s mix would, by a margin of at least {MIN_Z} standard deviations, so it is unlikely to be chance alone. Results never depend on how a hand turned out.
          </p>
          {uncovered.length > 0 && <UncoveredList uncovered={uncovered} />}
        </details>
      </section>

      {active === 'picked' ? <PickedDecisions evidence={evidence} /> : <section className="panel">
        <h2>Flagged trends</h2>
        {flagged.length === 0
          ? <p className="muted">{decisions === 0 ? 'No compared decisions in this sample yet.' : 'Nothing flagged: no spot shows a gap that chance would not easily explain.'}</p>
          : flagged.map((trend, i) => <FindingCard key={trend.key} trend={trend} open={i === 0} />)}
      </section>}

      {trends.length > 0 && (
        <details className="panel">
          <summary>All compared spots <span className="muted">· {trends.length}</span></summary>
          <div className="coverage-wrap">
            <table className="library">
              <thead><tr><th>Spot</th><th>Decisions</th>{TREND_ACTIONS.map((a) => <th key={a}>{ACTION_LABEL[a]}: you / chart</th>)}<th>Status</th></tr></thead>
              <tbody>
                {trends.map((t) => (
                  <tr key={t.key}>
                    <td>{t.label}</td>
                    <td>{t.decisions}</td>
                    {TREND_ACTIONS.map((a) => {
                      const c = t.comparisons.find((x) => x.action === a);
                      return <td key={a} className="nowrap">{c ? `${pct(c.actual, t.decisions)} / ${pct(c.expected, t.decisions)}` : '—'}</td>;
                    })}
                    <td>{t.findings.length ? <span className="badge badge-invalid">Flagged</span> : t.pending ? <span className="muted small">{t.pending}</span> : 'In line with the chart'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

/** Picked hands, one decision at a time: those the chart takes least often first. Nothing here is a trend. */
function PickedDecisions({ evidence }: { evidence: TrendEvidence[] }) {
  const rows = [...evidence].sort((a, b) => a.reference[a.action] - b.reference[b.action] || (b.date ?? '').localeCompare(a.date ?? ''));
  const departures = rows.filter((e) => e.reference[e.action] === 0).length;
  return (
    <section className="panel">
      <h2>Decisions in picked hands</h2>
      <p className="muted small">{rows.length === 0 ? 'No picked hand has a preflop decision a chart covers yet.'
        : `${departures} of ${rows.length} ${rows.length === 1 ? 'decision takes' : 'decisions take'} an action the chart never takes for that hand. These are examples to study, not rates.`}</p>
      {rows.length > 0 && <div className="coverage-wrap">
        <table className="library">
          <thead><tr><th>Decision</th><th>Date</th><th>Spot</th><th>Hand</th><th>You</th><th>Chart for this hand</th></tr></thead>
          <tbody>
            {rows.map((e, i) => (
              <tr key={i} className={e.reference[e.action] === 0 ? 'trend-contributes' : ''}>
                <td>{e.source.kind === 'hand' ? <a href={replayDecisionHref(e.source.handId, e.source.actionIndex)}>{e.source.label || '(no label)'}</a> : 'Drill'}</td>
                <td className="nowrap">{e.date ?? 'Unknown'}</td>
                <td className="small">{e.chartName} rev {e.chartRevision}</td>
                <td>{e.handClass}{e.depth !== null ? <span className="muted"> · {formatBB(e.depth)}</span> : null}</td>
                <td>{ACTION_LABEL[e.action]} <span className="muted small">({one(e.reference[e.action])}%)</span></td>
                <td>{mixText(e.reference)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}
    </section>
  );
}

/** One card per flagged spot. The strongest finding leads; mirror findings (fewer calls when overfolding) are listed under it. */
function FindingCard({ trend, open }: { trend: SpotTrend; open: boolean }) {
  const [finding, ...related] = trend.findings;
  const toDrill = handsToDrill(trend, finding);
  // One drill link per chart in the spot (for example, one per opener), with the hands behind the finding.
  const byChart = new Map<string, { name: string; hands: Set<string> }>();
  for (const e of trend.evidence) {
    if (!toDrill.includes(e.handClass)) continue;
    const entry = byChart.get(e.chartId) ?? { name: e.chartName, hands: new Set() };
    entry.hands.add(e.handClass);
    byChart.set(e.chartId, entry);
  }
  const contributes = (e: TrendEvidence) => addsToGap(e, finding);
  const byDate = (a: TrendEvidence, b: TrendEvidence) => (b.date ?? '').localeCompare(a.date ?? '');
  const gap = trend.evidence.filter(contributes).sort(byDate);
  const matching = trend.evidence.filter((e) => !contributes(e)).sort(byDate);
  const row = (e: TrendEvidence, i: number) => (
    <tr key={i} className={contributes(e) ? 'trend-contributes' : ''}>
      <td>{e.source.kind === 'hand'
        ? <a href={replayDecisionHref(e.source.handId, e.source.actionIndex)}>{e.source.label || '(no label)'}</a>
        : <a href="#/drills">Drill{e.count > 1 ? ` ×${e.count}` : ''}</a>}</td>
      <td className="nowrap">{e.date ?? 'Unknown'}</td>
      <td>{e.handClass}{e.depth !== null && e.source.kind === 'hand' ? <span className="muted"> · {formatBB(e.depth)}</span> : null}</td>
      <td>{ACTION_LABEL[e.action]}</td>
      <td>{mixText(e.reference)}</td>
      <td className="small">{e.chartName} rev {e.chartRevision}</td>
    </tr>
  );
  const head = <thead><tr><th>Decision</th><th>Date</th><th>Hand</th><th>You</th><th>Chart for this hand</th><th>Reference</th></tr></thead>;
  return (
    <details className="observed-report trend-card" open={open}>
      <summary><strong>{finding.title}</strong> <span className="badge badge-invalid">{finding.direction === 'more' ? '+' : '−'}{one(Math.abs(finding.comparison.excess))} {ACTION_LABEL[finding.action].toLowerCase()}s</span></summary>
      <p><strong>Why it was flagged.</strong> {finding.why}</p>
      {related.length > 0 && (
        <p className="small">The same decisions also show: {related.map((f) =>
          `${f.direction === 'more' ? 'more' : 'fewer'} ${ACTION_LABEL[f.action].toLowerCase()}s than the chart (${f.comparison.actual} vs ${one(f.comparison.expected)} expected)`).join('; ')}.</p>
      )}
      <p className="small">
        Reference: {trend.charts.map((c) => <a key={`${c.chartId}:${c.chartRevision}`} href={`#/charts/${encodeURIComponent(c.chartId)}`}>{c.chartName} (rev {c.chartRevision})</a>)
          .reduce<React.ReactNode[]>((acc, el, i) => (i ? [...acc, ', ', el] : [el]), [])}.
        {' '}Sample: {trend.decisions} decisions{trend.dates.first ? `, ${trend.dates.first} – ${trend.dates.last}` : ''}.
      </p>
      <div className="row wrap">
        {byChart.size === 0 && <span className="muted small">No hands to practise: every decision here followed the chart&apos;s pure actions.</span>}
        {[...byChart].map(([chartId, { name, hands }]) => (
          <a key={chartId} className="button-link" href={`#/drill/${encodeURIComponent(chartId)}?mode=selected&hands=${[...hands].join(',')}`}>
            Practise {name}: {[...hands].join(', ')}
          </a>
        ))}
      </div>
      <h3 className="street-heading">Decisions behind the gap · {gap.length}</h3>
      {gap.length > 0 ? <div className="coverage-wrap">
        <table className="library">{head}<tbody>{gap.map(row)}</tbody></table>
      </div> : <p className="muted small">No decision adds to the gap.</p>}
      <p className="muted small">These are the hands where you {finding.direction === 'more'
        ? `chose to ${finding.action} although the chart does not always ${finding.action}`
        : `did not ${finding.action} although the chart ${finding.action}s some or all of the time`}.</p>
      {matching.length > 0 && <details className="compact-details">
        <summary>{matching.length} other {matching.length === 1 ? 'decision' : 'decisions'} in this spot, also counted in the comparison</summary>
        <div className="coverage-wrap">
          <table className="library">{head}<tbody>{matching.map(row)}</tbody></table>
        </div>
      </details>}
      <details className="compact-details">
        <summary>By starting hand</summary>
      <div className="coverage-wrap">
        <table className="library">
          <thead><tr><th>Hand</th><th>Decisions</th><th>You</th><th>Chart mix</th></tr></thead>
          <tbody>
            {handClassMix(trend.evidence).map((r) => (
              <tr key={r.handClass}>
                <td>{r.handClass}</td>
                <td>{r.decisions}</td>
                <td>{TREND_ACTIONS.filter((a) => r.actual[a] > 0).map((a) => `${ACTION_LABEL[a]} ${r.actual[a]}/${r.decisions}`).join(' · ')}</td>
                <td>{mixText(r.reference)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </details>
    </details>
  );
}

function UncoveredList({ uncovered }: { uncovered: UncoveredDecision[] }) {
  const reasons = new Map<string, number>();
  uncovered.forEach((u) => reasons.set(u.reason, (reasons.get(u.reason) ?? 0) + 1));
  return (
    <details>
      <summary>{uncovered.length} decision{uncovered.length === 1 ? '' : 's'} could not be compared</summary>
      <ul className="small">{[...reasons].map(([reason, n]) => <li key={reason}>{reason}: {n}</li>)}</ul>
      <ul className="small">
        {uncovered.map((u) => (
          <li key={`${u.handId}-${u.actionIndex}`}><a href={replayDecisionHref(u.handId, u.actionIndex)}>{u.label || '(no label)'}</a> · {u.date ?? 'Unknown date'} · {u.reason}</li>
        ))}
      </ul>
    </details>
  );
}
