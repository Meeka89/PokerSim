import { useEffect, useMemo, useRef, useState } from 'react';
import {
  MAX_OTHERS, SCENARIOS, allFold, chartDefaultAction, countsPlayers, isMultiwayLine, multiwayText, classFrequencies, isLimpLine, makeOption, mixedClasses, optionLabel, scenarioLabel, sortOptions, spotLabel, stackAfterAnte, validateChart, validateSpot,
  type Chart, type ChartOption, type ChartRevision, type ChartSpot, type Frequencies, type Scenario,
} from '../engine/charts.ts';
import { buildDrillHand } from '../engine/drill.ts';
import { bbNumber, formatBB, parseBigBlinds } from '../engine/money.ts';
import { preflopOrder } from '../engine/positions.ts';
import { ALL_CLASSES, parseRange, type HandClass } from '../engine/range.ts';
import { api } from './api.ts';
import { navigate } from './App.tsx';
import { ChartSwitcher } from './ChartSwitcher.tsx';
import { groupCharts, ProvenanceBadge } from './ChartsPage.tsx';
import { Legend, RangeGrid, comboShares, mixBackground, mixText, optionStyles } from './components/RangeGrid.tsx';

const DISCARD_CHART_CHANGES = 'Discard unsaved chart changes?';

function hashParams(): URLSearchParams {
  return new URLSearchParams(location.hash.split('?')[1] ?? '');
}

function defaultRaise(spot: ChartSpot): number {
  const round = (u: number) => Math.min(spot.depth, Math.round(u / 50) * 50);
  if (spot.scenario === 'open') return round(spot.gameType === 'cash' ? 250 : 200);
  if (spot.scenario === 'vs-limp') return round(350);
  if (spot.scenario === 'vs-open') return round((spot.openTo ?? 250) * 3.2);
  if (spot.scenario === 'vs-limpers') return round(300 + 100 * (spot.others ?? 1));
  if (spot.scenario === 'vs-raise-limpers') return round((spot.openTo ?? 350) * 3.3 + 100);
  if (spot.scenario === 'vs-open-callers') return round((spot.openTo ?? 200) * 3.5 + (spot.openTo ?? 200) * (spot.others ?? 1));
  return round((spot.threeBetTo ?? 800) * 2.4);
}

function newChart(spot: ChartSpot): Chart {
  const now = new Date().toISOString();
  const defaultAction = chartDefaultAction(spot);
  const options = [makeOption(defaultAction)];
  if (defaultAction === 'fold') options.push(makeOption('call'));
  if (validateSpot(spot).length === 0) {
    try {
      const { legal } = buildDrillHand(spot, ['As', 'Kd']);
      if (legal.minTo !== null) {
        const size = Math.max(legal.minTo, defaultRaise(spot));
        options.push(makeOption('raise', Math.min(size, legal.maxTo ?? size)));
      }
    } catch {
      // The editor displays validation errors for a spot the rules cannot replay.
    }
  }
  return {
    id: `custom-${crypto.randomUUID()}`,
    formatVersion: 1,
    name: isMultiwayLine(spot.scenario) ? `${spot.heroPosition} vs ${multiwayText(spot)}`
      : `${spot.heroPosition}${spot.villainPosition ? ` vs ${spot.villainPosition}` : ''} ${scenarioLabel(spot.scenario).toLowerCase()}`,
    spot,
    provenance: { kind: 'custom', note: 'Written by you.' },
    options,
    frequencies: allFold(defaultAction),
    createdAt: now,
    updatedAt: now,
  };
}

/** Removes 0% entries so stored frequencies stay compact. */
function compact(f: Frequencies): Frequencies {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v > 0));
}

export function ChartEditorPage({ chartId, routeKey }: { chartId: string; routeKey: string }) {
  const [charts, setCharts] = useState<ChartRevision[]>([]);
  useEffect(() => {
    let cancelled = false;
    api.listCharts().then((listed) => {
      if (!cancelled) setCharts(listed);
    }, () => { /* Charts are still reachable through the library link. */ });
    return () => { cancelled = true; };
  }, []);
  const groups = useMemo(() => groupCharts(charts), [charts]);
  function updateChart(saved: ChartRevision) {
    setCharts((current) => current.some(({ chart }) => chart.id === saved.chart.id)
      ? current.map((entry) => entry.chart.id === saved.chart.id ? saved : entry)
      : [...current, saved]);
  }
  return <ChartEditor key={routeKey} chartId={chartId} groups={groups} onSave={updateChart} />;
}

function ChartEditor({ chartId, groups, onSave }: { chartId: string; groups: ReturnType<typeof groupCharts>; onSave: (saved: ChartRevision) => void }) {
  const isNew = chartId.startsWith('new');
  const [base, setBase] = useState<ChartRevision | null>(null);
  const [draft, setDraft] = useState<Chart | null>(null);
  const [viewing, setViewing] = useState<ChartRevision | null>(null);
  const [revisions, setRevisions] = useState<{ revision: number; savedAt: string; note: string }[]>([]);
  const [dirty, setDirty] = useState(false);
  const [note, setNote] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'select' | 'paint'>('select');
  const [selection, setSelection] = useState<Set<HandClass>>(new Set());
  const [mix, setMix] = useState<Frequencies>({ fold: 100 });
  const [rangeText, setRangeText] = useState('');
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [newRaise, setNewRaise] = useState('');
  /** Saved charts open read-only: painting or changing a chart that simulated opponents follow takes an explicit Edit. */
  const [editing, setEditing] = useState(isNew);
  const [pinned, setPinned] = useState<boolean | null>(null);
  const allowLeaving = useRef(false);

  useEffect(() => {
    if (isNew) return;
    let cancelled = false;
    api.listStudyPins().then((pins) => { if (!cancelled) setPinned(pins.includes(chartId)); }, () => { /* Pinning is optional. */ });
    return () => { cancelled = true; };
  }, [chartId, isNew]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (isNew) {
          const params = hashParams();
          const from = params.get('from');
          if (from) {
            const src = await api.getChart(from);
            const copy = newChart(src.chart.spot);
            if (cancelled) return;
            setDraft({ ...copy, name: `${src.chart.name} (copy)`, options: src.chart.options, frequencies: structuredClone(src.chart.frequencies),
              provenance: { kind: 'custom', note: `Copied from "${src.chart.name}" revision ${src.revision}. ${src.chart.provenance.note}` } });
            setMix({ [chartDefaultAction(src.chart.spot)]: 100 });
          } else {
            const spotParam = params.get('spot');
            const spot: ChartSpot = spotParam ? JSON.parse(decodeURIComponent(spotParam)) : {
              gameType: 'cash', tableSize: 6, heroPosition: 'BTN', scenario: 'open', villainPosition: null, depth: 10000, openTo: null, threeBetTo: null,
            };
            setDraft(newChart(spot));
            setMix({ [chartDefaultAction(spot)]: 100 });
          }
          setDirty(true);
        } else {
          const [rev, revs] = await Promise.all([api.getChart(chartId), api.chartRevisions(chartId)]);
          if (cancelled) return;
          setBase(rev);
          setDraft(rev.chart);
          setMix({ [chartDefaultAction(rev.chart.spot)]: 100 });
          setRevisions(revs);
          const highlight = hashParams().get('hand');
          if (highlight) {
            setSelection(new Set([highlight]));
            setMix(classFrequencies(rev.chart, highlight));
          }
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [chartId, isNew]);

  useEffect(() => {
    if (!dirty) return;
    const editorUrl = location.href;
    const leave = (event: Event) => {
      if (allowLeaving.current || location.href === editorUrl) return;
      if (!confirm(DISCARD_CHART_CHANGES)) {
        event.preventDefault();
        history.replaceState(null, '', editorUrl);
      }
    };
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    window.addEventListener('poker-route-change', leave);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.removeEventListener('poker-route-change', leave);
    };
  }, [dirty]);

  const shown = viewing?.chart ?? draft;
  const styles = useMemo(() => (shown ? optionStyles(shown.options, shown.spot) : []), [shown]);
  const shares = useMemo(() => (shown ? comboShares(shown) : {}), [shown]);
  const problems = useMemo(() => (draft ? validateChart(draft) : []), [draft]);

  if (error) return <div className="alert error">Could not load chart: {error}</div>;
  if (!draft || !shown) return <p>Loading…</p>;

  const readOnly = viewing !== null || !editing;
  const defaultAction = chartDefaultAction(draft.spot);
  const edit = (fn: (c: Chart) => void) => {
    setDraft((prev) => {
      const next = structuredClone(prev as Chart);
      fn(next);
      if (next.provenance.kind === 'starter') {
        next.provenance = { kind: 'custom', note: `Edited by you from the illustrative starter range (revision ${base?.revision ?? 1}). ${next.provenance.note}` };
      }
      return next;
    });
    setDirty(true);
    setStatus(null);
  };

  const mixTotal = Object.values(mix).reduce((a, b) => a + (b || 0), 0);
  const mixValid = mixTotal === 100 && Object.values(mix).every((v) => Number.isInteger(v) && v >= 0);
  const applyMix = (classes: Iterable<HandClass>) => {
    if (!mixValid) return setStatus(`The action mix adds up to ${mixTotal}%; it must be 100%.`);
    edit((c) => {
      for (const h of classes) c.frequencies[h] = compact({ ...mix });
    });
  };

  const onCell = (c: HandClass, how: { dragging: boolean; additive: boolean }) => {
    if (readOnly) {
      setSelection(new Set([c]));
      return;
    }
    if (mode === 'paint') return applyMix([c]);
    if (how.additive) {
      setSelection((prev) => {
        const next = new Set(prev);
        if (!how.dragging && next.has(c)) next.delete(c);
        else next.add(c);
        return next;
      });
    } else {
      setSelection(new Set([c]));
      setMix(classFrequencies(draft, c));
    }
  };

  const addRaise = () => {
    const r = parseBigBlinds(newRaise);
    if (!r.ok) return setStatus(r.error);
    if (draft.options.some((o) => o.kind === 'raise' && o.to === r.units)) return setStatus('That size is already in the chart');
    edit((c) => void c.options.push(makeOption('raise', r.units)));
    setNewRaise('');
  };
  const removeOption = (o: ChartOption) => {
    if (!confirm(`Remove "${optionLabel(o, draft.spot)}"? Its frequency moves to ${defaultAction} for every hand.`)) return;
    edit((c) => {
      c.options = c.options.filter((x) => x.key !== o.key);
      for (const h of ALL_CLASSES) {
        const f = c.frequencies[h];
        const moved = f[o.key] ?? 0;
        delete f[o.key];
        if (moved) f[defaultAction] = (f[defaultAction] ?? 0) + moved;
      }
    });
    setMix({ [defaultAction]: 100 });
  };

  const changeSpot = (spot: ChartSpot) => {
    const nextDefault = chartDefaultAction(spot);
    if (nextDefault !== defaultAction) setMix({ [nextDefault]: 100 });
    edit((c) => {
      c.spot = spot;
      if (nextDefault === defaultAction) return;
      const replaced = nextDefault === 'check' ? ['fold', 'call'] : ['check'];
      c.options = [makeOption(nextDefault), ...c.options.filter((o) => !replaced.includes(o.key))];
      for (const frequency of Object.values(c.frequencies)) {
        for (const key of replaced) {
          frequency[nextDefault] = (frequency[nextDefault] ?? 0) + (frequency[key] ?? 0);
          delete frequency[key];
        }
      }
    });
  };

  const save = async () => {
    if (problems.length) return setStatus(`Fix before saving: ${problems[0]}`);
    try {
      const saved = await api.saveChart(draft, note.trim() || 'Edited', base?.revision ?? null);
      allowLeaving.current = true;
      setBase(saved);
      setDraft(saved.chart);
      onSave(saved);
      setDirty(false);
      setEditing(false);
      setNote('');
      setStatus(`Saved revision ${saved.revision}`);
      setRevisions(await api.chartRevisions(saved.chart.id));
      if (isNew) navigate(`/charts/${saved.chart.id}`, true);
      allowLeaving.current = false;
    } catch (e) {
      setStatus(`Save failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const viewRevision = async (rev: number) => {
    if (!base || rev === base.revision) return setViewing(null);
    setViewing(await api.getChart(draft.id, rev));
  };

  const selected = [...selection];
  const single = selected.length === 1 ? selected[0] : null;
  const mixed = mixedClasses(draft);
  const drillUrl = (m: string, hands?: HandClass[]) => `/drill/${draft.id}?mode=${m}${hands ? `&hands=${hands.join(',')}` : ''}`;

  return (
    <div className="chart-editor">
      <div className="toolbar">
        <h1>
          {isNew ? 'New chart' : draft.name}{' '}
          <ProvenanceBadge kind={draft.provenance.kind} />
        </h1>
        <span className="spacer" />
        {status && <span className="status-msg" role="status">{status}</span>}
        {dirty && <span className="unsaved">Unsaved changes</span>}
        {!isNew && !dirty && (
          <>
            {pinned !== null && <button type="button" aria-pressed={pinned} onClick={async () => {
              try { setPinned((await api.setStudyPin(draft.id, !pinned)).includes(draft.id)); } catch (e) { setStatus(e instanceof Error ? e.message : String(e)); }
            }}>{pinned ? '★ Pinned for study' : '☆ Pin for study'}</button>}
            <button type="button" onClick={() => navigate(`/study/${encodeURIComponent(draft.id)}`)}>Study as flashcards</button>
            <button type="button" onClick={() => navigate(drillUrl('all'))}>Drill all hands</button>
            <button type="button" onClick={() => navigate(drillUrl('mixed'))} disabled={!mixed.length}>Drill mixed hands ({mixed.length})</button>
          </>
        )}
      </div>
      <div className="toolbar chart-navigation">
        <a href="#/charts">Back to charts</a>
        {!isNew && groups.length > 0 && (
          <ChartSwitcher current={draft} groups={groups} onPick={(id) => {
            if (id === draft.id) return true;
            if (dirty && !confirm(DISCARD_CHART_CHANGES)) return false;
            allowLeaving.current = true;
            navigate(`/charts/${id}`);
            return true;
          }} />
        )}
      </div>
      <p className="muted">{spotLabel(draft.spot)} · {draft.provenance.note}</p>
      {!isNew && !viewing && (editing ? (
        <div className="alert warning">
          <strong>Editing.</strong> Simulated opponents that follow the study charts use this chart in new practice and tournament hands, and
          reviews of new decisions grade against it. Saved hands, events and drill attempts keep the revision they used.{' '}
          {!dirty && <button type="button" onClick={() => setEditing(false)}>Done editing</button>}
        </div>
      ) : (
        <div className="row wrap">
          <span className="muted small">Read-only. Click a hand to see its mix.</span>
          <button type="button" onClick={() => { setEditing(true); setStatus(null); }}>Edit chart</button>
        </div>
      ))}

      {viewing && (
        <div className="alert warning">
          Viewing revision {viewing.revision} ({viewing.note || 'no note'}, {viewing.savedAt.slice(0, 10)}) — read-only.{' '}
          <button type="button" onClick={() => setViewing(null)}>Back to current</button>{' '}
          <button type="button" onClick={() => {
            const old = viewing.chart;
            setEditing(true);
            edit((c) => {
              c.options = old.options;
              c.frequencies = structuredClone(old.frequencies);
            });
            setNote(`Restored revision ${viewing.revision}`);
            setViewing(null);
          }}>Restore it as a new revision</button>
        </div>
      )}

      <div className="chart-grid-layout">
        <div>
          <div className="sticky-legend">
            <Legend styles={styles} shares={shares} />
          </div>
          <RangeGrid
            label={`${draft.name} range grid`}
            selected={selection}
            onCell={onCell}
            cell={(c) => {
              const f = classFrequencies(shown, c);
              return { background: mixBackground(styles, f), text: mixText(styles, f), title: styles.map((s) => `${s.label} ${f[s.key] ?? 0}%`).join(', ') };
            }}
          />
          <p className="muted small">
            {viewing ? 'Read-only revision.' : readOnly ? 'Read-only. Choose Edit chart to change it.' : mode === 'select'
              ? 'Click a hand to select it and see its mix. Shift- or Ctrl-click, or drag, to select more. Then set the mix and apply it.'
              : 'Paint mode: click or drag across hands to apply the current mix.'}
          </p>
        </div>

        <div>
          {!readOnly && (
            <section className="panel">
              <h2>Action mix</h2>
              <div className="row" role="group" aria-label="Editing mode">
                <button type="button" className={mode === 'select' ? 'primary' : ''} onClick={() => setMode('select')}>Select hands</button>
                <button type="button" className={mode === 'paint' ? 'primary' : ''} onClick={() => setMode('paint')}>Paint hands</button>
              </div>
              <div className="mix-editor">
                {sortOptions(draft.options).map((o) => {
                  const s = styles.find((x) => x.key === o.key)!;
                  return (
                    <label key={o.key} className="mix-row">
                      <span className="swatch" style={{ background: s.color }} aria-hidden="true" />
                      <strong>{s.short}</strong> <span className="mix-label">{s.label}</span>
                      <input type="number" min={0} max={100} step={1} aria-label={`${s.label} percent`} value={mix[o.key] ?? 0}
                        onChange={(e) => setMix((m) => ({ ...m, [o.key]: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) }))} />%
                      <button type="button" className="quick" onClick={() => setMix({ [o.key]: 100 })}>100%</button>
                    </label>
                  );
                })}
                <div className={mixValid ? 'muted small' : 'field-error'}>Total {mixTotal}%{mixValid ? '' : ' — must be 100%'}
                  {' '}<button type="button" className="quick" onClick={() => setMix((m) => {
                    const rest = Object.entries(m).filter(([k]) => k !== defaultAction).reduce((a, [, v]) => a + v, 0);
                    return { ...m, [defaultAction]: Math.max(0, 100 - rest) };
                  })}>Put the rest in {defaultAction}</button>
                </div>
              </div>
              {mode === 'select' && (
                <div className="row wrap">
                  <button type="button" className="primary" disabled={!selection.size || !mixValid} onClick={() => applyMix(selection)}>
                    Apply to {selection.size === 1 ? single : `${selection.size} hands`}
                  </button>
                  <button type="button" disabled={!selection.size} onClick={() => setSelection(new Set())}>Clear selection</button>
                </div>
              )}
              <div className="range-text">
                <label>Select hands from range text
                  <input value={rangeText} placeholder="e.g. TT+, AQs+, AKo, A5s-A4s" onChange={(e) => setRangeText(e.target.value)} />
                </label>
                <button type="button" onClick={() => {
                  const r = parseRange(rangeText);
                  setRangeError(r.errors[0] ?? null);
                  if (!r.errors.length) {
                    setMode('select');
                    setSelection(new Set(r.weights.keys()));
                  }
                }}>Select</button>
                {rangeError && <div className="field-error">{rangeError}</div>}
              </div>
            </section>
          )}

          {single && (
            <section className="panel">
              <h2>{single}</h2>
              <ul className="freq-list">
                {styles.map((s) => {
                  const f = classFrequencies(shown, single)[s.key] ?? 0;
                  return <li key={s.key}><span className="swatch" style={{ background: s.color }} /> {s.label}: <strong>{f}%</strong></li>;
                })}
              </ul>
              {!dirty && !isNew && <button type="button" onClick={() => navigate(drillUrl('selected', [single]))}>Drill {single}</button>}
            </section>
          )}
          {selection.size > 1 && !dirty && !isNew && (
            <button type="button" onClick={() => navigate(drillUrl('selected', selected))}>Drill the {selection.size} selected hands</button>
          )}

          {!readOnly && (
            <section className="panel">
              <h2>Actions in this chart</h2>
              <ul className="option-list">
                {sortOptions(draft.options).map((o) => (
                  <li key={o.key}>
                    {optionLabel(o, draft.spot)}
                    {o.kind !== defaultAction && <button type="button" className="quick" onClick={() => removeOption(o)}>Remove</button>}
                  </li>
                ))}
              </ul>
              {defaultAction !== 'check' && !draft.options.some((o) => o.kind === 'call') && (
                <button type="button" className="quick" onClick={() => edit((c) => void c.options.push(makeOption('call')))}>
                  Add {draft.spot.scenario === 'open' ? 'limp' : 'call'}
                </button>
              )}
              <div className="row">
                <label className="inline">Add raise to
                  <input aria-label="New raise size in BB" style={{ width: 70 }} value={newRaise} onChange={(e) => setNewRaise(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && addRaise()} /> BB
                </label>
                <button type="button" onClick={addRaise}>Add</button>
                <button type="button" className="quick" onClick={() => setNewRaise(bbNumber(stackAfterAnte(draft.spot, draft.spot.heroPosition)))}>
                  All-in ({formatBB(stackAfterAnte(draft.spot, draft.spot.heroPosition))})
                </button>
              </div>
            </section>
          )}

          {isNew && <SpotForm spot={draft.spot} onChange={changeSpot} />}

          {editing && <section className="panel">
            <h2>Save</h2>
            <label className="stacked">Chart name
              <input value={draft.name} disabled={readOnly} onChange={(e) => edit((c) => void (c.name = e.target.value))} />
            </label>
            <label className="stacked">Revision note
              <input value={note} placeholder="What changed? e.g. Mix AJo between call and 3-bet" onChange={(e) => setNote(e.target.value)} disabled={readOnly} />
            </label>
            {problems.length > 0 && dirty && <div className="alert error">{problems[0]}{problems.length > 1 ? ` (+${problems.length - 1} more)` : ''}</div>}
            <div className="row wrap">
              <button type="button" className="primary" disabled={!dirty || readOnly} onClick={save}>
                Save {isNew ? 'chart' : `revision ${(base?.revision ?? 0) + 1}`}
              </button>
              {dirty && !isNew && <button type="button" onClick={() => { if (base && confirm('Discard unsaved changes?')) { setDraft(base.chart); setDirty(false); } }}>Discard changes</button>}
              {!isNew && !dirty && <button type="button" onClick={() => navigate(`/charts/new?from=${draft.id}`)}>Duplicate</button>}
              {!isNew && !dirty && (
                <button type="button" onClick={async () => {
                  if (!confirm(`Delete "${draft.name}"? It disappears from the library; its revisions stay so past drill attempts keep their reference.`)) return;
                  await api.deleteChart(draft.id);
                  navigate('/charts');
                }}>Delete</button>
              )}
            </div>
          </section>}
          {!editing && !isNew && !viewing && <div className="row wrap">
            <button type="button" onClick={() => navigate(`/charts/new?from=${draft.id}`)}>Duplicate</button>
          </div>}

          {revisions.length > 0 && (
            <section className="panel">
              <h2>Revisions</h2>
              <ol className="revision-list">
                {revisions.map((r) => (
                  <li key={r.revision} className={(viewing?.revision ?? base?.revision) === r.revision ? 'current' : ''}>
                    <button type="button" onClick={() => viewRevision(r.revision)} disabled={dirty && r.revision !== base?.revision}>
                      rev {r.revision}{r.revision === base?.revision ? ' (current)' : ''} · {r.savedAt.slice(0, 16).replace('T', ' ')} · {r.note || 'no note'}
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function SpotForm({ spot, onChange }: { spot: ChartSpot; onChange: (s: ChartSpot) => void }) {
  const order = preflopOrder(spot.tableSize);
  const bbField = (label: string, value: number | null, set: (u: number | null) => void) => (
    <label key={label}>{label}
      <input defaultValue={value === null ? '' : bbNumber(value)} onBlur={(e) => {
        const r = parseBigBlinds(e.target.value);
        set(r.ok ? r.units : null);
      }} />
    </label>
  );
  const setScenario = (scenario: Scenario) => {
    const limp = isLimpLine(scenario);
    const sb = spot.tableSize === 2 ? 'BTN/SB' : 'SB';
    if (isMultiwayLine(scenario)) {
      const { others: _drop, ...rest } = spot;
      const cash = spot.gameType === 'cash';
      onChange({
        ...rest, scenario, villainPosition: null,
        heroPosition: order.indexOf(spot.heroPosition) >= 3 ? spot.heroPosition : 'BTN',
        openTo: scenario === 'vs-limpers' ? null : scenario === 'vs-raise-limpers' ? cash ? 450 : 350 : cash ? 250 : 200,
        threeBetTo: scenario === 'vs-cold-3bet' ? cash ? 900 : 650 : null,
        ...(countsPlayers(scenario) ? { others: spot.others ?? 1 } : {}),
      });
      return;
    }
    const { others: _others, ...single } = spot;
    onChange({
      ...single, scenario,
      heroPosition: limp ? scenario === 'vs-limp' ? 'BB' : sb : spot.heroPosition,
      villainPosition: scenario === 'open' ? null : limp ? scenario === 'vs-limp' ? sb : 'BB' : spot.villainPosition,
      openTo: scenario === 'open' || limp ? null : spot.openTo ?? (spot.gameType === 'cash' ? 250 : 200),
      threeBetTo: scenario === 'vs-iso' ? 350 : scenario === 'vs-3bet' ? spot.threeBetTo ?? 800 : null,
    });
  };
  return (
    <section className="panel">
      <h2>Spot</h2>
      <div className="form-grid">
        <label>Game
          <select value={spot.gameType} onChange={(e) => onChange({ ...spot, gameType: e.target.value as 'cash' | 'tournament' })}>
            <option value="cash">Cash</option><option value="tournament">Tournament</option>
          </select>
        </label>
        <label>Players
          <select value={spot.tableSize} onChange={(e) => {
            const tableSize = Number(e.target.value);
            if (isLimpLine(spot.scenario)) {
              const sb = tableSize === 2 ? 'BTN/SB' : 'SB';
              const heroIsBB = spot.scenario === 'vs-limp';
              onChange({ ...spot, tableSize, heroPosition: heroIsBB ? 'BB' : sb, villainPosition: heroIsBB ? sb : 'BB' });
            } else onChange({ ...spot, tableSize });
          }}>
            {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label>Situation
          <select value={spot.scenario} onChange={(e) => setScenario(e.target.value as Scenario)}>
            {SCENARIOS.map((s) => <option key={s} value={s}>{scenarioLabel(s)}</option>)}
          </select>
        </label>
        <label>Hero
          <select value={spot.heroPosition} onChange={(e) => onChange({ ...spot, heroPosition: e.target.value })}>
            {order.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        {countsPlayers(spot.scenario) && (
          <label>{spot.scenario === 'vs-open-callers' ? 'Callers' : 'Limpers'}
            <select value={spot.others ?? 1} onChange={(e) => onChange({ ...spot, others: Number(e.target.value) })}>
              <option value={1}>1</option><option value={MAX_OTHERS}>{MAX_OTHERS}+</option>
            </select>
          </label>
        )}
        {spot.scenario !== 'open' && !isMultiwayLine(spot.scenario) && (
          <label>{isLimpLine(spot.scenario) ? 'Opponent' : spot.scenario === 'vs-open' ? 'Opener' : '3-bettor'}
            <select value={spot.villainPosition ?? ''} onChange={(e) => onChange({ ...spot, villainPosition: e.target.value || null })}>
              <option value="">Choose…</option>
              {order.filter((p) => p !== spot.heroPosition).map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
        )}
        {bbField('Stack depth (BB)', spot.depth, (u) => onChange({ ...spot, depth: u ?? 0 }))}
        {(spot.scenario === 'vs-open' || spot.scenario === 'vs-3bet' || (isMultiwayLine(spot.scenario) && spot.scenario !== 'vs-limpers')) &&
          bbField(spot.scenario === 'vs-3bet' ? 'Hero opened to (BB)' : spot.scenario === 'vs-raise-limpers' ? 'Raise faced (BB)' : 'Open to (BB)', spot.openTo, (u) => onChange({ ...spot, openTo: u }))}
        {(spot.scenario === 'vs-3bet' || spot.scenario === 'vs-cold-3bet') && bbField('3-bet to (BB)', spot.threeBetTo, (u) => onChange({ ...spot, threeBetTo: u }))}
        {spot.scenario === 'vs-iso' && bbField('Iso-raise to (BB)', spot.threeBetTo, (u) => onChange({ ...spot, threeBetTo: u }))}
      </div>
      <p className="muted small">{spotLabel(spot)}</p>
    </section>
  );
}
