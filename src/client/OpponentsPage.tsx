import { useEffect, useMemo, useState } from 'react';
import { OPEN_GROUPS, preflopChoice, profileProblems, studyChartShare, type OpponentProfile, type ProfileAssumptions, type ProfileRevision } from '../engine/opponents.ts';
import { preflopOrder } from '../engine/positions.ts';
import { ALL_CLASSES, comboCount } from '../engine/range.ts';
import { STRENGTH_LABELS, STRENGTHS, type Strength } from '../engine/strength.ts';
import { OPPONENT_TYPES, type OpponentType } from '../engine/types.ts';
import { api } from './api.ts';
import { CALL_COLOR, FOLD_COLOR, RangeGrid } from './components/RangeGrid.tsx';

const GROUP_LABEL: Record<string, string> = { early: 'UTG–LJ', HJ: 'HJ', CO: 'CO', BTN: 'BTN', SB: 'SB' };
const RAISE_COLOR = '#f08c3a';

function PctInput({ label, value, onChange, disabled, max = 100 }: { label: string; value: number; onChange: (v: number) => void; disabled: boolean; max?: number }) {
  return (
    <label className="pct-input">
      <span>{label}</span>
      <span><input type="number" min={0} max={max} step={0.5} value={value} disabled={disabled} aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))} />%</span>
    </label>
  );
}

export function OpponentsPage() {
  const [revs, setRevs] = useState<Record<OpponentType, ProfileRevision> | null>(null);
  const [active, setActive] = useState<OpponentType>('regular');
  const [draft, setDraft] = useState<OpponentProfile | null>(null);
  const [viewing, setViewing] = useState<ProfileRevision | null>(null);
  const [revisionList, setRevisionList] = useState<{ revision: number; savedAt: string; note: string }[]>([]);
  const [note, setNote] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewPos, setPreviewPos] = useState('CO');

  useEffect(() => {
    api.listProfiles().then((list) => setRevs(Object.fromEntries(list.map((r) => [r.profile.id, r])) as Record<OpponentType, ProfileRevision>),
      (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(() => {
    if (!revs) return;
    setDraft(structuredClone(revs[active].profile));
    setViewing(null);
    setNote('');
    api.profileRevisions(active).then(setRevisionList, () => setRevisionList([]));
  }, [revs, active]);

  const dirty = !!(draft && revs && JSON.stringify(draft) !== JSON.stringify(revs[active].profile));
  useEffect(() => {
    if (!dirty) return;
    const url = location.href;
    const leave = (event: Event) => {
      if (location.href !== url && !confirm('Discard unsaved changes to this opponent type?')) {
        event.preventDefault();
        history.replaceState(null, '', url);
      }
    };
    window.addEventListener('poker-route-change', leave);
    return () => window.removeEventListener('poker-route-change', leave);
  }, [dirty]);

  const shown = viewing?.profile ?? draft;
  const a = shown?.assumptions;
  const problems = useMemo(() => (draft ? profileProblems(draft) : []), [draft]);
  const preview = useMemo(() => {
    if (!a) return null;
    const grid = new Map<string, 'fold' | 'call' | 'raise'>();
    let raise = 0;
    let limp = 0;
    for (const c of ALL_CLASSES) {
      const choice = preflopChoice(a, 'unopened', previewPos, c);
      grid.set(c, choice);
      if (choice === 'raise') raise += comboCount(c);
      if (choice === 'call') limp += comboCount(c);
    }
    return { grid, raise: (raise / 13.26).toFixed(1), limp: (limp / 13.26).toFixed(1) };
  }, [a, previewPos]);

  if (error) return <div className="alert error">Could not load opponent types: {error}</div>;
  if (!revs || !draft || !a || !preview) return <p>Loading…</p>;

  const readOnly = viewing !== null;
  const set = (fn: (x: ProfileAssumptions) => void) => {
    const next = structuredClone(draft);
    fn(next.assumptions);
    setDraft(next);
    setStatus(null);
  };
  const save = async () => {
    if (problems.length) return setStatus(`Fix before saving: ${problems[0]}`);
    try {
      const saved = await api.saveProfile(draft, note.trim() || 'Edited', revs[active].revision);
      setRevs({ ...revs, [active]: saved });
      setStatus(`Saved revision ${saved.revision}`);
    } catch (e) {
      setStatus(`Save failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const switchTo = (t: OpponentType) => {
    if (dirty && !confirm('Discard unsaved changes to this opponent type?')) return;
    setActive(t);
  };
  const strengthRow = (s: Strength) => (
    <tr key={s}>
      <th scope="row" title={STRENGTH_LABELS[s]}>{STRENGTH_LABELS[s].split(' (')[0]} <span className="muted small">({STRENGTH_LABELS[s].split(' (')[1]}</span></th>
      {(['betPct', 'continuePct', 'raisePct'] as const).map((k) => (
        <td key={k}>
          <input type="number" min={0} max={100} step={1} value={a[k][s]} disabled={readOnly} aria-label={`${k} ${s}`}
            onChange={(e) => set((x) => void (x[k][s] = Number(e.target.value)))} />%
        </td>
      ))}
    </tr>
  );

  return (
    <div>
      <div className="toolbar">
        <h1>Opponent types</h1>
        <span className="spacer" />
        {status && <span className="status-msg" role="status">{status}</span>}
        {dirty && <span className="unsaved">Unsaved changes</span>}
      </div>
      <p className="muted">Simulated opponents play from these assumptions. Every practice hand records which revision it was played against, so editing a type never changes past results.</p>
      <div className="row" role="tablist" aria-label="Opponent type">
        {OPPONENT_TYPES.map((t) => (
          <button key={t} type="button" role="tab" aria-selected={t === active} className={t === active ? 'primary' : ''} onClick={() => switchTo(t)}>
            {revs[t].profile.name} <span className="muted">rev {revs[t].revision}</span>
          </button>
        ))}
      </div>
      {viewing && (
        <div className="alert warning">Viewing revision {viewing.revision} ({viewing.note}) — read-only. <button type="button" onClick={() => setViewing(null)}>Back to current</button></div>
      )}

      <div className="chart-grid-layout">
        <div>
          <section className="panel">
            <h2>Preflop</h2>
            <p className="muted small">Ranges are the strongest X% of starting hands, ranked by all-in equity against a random hand.</p>
            <h3 className="street-heading">Open first in (raise)</h3>
            <div className="pct-grid">
              {OPEN_GROUPS.map((g) => <PctInput key={g} label={GROUP_LABEL[g]} value={a.openPct[g]} disabled={readOnly} onChange={(v) => set((x) => void (x.openPct[g] = v))} />)}
            </div>
            <div className="pct-grid">
              <PctInput label="Also limp (just below the open range)" value={a.limpPct} disabled={readOnly} onChange={(v) => set((x) => void (x.limpPct = v))} />
              <PctInput label="3-bet vs one raise" value={a.threeBetPct} disabled={readOnly} onChange={(v) => set((x) => void (x.threeBetPct = v))} />
              <PctInput label="Call one raise (below the 3-bet range)" value={a.callOpenPct} disabled={readOnly} onChange={(v) => set((x) => void (x.callOpenPct = v))} />
              <PctInput label="Fold to a 3-bet (share of its opens)" value={a.foldToThreeBetPct} disabled={readOnly} onChange={(v) => set((x) => void (x.foldToThreeBetPct = v))} />
              <PctInput label="4-bet / stack off" value={a.fourBetPct} disabled={readOnly} onChange={(v) => set((x) => void (x.fourBetPct = v))} />
            </div>
            <div className="pct-grid">
              <PctInput label="Follow the study chart when one fits the spot" value={studyChartShare(a)} disabled={readOnly}
                onChange={(v) => set((x) => void (x.studyChartPct = v))} />
            </div>
            <p className="muted small">Otherwise the ranges above decide. Study charts exist for heads-up play and tournament tables of up to seven players.</p>
          </section>
          <section className="panel">
            <h2>Postflop</h2>
            <div className="pct-grid">
              <PctInput label="Flop c-bet as the preflop raiser" value={a.cbetPct} disabled={readOnly} onChange={(v) => set((x) => void (x.cbetPct = v))} />
              <PctInput label="Bet size (% of pot)" value={a.betSizePct} max={300} disabled={readOnly} onChange={(v) => set((x) => void (x.betSizePct = v))} />
            </div>
            <table className="library strength-table">
              <thead><tr><th>Hand strength</th><th>Bet when checked to</th><th>Continue vs a bet</th><th>Raise (of continues)</th></tr></thead>
              <tbody>{STRENGTHS.map(strengthRow)}</tbody>
            </table>
            <p className="muted small">{shown?.policyVersion === 3
              ? 'These baselines adjust for bet price, board texture, position, and the number of players in the pot. Bets mix several sizes for every hand strength, a hand that cannot lose on the river never folds, and the chips a short stack can actually contest decide its calls. In tournaments, payout pressure tightens calls against a covering stack, stacks of 10 BB or less shove, and each player has lasting traits (looser or tighter, more or less aggressive, more or less sticky).'
              : shown?.policyVersion === 2
              ? 'These baselines adjust for bet price, board texture, position, and the number of players in the pot. (Earlier policy 2 revision.)'
              : 'Strength measures what the opponent’s own cards add to the board.'}</p>
          </section>
        </div>
        <div>
          <section className="panel">
            <h2>Opening range preview</h2>
            <label className="inline">Position
              <select value={previewPos} onChange={(e) => setPreviewPos(e.target.value)}>
                {preflopOrder(6).filter((p) => p !== 'BB').map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
            <div className="legend">
              <span className="legend-item"><span className="swatch" style={{ background: RAISE_COLOR }} /> <strong>R</strong> Raise {preview.raise}%</span>
              <span className="legend-item"><span className="swatch" style={{ background: CALL_COLOR }} /> <strong>L</strong> Limp {preview.limp}%</span>
              <span className="legend-item"><span className="swatch" style={{ background: FOLD_COLOR }} /> <strong>F</strong> Fold</span>
            </div>
            <RangeGrid label={`${shown!.name} ${previewPos} opening range`} cell={(c) => {
              const v = preview.grid.get(c);
              return { background: v === 'raise' ? RAISE_COLOR : v === 'call' ? CALL_COLOR : FOLD_COLOR, text: v === 'raise' ? 'R' : v === 'call' ? 'L' : '', title: v ?? 'fold' };
            }} />
          </section>
          <section className="panel">
            <h2>Save</h2>
            <label className="stacked">Name<input value={draft.name} disabled={readOnly} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            <label className="stacked">Description<input value={draft.description} disabled={readOnly} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></label>
            <label className="stacked">Revision note<input value={note} disabled={readOnly} placeholder="What changed?" onChange={(e) => setNote(e.target.value)} /></label>
            {dirty && problems.length > 0 && <div className="alert error">{problems[0]}</div>}
            <div className="row">
              <button type="button" className="primary" disabled={!dirty || readOnly} onClick={save}>Save revision {revs[active].revision + 1}</button>
              {dirty && <button type="button" onClick={() => setDraft(structuredClone(revs[active].profile))}>Discard changes</button>}
            </div>
          </section>
          <section className="panel">
            <h2>Revisions</h2>
            <ol className="revision-list">
              {revisionList.map((r) => (
                <li key={r.revision} className={(viewing?.revision ?? revs[active].revision) === r.revision ? 'current' : ''}>
                  <button type="button" disabled={dirty} onClick={async () => setViewing(r.revision === revs[active].revision ? null : await api.getProfile(active, r.revision))}>
                    rev {r.revision}{r.revision === revs[active].revision ? ' (current)' : ''} · {r.savedAt.slice(0, 16).replace('T', ' ')} · {r.note}
                  </button>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </div>
  );
}
