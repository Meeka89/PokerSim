import { useEffect, useMemo, useState } from 'react';
import { SCENARIOS, matchChart, scenarioLabel, type Chart, type ChartRevision } from '../engine/charts.ts';
import type { PreflopDecision } from '../engine/decisions.ts';
import { formatBB, parseBigBlinds } from '../engine/money.ts';
import type { HandSample, ObservedHand } from '../engine/observed.ts';
import { preflopOrder } from '../engine/positions.ts';
import type { HandClass } from '../engine/range.ts';
import { api } from './api.ts';
import { navigate } from './App.tsx';
import { CALL_COLOR, FOLD_COLOR, RangeGrid } from './components/RangeGrid.tsx';
import { BlindDefenseReport, observedDate, ObservedStats, replayDecisionHref } from './ObservedStats.tsx';

const ACTIONS = [
  { kind: 'fold', label: 'Fold', short: 'F', color: FOLD_COLOR },
  { kind: 'check', label: 'Check', short: 'X', color: '#6f8fb3' },
  { kind: 'call', label: 'Call / limp', short: 'C', color: CALL_COLOR },
  { kind: 'raise', label: 'Raise', short: 'R', color: '#f08c3a' },
] as const;

function actionText(d: PreflopDecision): string {
  if (d.action.kind === 'raise') return `Raise to ${formatBB(d.action.to ?? 0)}`;
  if (d.action.kind === 'call') return d.spot?.scenario === 'open' ? 'Limp' : 'Call';
  return d.action.kind === 'fold' ? 'Fold' : 'Check';
}

/**
 * What the player actually did in logged hands, by starting hand. This is
 * evidence only; the reference charts are separate and are not changed here.
 */
export function ObservedPage() {
  const [hands, setHands] = useState<ObservedHand[] | null>(null);
  const [charts, setCharts] = useState<ChartRevision[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState({ sample: 'real' as HandSample, gameType: 'all', hero: 'all', minDepth: '', maxDepth: '', after: '', before: '' });
  const [g, setG] = useState({ scenario: 'all', villain: 'all' });
  const [cell, setCell] = useState<HandClass | null>(null);

  useEffect(() => {
    Promise.all([api.observedHands(), api.listCharts()]).then(([h, c]) => {
      setHands(h);
      setCharts(c);
    }, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const dates = useMemo(() => new Map((hands ?? []).map((hand) => [hand.id, observedDate(hand)])), [hands]);
  const sample = useMemo(() => (hands ?? []).filter((hand) => {
    const date = dates.get(hand.id);
    return hand.sample === f.sample && (f.gameType === 'all' || hand.gameType === f.gameType) &&
      (f.hero === 'all' || hand.heroPosition === f.hero) && (!f.after || (date && date >= f.after)) && (!f.before || (date && date <= f.before));
  }), [hands, dates, f.sample, f.gameType, f.hero, f.after, f.before]);
  const min = f.minDepth === '' ? null : parseBigBlinds(f.minDepth);
  const max = f.maxDepth === '' ? null : parseBigBlinds(f.maxDepth);
  const filterError = min?.ok === false || max?.ok === false ? 'Enter a stack depth in BB with at most two decimals.'
    : min?.ok && max?.ok && min.units > max.units ? 'Min depth must be at or below max depth.'
    : f.after && f.before && f.after > f.before ? 'Start date must be at or before end date.' : null;
  const withinDepth = (depth: number | null) => !filterError &&
    (!min?.ok || (depth !== null && depth >= min.units)) && (!max?.ok || (depth !== null && depth <= max.units));
  const decisions = sample.flatMap((hand) => hand.decisions).filter((decision) => withinDepth(decision.depth));
  const stats = sample.flatMap((hand) => hand.opportunities.filter((opportunity) => withinDepth(opportunity.depth)).map((opportunity) => ({ hand, opportunity })));
  const filtered = decisions.filter((decision) =>
    (g.scenario === 'uncovered' ? decision.spot === null : g.scenario === 'all' || decision.spot?.scenario === g.scenario) &&
    (g.villain === 'all' || decision.spot?.villainPosition === g.villain));

  const byClass = new Map<HandClass, PreflopDecision[]>();
  for (const d of filtered) {
    if (!d.handClass) continue;
    const group = byClass.get(d.handClass) ?? [];
    group.push(d);
    byClass.set(d.handClass, group);
  }
  const unknownCards = filtered.filter((d) => !d.handClass);

  if (error) return <div className="alert error">Could not load observed play: {error}</div>;
  if (!hands) return <p>Loading…</p>;

  const positions = [...new Set(hands.map((hand) => hand.heroPosition))];
  const villains = [...new Set(hands.flatMap((hand) => hand.decisions).map((d) => d.spot?.villainPosition).filter((v): v is string => !!v))];
  const orderAll = preflopOrder(6);
  const sortPos = (a: string, b: string) => (orderAll.indexOf(a) + 99 * +(orderAll.indexOf(a) < 0)) - (orderAll.indexOf(b) + 99 * +(orderAll.indexOf(b) < 0));
  const set = (patch: Partial<typeof f>) => {
    setF((p) => ({ ...p, ...patch }));
    setCell(null);
  };
  const shown = cell ? byClass.get(cell) ?? [] : [];
  const all = charts.map((r) => r.chart);
  const contributingIds = new Set([...decisions.map((decision) => decision.handId), ...stats.map(({ hand }) => hand.id)]);
  const sampleDates = [...contributingIds].map((id) => dates.get(id)).filter((date): date is string => !!date).sort();

  return (
    <div>
      <div className="toolbar"><h1>Observed play</h1></div>
      <section className="panel">
        <div className="form-grid">
          <label>Sample
            <select value={f.sample} onChange={(e) => set({ sample: e.target.value as HandSample })}>
              <option value="real">Real hands from full sessions</option><option value="picked">Real hands picked for review</option>
              <option value="fresh">Fresh practice deals</option><option value="targeted">Targeted practice</option>
            </select>
          </label>
          <label>Game
            <select value={f.gameType} onChange={(e) => set({ gameType: e.target.value })}>
              <option value="all">Any</option><option value="cash">Cash</option><option value="tournament">Tournament</option>
            </select>
          </label>
          <label>Hero position
            <select value={f.hero} onChange={(e) => set({ hero: e.target.value })}>
              <option value="all">Any</option>
              {positions.sort(sortPos).map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
        </div>
        <details className="compact-details">
          <summary>Stack depth and dates{f.minDepth || f.maxDepth || f.after || f.before ? ' · filtered' : ''}</summary>
          <div className="form-grid">
            <label>Min depth (BB)<input type="number" min="0" step="0.01" value={f.minDepth} onChange={(e) => set({ minDepth: e.target.value })} placeholder="any" /></label>
            <label>Max depth (BB)<input type="number" min="0" step="0.01" value={f.maxDepth} onChange={(e) => set({ maxDepth: e.target.value })} placeholder="any" /></label>
            <label>From date<input type="date" value={f.after} onChange={(e) => set({ after: e.target.value })} /></label>
            <label>Through date<input type="date" value={f.before} onChange={(e) => set({ before: e.target.value })} /></label>
          </div>
        </details>
        {filterError && <p className="field-error" role="alert">{filterError}</p>}
        <p className="muted small">{contributingIds.size} {contributingIds.size === 1 ? 'hand' : 'hands'} in this sample.
          {sampleDates.length > 0 && ` Recorded dates ${sampleDates[0]}${sampleDates.at(-1) === sampleDates[0] ? '' : ` through ${sampleDates.at(-1)}`}.`}
          {contributingIds.size > sampleDates.length && ` ${contributingIds.size - sampleDates.length} with no known date.`}
        </p>
      </section>

      <ObservedStats rows={stats} sample={f.sample} />
      <BlindDefenseReport decisions={decisions} charts={charts} dates={dates} />

      <section className="panel">
        <h2>Preflop hand grid</h2>
        <div className="form-grid">
          <label>Action faced
            <select value={g.scenario} onChange={(e) => { setG({ ...g, scenario: e.target.value }); setCell(null); }}>
              <option value="all">Any</option>
              {SCENARIOS.map((s) => <option key={s} value={s}>{scenarioLabel(s)}</option>)}
              <option value="uncovered">Other (multiway, 4-bet+)</option>
            </select>
          </label>
          <label>Opponent
            <select value={g.villain} onChange={(e) => { setG({ ...g, villain: e.target.value }); setCell(null); }}>
              <option value="all">Any</option>
              {villains.sort(sortPos).map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
        </div>
        <p className="muted small">{filtered.length} decision{filtered.length === 1 ? '' : 's'} match. {unknownCards.length ? `${unknownCards.length} have no recorded hero cards and are listed below the grid.` : ''}</p>
      </section>

      <div className="chart-grid-layout">
        <div>
          <div className="legend">
            {ACTIONS.map((a) => (
              <span key={a.kind} className="legend-item"><span className="swatch" style={{ background: a.color }} /> <strong>{a.short}</strong> {a.label}</span>
            ))}
            <span className="legend-item muted">Number = decisions</span>
          </div>
          <RangeGrid
            label="Observed play grid"
            selected={cell ? new Set([cell]) : undefined}
            onCell={(c) => setCell(c)}
            cell={(c) => {
              const ds = byClass.get(c) ?? [];
              if (!ds.length) return { background: 'transparent', text: '', title: 'no decisions', dim: true };
              let at = 0;
              const stops = ACTIONS.map((a) => {
                const share = (ds.filter((d) => d.action.kind === a.kind).length / ds.length) * 100;
                const s = share ? `${a.color} ${at}% ${at + share}%` : '';
                at += share;
                return s;
              }).filter(Boolean);
              const counts = ACTIONS.map((a) => [a.short, ds.filter((d) => d.action.kind === a.kind).length] as const).filter(([, n]) => n);
              return { background: `linear-gradient(to right, ${stops.join(', ')})`, text: String(ds.length), title: counts.map(([s, n]) => `${s} ${n}`).join(', ') };
            }}
          />
        </div>
        <div>
          <section className="panel">
            <h2>{cell ? `${cell} · ${shown.length} decision${shown.length === 1 ? '' : 's'}` : 'Select a hand'}</h2>
            {cell ? <DecisionTable decisions={shown} all={all} dates={dates} /> : <p className="muted">Click a cell to see the hands behind it.</p>}
          </section>
        </div>
      </div>
      {unknownCards.length > 0 && (
        <section className="panel">
          <h2>Decisions without recorded hero cards ({unknownCards.length})</h2>
          <DecisionTable decisions={unknownCards} all={all} dates={dates} />
        </section>
      )}
    </div>
  );
}

function DecisionTable({ decisions, all, dates }: { decisions: PreflopDecision[]; all: Chart[]; dates: Map<string, string | null> }) {
  const counts = new Map<string, number>();
  decisions.forEach((d) => counts.set(actionText(d), (counts.get(actionText(d)) ?? 0) + 1));
  return (
    <>
      <p className="small">{[...counts.entries()].map(([a, n]) => `${a}: ${n}`).join(' · ')}</p>
      <table className="library">
        <thead><tr><th>Hand</th><th>Played</th><th>Position</th><th>Faced</th><th>Depth</th><th>Action</th><th>Reference</th></tr></thead>
        <tbody>
          {decisions.map((d) => {
            const match = d.spot ? matchChart(all, d.spot) : null;
            return (
              <tr key={`${d.handId}-${d.actionIndex}`}>
                <td><a href={replayDecisionHref(d.handId, d.actionIndex)}>{d.handLabel || '(no label)'}</a>{d.isDecisionPoint && <span className="badge badge-dp">◆</span>}{d.origin !== 'real' && <span className="badge">{d.origin}</span>}</td>
                <td className="nowrap">{dates.get(d.handId) ?? 'Unknown'}</td>
                <td>{d.heroPosition}</td>
                <td>{d.situation}</td>
                <td>{d.depth === null ? 'unknown' : formatBB(d.depth)}</td>
                <td>{actionText(d)}</td>
                <td className="row-buttons">
                  {match ? (
                    <>
                      <button type="button" onClick={() => navigate(`/charts/${match.chart.id}${d.handClass ? `?hand=${d.handClass}` : ''}`)}>Chart</button>
                      <button type="button" onClick={() => navigate(`/drill/${match.chart.id}${d.handClass ? `?mode=selected&hands=${d.handClass}` : ''}`)}>Drill</button>
                    </>
                  ) : <span className="muted small">{d.spot ? 'no chart' : 'not charted'}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
