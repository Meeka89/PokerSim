import { useEffect, useState } from 'react';
import type { Preset } from '../engine/types.ts';
import { formatBB } from '../engine/money.ts';
import { api, type HandSummary } from './api.ts';
import { navigate } from './App.tsx';

const STATUS_TEXT: Record<string, string> = { complete: '✔ Complete', partial: '◐ Partial', invalid: '✖ Needs fixing' };
const PAGE = 50;

/** Where a hand came from, kept apart from its game type so logged tournament hands can be listed on their own. */
type Source = 'all' | 'logged' | 'practice' | 'simulated-tournament';
type Game = 'all' | 'cash' | 'tournament';
const SOURCES: [Source, string][] = [['all', 'All'], ['logged', 'Logged'], ['practice', 'Practice'], ['simulated-tournament', 'Simulated tournaments']];
const GAMES: [Game, string][] = [['all', 'Any game'], ['cash', 'Cash'], ['tournament', 'Tournament']];
const sourceOf = (h: HandSummary): Exclude<Source, 'all'> => h.tournamentId ? 'simulated-tournament' : h.originKind === 'real' ? 'logged' : 'practice';
const FILTER_KEY = 'poker-practice.library-filter';
type LibraryFilter = { source: Source; game: Game; losses: boolean };
const DEFAULT_FILTER: LibraryFilter = { source: 'all', game: 'all', losses: false };

function savedFilter(): LibraryFilter {
  try {
    const saved = JSON.parse(sessionStorage.getItem(FILTER_KEY) ?? 'null') as Partial<LibraryFilter> | null;
    return {
      source: SOURCES.some(([key]) => key === saved?.source) ? saved!.source! : 'all',
      game: GAMES.some(([key]) => key === saved?.game) ? saved!.game! : 'all',
      losses: saved?.losses === true,
    };
  } catch {
    return DEFAULT_FILTER;
  }
}

export function Library() {
  const [hands, setHands] = useState<HandSummary[] | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilterState] = useState<LibraryFilter>(savedFilter);
  const setFilter = (patch: Partial<LibraryFilter>) => {
    const next = { ...filter, ...patch };
    setFilterState(next);
    setLimit(PAGE);
    try { sessionStorage.setItem(FILTER_KEY, JSON.stringify(next)); } catch { /* The filter is a convenience only. */ }
  };
  const [limit, setLimit] = useState(PAGE);

  const load = () =>
    Promise.all([api.listHands(), api.listPresets()]).then(
      ([h, p]) => {
        setHands(h);
        setPresets(p);
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  useEffect(() => {
    load();
  }, []);

  const remove = async (h: HandSummary) => {
    if (!confirm(`Delete "${h.label || h.stakes}"? It is hidden from the library; its saved revisions stay in the data file.`)) return;
    await api.deleteHand(h.id);
    load();
  };

  return (
    <div>
      <div className="toolbar">
        <h1>Hand library</h1>
        <span className="spacer" />
        <span className="muted">Log a hand:</span>
        <button type="button" className="primary" onClick={() => navigate('/new/builtin-cash')}>Cash</button>
        <button type="button" className="primary" onClick={() => navigate('/new/builtin-tournament')}>Tournament</button>
        {presets.some((p) => !p.builtIn) && (
          <select aria-label="Start from a saved preset" value="" onChange={(e) => e.target.value && navigate(`/new/${e.target.value}`)}>
            <option value="">From a saved preset…</option>
            {presets.filter((p) => !p.builtIn).map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
      </div>
      {error && <div className="alert error">Could not reach the local server: {error}</div>}
      {hands === null ? (
        <p>Loading…</p>
      ) : hands.length === 0 ? (
        <p className="muted">No hands yet. Choose Cash or Tournament to log the hand you want to study.</p>
      ) : (() => {
        const fits = (h: HandSummary, f: LibraryFilter) => (f.source === 'all' || sourceOf(h) === f.source) &&
          (f.game === 'all' || h.gameType === f.game) && (!f.losses || (h.heroNet !== null && h.heroNet < 0));
        const count = (patch: Partial<LibraryFilter>) => hands.filter((h) => fits(h, { ...filter, ...patch })).length;
        const matching = hands.filter((h) => fits(h, filter));
        return <>
        <div className="row wrap filter-chips" role="group" aria-label="Source">
          {SOURCES.map(([key, label]) => <button key={key} type="button" aria-pressed={filter.source === key} className={filter.source === key ? 'chip on' : 'chip'}
            onClick={() => setFilter({ source: key })}>{label} <span className="muted">{count({ source: key })}</span></button>)}
        </div>
        <div className="row wrap filter-chips" role="group" aria-label="Game">
          {GAMES.map(([key, label]) => <button key={key} type="button" aria-pressed={filter.game === key} className={filter.game === key ? 'chip on' : 'chip'}
            onClick={() => setFilter({ game: key })}>{label} <span className="muted">{count({ game: key })}</span></button>)}
          <label className="inline"><input type="checkbox" checked={filter.losses} onChange={(e) => setFilter({ losses: e.target.checked })} /> Losses only <span className="muted">{count({ losses: true })}</span></label>
        </div>
        {matching.length === 0 ? <p className="muted">No hands match these filters.</p> : <table className="library">
          <thead>
            <tr><th>Played</th><th>Hand</th><th>Game · blinds</th><th>Hero</th><th>Status</th><th>Actions</th><th /></tr>
          </thead>
          <tbody>
            {matching.slice(0, limit).map((h) => (
              <tr key={h.id}>
                <td className="nowrap">{h.playedAt ?? 'unknown'}</td>
                <td>
                  <a href={`#/hand/${h.id}`}>{h.label || '(no label)'}</a>
                  {h.hasDecisionPoint && <span className="badge badge-dp" title="Has a marked decision point">◆ decision</span>}
                  {h.selection === 'picked' && <span className="badge" title="Picked for review: kept out of leak trends and session stats">picked</span>}
                  {h.reconsiderations > 0 && <span className="badge" title="Times you chose again at a decision before seeing the result">reconsidered ×{h.reconsiderations}</span>}
                  {h.tournamentId ? <span className="badge">Simulated tournament</span> : h.originKind === 'real' && h.gameType === 'tournament' ? <span className="badge">Tournament</span> : h.originKind === 'simulated' && <span className="badge" title="Simulated practice hand">practice vs {h.opponentTypes.join(', ')}</span>}
                  {h.originKind === 'practice' && <span className="badge">practice</span>}
                  {h.heroNet !== null && <span className={`badge ${h.heroNet >= 0 ? 'badge-dp' : 'badge-invalid'}`}>{h.heroNet >= 0 ? '+' : '−'}{formatBB(Math.abs(h.heroNet), h.bigBlind)}</span>}
                </td>
                <td className="small muted">{h.stakes}</td>
                <td className="nowrap">{h.heroPosition} · {h.heroCards}</td>
                <td className={`nowrap status-${h.status}`}>{STATUS_TEXT[h.status] ?? h.status}</td>
                <td>{h.actionCount}</td>
                <td className="nowrap row-buttons">
                  {!h.tournamentId && <button type="button" onClick={() => navigate(`/hand/${h.id}/edit`)}>Edit</button>}
                  {!h.tournamentId && <button type="button" onClick={() => remove(h)}>Delete</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>}
        {matching.length > limit && <button type="button" className="link-button" onClick={() => setLimit(limit + PAGE)}>
          Show {Math.min(PAGE, matching.length - limit)} more of {matching.length - limit} remaining
        </button>}
        </>;
      })()}
    </div>
  );
}

export function PresetsPage() {
  const [presets, setPresets] = useState<Preset[]>([]);
  const load = () => api.listPresets().then(setPresets);
  useEffect(() => {
    load();
  }, []);
  return (
    <div>
      <div className="toolbar"><h1>Game presets</h1></div>
      <p className="muted">To save a preset, set up a hand and choose "Save these settings as a preset".</p>
      <table className="library">
        <thead><tr><th>Name</th><th>Players</th><th>Kind</th><th /></tr></thead>
        <tbody>
          {presets.map((p) => (
            <tr key={p.id}>
              <td>{p.name}</td>
              <td>{p.settings.tableSize}</td>
              <td>{p.builtIn ? 'Built-in' : 'Saved'}</td>
              <td className="row-buttons">
                <button type="button" onClick={() => navigate(`/new/${p.id}`)}>Log a hand</button>
                {!p.builtIn && <button type="button" onClick={async () => { if (confirm(`Delete preset "${p.name}"?`)) { await api.deletePreset(p.id); load(); } }}>Delete</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
