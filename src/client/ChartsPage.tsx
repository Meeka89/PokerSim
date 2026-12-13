import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { MAX_OTHERS, SCENARIOS, countsPlayers, coveringRaise, isAllIn, isLimpLine, isMultiwayLine, matchChart, matchCloseness, multiwayText, referenceTableSizes, scenarioLabel, spotLabel, uncoveredReason, validateSpot, type ChartRevision, type ChartSpot, type Scenario, type SpotQuery } from '../engine/charts.ts';
import { PREFLOP_STUDY_SOURCES } from '../engine/lowStakesCharts.ts';
import { HEADS_UP_STUDY_SOURCES } from '../engine/headsUpCharts.ts';
import { HEADS_UP_TOURNAMENT_SOURCES } from '../engine/headsUpTournamentCharts.ts';
import { SEVEN_MAX_STUDY_SOURCES } from '../engine/sevenMaxTournamentCharts.ts';
import { formatBB, parseBigBlinds } from '../engine/money.ts';
import { preflopOrder } from '../engine/positions.ts';
import { UNITS_PER_BB } from '../engine/types.ts';
import { api } from './api.ts';
import { navigate } from './App.tsx';

export function encodeSpot(spot: ChartSpot): string {
  return encodeURIComponent(JSON.stringify(spot));
}

function ProvenanceBadge({ kind }: { kind: string }) {
  return kind === 'starter'
    ? <span className="badge badge-starter">Starter</span>
    : <span className="badge">Custom</span>;
}
export { ProvenanceBadge };

export { chartGroupKey, groupCharts, groupLabel, type ChartGroup } from './chartGroups.ts';
import { groupCharts, groupLabel, type ChartGroup } from './chartGroups.ts';
import { tableChoiceOf } from './chartSwitch.ts';
import { TablePicker } from './TablePicker.tsx';

const LOOKUP_DEFAULT = { gameType: 'cash' as ChartSpot['gameType'], tableSize: 6, heroPosition: 'BTN', scenario: 'vs-open' as Scenario,
  villainPosition: 'CO', depth: '100', openTo: '2.5', threeBetTo: '', others: '1' };
const BROWSE_KEY = 'poker-practice.chart-browser';
type ChartBrowserState = { lookup: typeof LOOKUP_DEFAULT; coverage: string | null };

export function useChartBrowserState() {
  const [state, setState] = useState<ChartBrowserState>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(BROWSE_KEY) ?? 'null') as Partial<ChartBrowserState> | null;
      const lookup = saved?.lookup;
      const validLookup = lookup && (lookup.gameType === 'cash' || lookup.gameType === 'tournament') && SCENARIOS.includes(lookup.scenario) &&
        Number.isInteger(lookup.tableSize) && lookup.tableSize >= 2 && lookup.tableSize <= 10 &&
        [lookup.heroPosition, lookup.villainPosition, lookup.depth, lookup.openTo, lookup.threeBetTo].every((value) => typeof value === 'string');
      // Older saved lookups have no limper or caller count.
      return { lookup: validLookup ? { ...LOOKUP_DEFAULT, ...lookup, others: lookup.others === '2' ? '2' : '1' } : LOOKUP_DEFAULT,
        coverage: typeof saved?.coverage === 'string' ? saved.coverage : null };
    } catch {
      return { lookup: LOOKUP_DEFAULT, coverage: null };
    }
  });
  useEffect(() => {
    try { sessionStorage.setItem(BROWSE_KEY, JSON.stringify(state)); } catch { /* Keep the selection in memory if storage is unavailable. */ }
  }, [state]);
  return [state, setState] as const;
}

/**
 * The numbers a chart assumes, side by side with the actual spot: effective depth (actual and chart), the raise faced,
 * the ante and the table size.
 */
export function SpotFacts({ actualDepth, chart, tableSize }: { actualDepth: number | null; chart: ChartSpot; tableSize?: number }) {
  const ante = chart.gameType === 'tournament' ? '1 BB big-blind ante' : chart.tableSize === 2 ? 'No ante · 0.4 BB small blind' : 'No ante';
  const faced = chart.threeBetTo ?? chart.openTo;
  const gap = actualDepth === null ? 0 : actualDepth - chart.depth;
  return (
    <dl className="review-facts spot-facts">
      {actualDepth !== null && <div><dt>Your effective stack</dt><dd>{formatBB(actualDepth)}</dd></div>}
      <div><dt>Chart depth</dt><dd>{formatBB(chart.depth)}{gap ? ` (${formatBB(Math.abs(gap))} ${gap > 0 ? 'shallower' : 'deeper'})` : ''}</dd></div>
      {faced !== null && <div><dt>{chart.threeBetTo !== null ? 'Re-raise faced' : chart.scenario === 'vs-3bet' ? 'Hero opened to' : 'Raise faced'}</dt><dd>{formatBB(faced)}</dd></div>}
      <div><dt>Ante</dt><dd>{ante}</dd></div>
      {tableSize !== undefined && tableSize !== chart.tableSize && <div><dt>Table</dt><dd>{chart.tableSize}-max reference for {tableSize} players</dd></div>}
    </dl>
  );
}

/** Look up a spot and browse charts and coverage by game, table size and stack. */
export function ChartsPage({ browser, setBrowser }: { browser: ChartBrowserState; setBrowser: Dispatch<SetStateAction<ChartBrowserState>> }) {
  const [charts, setCharts] = useState<ChartRevision[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { lookup: q, coverage } = browser;

  useEffect(() => {
    api.listCharts().then(setCharts, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const order = preflopOrder(q.tableSize);
  const all = useMemo(() => (charts ?? []).map((r) => r.chart), [charts]);
  const parse = (t: string) => {
    const r = parseBigBlinds(t);
    return r.ok ? r.units : null;
  };
  const multiway = isMultiwayLine(q.scenario);
  const facesOpenSize = q.scenario === 'vs-open' || q.scenario === 'vs-3bet' || (multiway && q.scenario !== 'vs-limpers');
  const query: SpotQuery = {
    gameType: q.gameType, tableSize: q.tableSize, heroPosition: q.heroPosition, scenario: q.scenario,
    villainPosition: q.scenario === 'open' || multiway ? null : q.villainPosition,
    depth: parse(q.depth),
    openTo: facesOpenSize ? parse(q.openTo) : null,
    threeBetTo: q.scenario === 'vs-3bet' || q.scenario === 'vs-iso' || q.scenario === 'vs-cold-3bet' ? parse(q.threeBetTo) : null,
    ...(countsPlayers(q.scenario) ? { others: Number(q.others) } : {}),
  };
  const sizeFaced = query.threeBetTo ?? query.openTo;
  let coveredShove: { faced: number; chart: number } | null = null;
  if (sizeFaced !== null && query.depth !== null) {
    const anteFor = (position: string | null) => query.gameType === 'tournament' && position === 'BB' ? UNITS_PER_BB : 0;
    if (multiway) query.allInFaced = sizeFaced >= query.depth;
    else {
      // The same rule as reviews and simulated players: a raise the hero cannot fully match is the effective-stack shove.
      const covering = coveringRaise(sizeFaced, query.depth, query.depth - anteFor(query.heroPosition), anteFor(query.villainPosition));
      query.allInFaced = covering.allIn;
      if (covering.faced !== sizeFaced) {
        coveredShove = { faced: sizeFaced, chart: covering.faced };
        if (query.threeBetTo !== null) query.threeBetTo = covering.faced;
        else query.openTo = covering.faced;
      }
    }
  }
  const match = charts ? matchChart(all, query) : null;
  const facesOpening = q.scenario === 'vs-open' || q.scenario === 'vs-limp';
  const villains = order.filter((p) => p !== q.heroPosition && (facesOpening ? order.indexOf(p) < order.indexOf(q.heroPosition) : order.indexOf(p) > order.indexOf(q.heroPosition)));
  const set = (patch: Partial<typeof q>) => setBrowser((prev) => ({ ...prev, lookup: { ...prev.lookup, ...patch } }));
  const newSpot: ChartSpot | null = query.depth === null ? null : { ...query, depth: query.depth };
  const tableSizes = referenceTableSizes(query.gameType, query.tableSize);
  const otherSizes = match ? [] : all.filter(({ spot }) => spot.gameType === query.gameType && tableSizes.includes(spot.tableSize) &&
    spot.heroPosition === query.heroPosition && spot.scenario === query.scenario &&
    (multiway ? (spot.others ?? 0) === Math.min(query.others ?? 0, MAX_OTHERS) : spot.villainPosition === query.villainPosition));

  const grouped = useMemo(() => groupCharts(charts ?? []), [charts]);
  const active = grouped.find(({ key }) => key === coverage) ?? grouped[0];

  return (
    <div>
      <div className="toolbar">
        <h1>Reference charts</h1>
        <span className="spacer" />
        <a href="#/charts/postflop">Postflop charts</a>
      </div>
      {error && <div className="alert error">Could not load charts: {error}</div>}

      <section className="panel">
        <h2>Look up a spot</h2>
        <div className="form-grid">
          <label>Game
            <select value={q.gameType} onChange={(e) => {
              const gameType = e.target.value as 'cash' | 'tournament';
              set({ gameType, depth: gameType === 'cash' ? '100' : '25', openTo: gameType === 'cash' ? '2.5' : '2' });
            }}>
              <option value="cash">Cash</option>
              <option value="tournament">Tournament</option>
            </select>
          </label>
          <label>Players
            <select value={q.tableSize} onChange={(e) => {
              const size = Number(e.target.value);
              const positions = preflopOrder(size);
              set({ tableSize: size, heroPosition: positions.at(-3) ?? positions[0], scenario: isLimpLine(q.scenario) ? 'vs-open' : q.scenario });
            }}>
              {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label>Situation
            <select value={q.scenario} onChange={(e) => {
              const scenario = e.target.value as Scenario;
              if (isLimpLine(scenario)) {
                const sb = q.tableSize === 2 ? 'BTN/SB' : 'SB';
                set({ scenario, heroPosition: scenario === 'vs-limp' ? 'BB' : sb,
                  villainPosition: scenario === 'vs-limp' ? sb : 'BB' });
              } else if (isMultiwayLine(scenario)) {
                // Use a seat that has room for the line and the usual sizes for the game.
                set({ scenario, heroPosition: order.includes(q.heroPosition) && order.indexOf(q.heroPosition) >= 3 ? q.heroPosition : 'BTN',
                  openTo: scenario === 'vs-raise-limpers' ? q.gameType === 'cash' ? '4.5' : '3.5' : q.gameType === 'cash' ? '2.5' : '2',
                  threeBetTo: scenario === 'vs-cold-3bet' ? q.gameType === 'cash' ? '9' : '6.5' : q.threeBetTo });
              } else set({ scenario });
            }}>
              {SCENARIOS.map((s) => <option key={s} value={s}>{scenarioLabel(s)}</option>)}
            </select>
          </label>
          <label>Hero position
            <select value={q.heroPosition} onChange={(e) => set({ heroPosition: e.target.value })}>
              {order.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          {countsPlayers(q.scenario) && (
            <label>{q.scenario === 'vs-open-callers' ? 'Callers' : 'Limpers'}
              <select value={q.others} onChange={(e) => set({ others: e.target.value })}>
                <option value="1">1</option><option value="2">{MAX_OTHERS}+</option>
              </select>
            </label>
          )}
          {q.scenario !== 'open' && !multiway && (
            <label>{isLimpLine(q.scenario) ? 'Opponent' : facesOpening ? 'Opener' : '3-bettor'}
              <select value={villains.includes(q.villainPosition) ? q.villainPosition : ''} onChange={(e) => set({ villainPosition: e.target.value })}>
                <option value="">Choose…</option>
                {villains.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
          )}
          <label>Effective stack (BB)
            <input value={q.depth} onChange={(e) => set({ depth: e.target.value })} />
          </label>
          {facesOpenSize && (
            <label>{q.scenario === 'vs-3bet' ? 'Hero opened to (BB)' : q.scenario === 'vs-raise-limpers' ? 'Raise faced (BB)' : 'Open to (BB)'}
              <input value={q.openTo} onChange={(e) => set({ openTo: e.target.value })} />
            </label>
          )}
          {(q.scenario === 'vs-3bet' || q.scenario === 'vs-iso' || q.scenario === 'vs-cold-3bet') && (
            <label>{q.scenario === 'vs-iso' ? 'Iso-raise to (BB)' : '3-bet to (BB)'}
              <input value={q.threeBetTo} onChange={(e) => set({ threeBetTo: e.target.value })} />
            </label>
          )}
        </div>
        {charts && (match ? (() => {
          const closeness = matchCloseness(query.depth!, match.chart.spot.depth, match.chart.spot.tableSize === query.tableSize);
          return <div className={`alert ${closeness === 'approximate' ? 'warning' : 'ok'} lookup-result`}>
            <span className={`badge ${closeness === 'exact' ? 'badge-dp' : closeness === 'close' ? '' : 'badge-invalid'}`}>
              {closeness === 'exact' ? 'Exact match' : closeness === 'close' ? 'Close match' : 'Large approximation'}</span>{' '}
            <strong>{match.chart.name}</strong> — {spotLabel(match.chart.spot)}{' '}
            <SpotFacts actualDepth={query.depth!} chart={match.chart.spot} tableSize={query.tableSize} />
            {closeness === 'approximate' && <p className="small">No chart is near {formatBB(query.depth!)}. The closest one is {formatBB(Math.abs(match.depthDifference ?? 0))} {(match.depthDifference ?? 0) > 0 ? 'shallower' : 'deeper'}, and ranges can change a lot over that gap.</p>}
            {coveredShove && <span className="muted">A {formatBB(coveredShove.faced)} raise covers {formatBB(query.depth!)} effective, so it uses the {formatBB(coveredShove.chart)} shove; the excess goes back to the raiser.{' '}</span>}
            <button type="button" className="primary" onClick={() => navigate(`/charts/${match.chart.id}`)}>Open chart</button>{' '}
            <button type="button" onClick={() => navigate(`/study/${encodeURIComponent(match.chart.id)}?depth=${query.depth}`)}>Study as flashcards</button>{' '}
            <button type="button" onClick={() => navigate(`/drill/${match.chart.id}`)}>Drill it</button>
          </div>;
        })() : (
          <div className="alert warning lookup-result">
            <strong>Uncovered spot.</strong> {uncoveredReason(all, query)}.{' '}
            {newSpot && validateSpot(newSpot).length === 0 && <button type="button" onClick={() => navigate(`/charts/new?spot=${encodeSpot(newSpot)}`)}>Create a chart for this spot</button>}
            {otherSizes.length > 0 && <ul>{otherSizes.map((chart) => <li key={chart.id}><a href={`#/charts/${chart.id}`}>{spotLabel(chart.spot)}</a></li>)}</ul>}
          </div>
        ))}
      </section>

      {active && <Coverage active={active} groups={grouped} onChange={(coverage) => setBrowser((prev) => ({ ...prev, coverage }))} />}

      <details className="panel">
        <summary>Preflop study assumptions and sources</summary>
        <p>Cash, multiway tournament, and 15–25 BB heads-up charts are study approximations. The heads-up tournament charts at 5–10 BB solve the restricted push/fold game. Both heads-up tournament sets use chip EV, a 1 BB big-blind ante and a 0.5 BB small blind.</p>
        <ul>{Object.values(PREFLOP_STUDY_SOURCES).map(({ title, url }) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{title}</a></li>)}</ul>
        <h3>Heads-up sources</h3>
        <ul>{[...Object.values(HEADS_UP_STUDY_SOURCES), ...HEADS_UP_TOURNAMENT_SOURCES].map(({ title, url }) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{title}</a></li>)}</ul>
        <h3>7-max tournament sources</h3>
        <ul>{SEVEN_MAX_STUDY_SOURCES.map(({ title, url }) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{title}</a></li>)}</ul>
      </details>

      {active && (
        <section className="panel">
          <h2>{groupLabel(active)}</h2>
          <table className="library">
            <thead><tr><th>Chart</th><th>Spot</th><th>Source</th><th>Revision</th><th /></tr></thead>
            <tbody>
              {active.charts.map((r) => (
                <tr key={r.chart.id}>
                  <td><a href={`#/charts/${r.chart.id}`}>{r.chart.name}</a></td>
                  <td>{spotLabel(r.chart.spot)}</td>
                  <td><ProvenanceBadge kind={r.chart.provenance.kind} /></td>
                  <td>rev {r.revision}{r.note ? <span className="muted"> · {r.note}</span> : null}</td>
                  <td className="row-buttons">
                    <button type="button" onClick={() => navigate(`/drill/${r.chart.id}`)}>Drill</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

/** Hero position × opponent position matrix; empty cells are uncovered spots. */
function Coverage({ active, groups, onChange }: { active: ChartGroup; groups: ChartGroup[]; onChange: (key: string) => void }) {
  const { gameType, tableSize, depth } = active;
  const order = preflopOrder(tableSize);
  const mine = active.charts.map((r) => r.chart);
  const base = { gameType, tableSize, depth, openTo: null, threeBetTo: null };
  const cell = (hero: string, scenario: Scenario, villain: string | null, showMissing = true) => {
    const found = mine.filter((c) => c.spot.heroPosition === hero && c.spot.scenario === scenario && c.spot.villainPosition === villain);
    if (found.length) {
      return found.sort((a, b) => (a.spot.openTo ?? 0) - (b.spot.openTo ?? 0) || (a.spot.threeBetTo ?? 0) - (b.spot.threeBetTo ?? 0)).map((c) => {
        const openSize = formatBB(c.spot.openTo ?? 0);
        const onlyShove = c.options.length === 2 && c.options.some((option) => isAllIn(option, c.spot));
        const raiseSize = formatBB(c.spot.threeBetTo ?? 0);
        const labels: Partial<Record<Scenario, string>> = { open: onlyShove ? 'Shove/fold' : 'Chart', 'vs-open': openSize, 'vs-3bet': `${openSize} → ${raiseSize}`,
          'vs-limp': 'Limp', 'vs-iso': `Limp → ${raiseSize}` };
        const label = labels[c.spot.scenario] ?? multiwayText(c.spot);
        return <a key={c.id} href={`#/charts/${c.id}`} className="cov-link" title={spotLabel(c.spot)}>{label}</a>;
      });
    }
    if (!showMissing) return null;
    const defaultOpen = gameType === 'cash' ? 250 : 200;
    const spot: ChartSpot = { ...base, heroPosition: hero, scenario, villainPosition: villain,
      openTo: scenario === 'open' ? null : defaultOpen, threeBetTo: scenario === 'vs-3bet' ? defaultOpen * 3 : null };
    return <a href={`#/charts/new?spot=${encodeSpot(spot)}`} className="cov-missing" title="Uncovered — create a chart">— uncovered</a>;
  };
  return (
    <section className="panel">
      <div className="row wrap">
        <h2>Coverage</h2>
        <div className="chart-switcher" role="group" aria-label="Coverage table">
          <TablePicker groups={groups} value={tableChoiceOf(active.key)}
            onChange={({ game, tableSize, depth }) => onChange(`${game}|${tableSize}|${depth}`)} />
        </div>
      </div>
      <p className="muted small">Rows are the hero. The column names the opponent. Links show the size faced. For a 3-bet, the arrow connects the open size to the 3-bet size.</p>
      <div className="coverage-wrap">
        <table className="coverage">
          <thead>
            <tr><th>Hero</th><th>Opening</th>{order.map((p) => <th key={p}>vs {p}</th>)}</tr>
          </thead>
          <tbody>
            {order.map((hero, hi) => (
              <tr key={hero}>
                <th>{hero}</th>
                <td>{hi === order.length - 1 ? <span className="muted">n/a</span> : cell(hero, 'open', null)}</td>
                {order.map((v, vi) => (
                  <td key={v}>
                    {v === hero ? '' : vi < hi
                      ? <span className="cov-cell"><span className="cov-kind">open</span>{cell(hero, 'vs-open', v)}{cell(hero, 'vs-limp', v, false)}</span>
                      : hi === order.length - 1 ? <span className="muted">n/a</span>
                      : <span className="cov-cell"><span className="cov-kind">raise</span>{cell(hero, 'vs-3bet', v)}{cell(hero, 'vs-iso', v, false)}</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <MultiwayCoverage order={order} charts={mine} />
    </section>
  );
}

const MULTIWAY_COLUMNS: { label: string; scenario: Scenario; others?: number }[] = [
  { label: '1 limper', scenario: 'vs-limpers', others: 1 },
  { label: `${MAX_OTHERS}+ limpers`, scenario: 'vs-limpers', others: MAX_OTHERS },
  { label: 'Raise over 1 limper', scenario: 'vs-raise-limpers', others: 1 },
  { label: `Raise over ${MAX_OTHERS}+`, scenario: 'vs-raise-limpers', others: MAX_OTHERS },
  { label: 'Open + 1 caller', scenario: 'vs-open-callers', others: 1 },
  { label: `Open + ${MAX_OTHERS}+ callers`, scenario: 'vs-open-callers', others: MAX_OTHERS },
  { label: 'Open + 3-bet', scenario: 'vs-cold-3bet' },
];

/** Limped and multiway lines are charted by seat, whatever the opponents' positions. */
function MultiwayCoverage({ order, charts }: { order: string[]; charts: ChartRevision['chart'][] }) {
  const multiway = charts.filter((c) => isMultiwayLine(c.spot.scenario));
  if (!multiway.length) return null;
  return <>
    <h3>Limped and multiway pots</h3>
    <p className="muted small">One chart per seat covers any opponent positions. “All-in” links to the version facing an all-in raise.</p>
    <div className="coverage-wrap">
      <table className="coverage">
        <thead><tr><th>Hero</th>{MULTIWAY_COLUMNS.map((column) => <th key={column.label}>{column.label}</th>)}</tr></thead>
        <tbody>
          {order.map((hero) => (
            <tr key={hero}>
              <th>{hero}</th>
              {MULTIWAY_COLUMNS.map((column) => {
                const found = multiway.filter((c) => c.spot.heroPosition === hero && c.spot.scenario === column.scenario && (c.spot.others ?? undefined) === column.others)
                  .sort((a, b) => (a.spot.threeBetTo ?? a.spot.openTo ?? 0) - (b.spot.threeBetTo ?? b.spot.openTo ?? 0));
                return <td key={column.label}>{found.length ? found.map((c, i) => (
                  <a key={c.id} href={`#/charts/${c.id}`} className="cov-link" title={spotLabel(c.spot)}>{i === 0 ? 'Chart' : 'All-in'}</a>
                )) : <span className="muted">—</span>}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </>;
}
