import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILT_IN_PRESETS, newHand } from '../src/engine/hand.ts';
import type { DrillResultInput } from '../src/engine/attempts.ts';
import { makeOption, matchChart, validateChart } from '../src/engine/charts.ts';
import { ConflictError, Store } from './db.ts';
import { createApp } from './main.ts';

const dirs: string[] = [];
const tempFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'poker-m2-'));
  dirs.push(dir);
  return join(dir, 'test.sqlite');
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const drill = (over: Partial<DrillResultInput> = {}): DrillResultInput => ({
  chartId: 'starter-cash-btn-vs-co', chartRevision: 1, cards: ['Ah', 'Jd'], action: { kind: 'call', to: null }, seed: 1, dealMode: 'all', retryOf: null, ...over,
});

function openBeforeStackUpdate(file: string) {
  const store = new Store(file);
  store.db.exec(`DELETE FROM chart_revisions WHERE note IN ('Heads-up study starter', 'Heads-up tournament study starter', '7-max tournament study starter', '7-max deep tournament study starter', '7-max 35 BB tournament study starter');
    UPDATE charts SET revision = revision - 1,
    (updated_at, data) = (SELECT saved_at, data FROM chart_revisions WHERE chart_id = charts.id AND revision = charts.revision - 1)
    WHERE id IN (SELECT chart_id FROM chart_revisions WHERE note = 'Tournament stack study update');
    DELETE FROM chart_revisions WHERE note IN ('Tournament stack study update', 'Tournament stack study starter');
    DELETE FROM charts WHERE id NOT IN (SELECT chart_id FROM chart_revisions);
    DELETE FROM schema_migrations WHERE version >= 9;`);
  return store;
}

function openBeforeStudyUpdate(file: string) {
  const store = openBeforeStackUpdate(file);
  store.db.exec(`UPDATE charts SET revision = revision - 1,
    (updated_at, data) = (SELECT saved_at, data FROM chart_revisions WHERE chart_id = charts.id AND revision = charts.revision - 1)
    WHERE id IN (SELECT chart_id FROM chart_revisions WHERE note = 'Low-stakes study update');
    DELETE FROM chart_revisions WHERE note IN ('Low-stakes study update', 'Low-stakes study starter');
    DELETE FROM charts WHERE id NOT IN (SELECT chart_id FROM chart_revisions);
    DELETE FROM schema_migrations WHERE version = 8;`);
  return store;
}

describe('charts and drills in the store', () => {
  it('archives only the linked departure after a chart-supported retry', () => {
    const store = new Store(':memory:');
    try {
      const fold = { kind: 'fold' as const, to: null };
      const source = drill({ action: fold });
      store.recordDrillResult(source, 'departure');
      store.recordDrillResult(source, 'other-departure');
      const retry = drill({ dealMode: 'retry', retryOf: 'departure' });
      expect(store.recordDrillResult({ ...retry, action: fold }, 'missed-retry')).toMatchObject({
        stored: 'attempt', reviewedAttemptIds: [],
      });
      expect(store.getAttempt('departure')?.archivedAt).toBeNull();
      expect(() => store.recordDrillResult({ ...retry, cards: ['As', 'Kd'] }, 'wrong-cards')).toThrow('saved departure');
      expect(store.drillCounts()).toHaveLength(0);
      expect(store.recordDrillResult(retry, 'supported-retry')).toMatchObject({
        stored: 'count', reviewedAttemptIds: ['departure', 'missed-retry'],
      });
      expect(store.getAttempt('departure')?.archivedAt).toEqual(expect.any(String));
      expect(store.getAttempt('missed-retry')?.archivedAt).toEqual(expect.any(String));
      expect(store.getAttempt('other-departure')?.archivedAt).toBeNull();
      expect(store.drillProgress()).toMatchObject([{ supported: 1, actionDepartures: 3, sizingDepartures: 0 }]);
      expect(store.recordDrillResult(retry, 'already-reviewed')).toMatchObject({
        stored: 'count', reviewedAttemptIds: [],
      });
    } finally {
      store.close();
    }
  });

  it('upgrades an existing tournament shove without rewriting earlier grades or revisions', () => {
    const file = tempFile();
    const id = 'starter-mtt-bb-vs-btn';
    const store = openBeforeStudyUpdate(file);
    const current = store.getChart(id)!;
    const chart = current.chart;
    chart.options = chart.options.map((o) => o.key === 'raise:2400' ? makeOption('raise', 2500) : o);
    for (const frequencies of Object.values(chart.frequencies)) {
      if (frequencies['raise:2400'] === undefined) continue;
      frequencies['raise:2500'] = frequencies['raise:2400'];
      delete frequencies['raise:2400'];
    }
    const prior = store.saveChart(chart, 'Existing chart', current.revision);
    store.recordDrillResult(drill({ chartId: id, chartRevision: prior.revision, cards: ['Ah', 'Ad'], action: { kind: 'fold', to: null } }), 'old-attempt');
    store.db.exec('ALTER TABLE drill_attempts DROP COLUMN archived_at; DELETE FROM schema_migrations WHERE version >= 4');
    store.close();

    const upgraded = new Store(file);
    try {
      const fixed = upgraded.getChart(id)!;
      expect(fixed.revision).toBe(prior.revision + 1);
      expect(fixed.chart.frequencies.AA).toEqual({ 'raise:2400': 100 });
      expect(fixed.chart.frequencies['77']['raise:2400']).toBe(50);
      expect(validateChart(fixed.chart)).toEqual([]);
      expect(upgraded.getChart(id, prior.revision)).toEqual(prior);
      expect(upgraded.getAttempt('old-attempt')).toMatchObject({
        archivedAt: null,
        chartRevision: prior.revision,
        grade: { options: expect.arrayContaining([expect.objectContaining({ key: 'raise:2500', frequency: 100 })]) },
      });
    } finally {
      upgraded.close();
    }
  });

  it('reuses the parsed chart list until a save, a delete, or a direct edit changes the charts', () => {
    const store = new Store(tempFile());
    try {
      const first = store.listCharts();
      const id = 'starter-mtt-7max-20-btn-vs-limpers-1';
      const original = first.find(({ chart }) => chart.id === id)!;
      expect(store.listCharts().find(({ chart }) => chart.id === id)).toBe(original);
      const saved = store.saveChart({ ...original.chart, name: 'Edited limp chart' }, 'edit', original.revision);
      expect(store.listCharts().find(({ chart }) => chart.id === id)).toMatchObject({ revision: saved.revision, chart: { name: 'Edited limp chart' } });
      store.deleteChart(id);
      expect(store.listCharts().some(({ chart }) => chart.id === id)).toBe(false);
      store.db.prepare('UPDATE charts SET deleted_at = NULL WHERE id = ?').run(id);
      expect(store.listCharts().some(({ chart }) => chart.id === id)).toBe(true);
    } finally { store.close(); }
  });

  it('corrects unedited multiway starter charts as a new revision and leaves edited ones alone', () => {
    const file = tempFile();
    let store = new Store(file);
    const fixed = 'starter-mtt-7max-20-btn-vs-limpers-2';
    const edited = 'starter-mtt-7max-20-co-vs-limpers-2';
    // Recreate the first release: A8s folded behind two limpers.
    const original = store.getChart(fixed, 1)!.chart;
    const oldVersion = { ...original, frequencies: { ...original.frequencies, A8s: { fold: 100 } } };
    store.db.prepare('UPDATE chart_revisions SET data = ? WHERE chart_id = ? AND revision = 1').run(JSON.stringify(oldVersion), fixed);
    store.db.prepare('UPDATE charts SET data = ? WHERE id = ?').run(JSON.stringify(oldVersion), fixed);
    const mine = store.getChart(edited, 1)!;
    store.saveChart({ ...mine.chart, name: 'My CO limp chart' }, 'my edit', 1);
    store.db.exec('DELETE FROM schema_migrations WHERE version >= 22');
    store.close();

    store = new Store(file);
    try {
      expect(store.getChart(fixed)).toMatchObject({ revision: 2, note: 'Multiway study update', chart: { frequencies: { A8s: { call: 100 } } } });
      expect(store.getChart(fixed, 1)?.chart.frequencies.A8s).toEqual({ fold: 100 });
      expect(store.getChart(edited)).toMatchObject({ revision: 2, note: 'my edit', chart: { name: 'My CO limp chart' } });
      // Charts that already match are not given a new revision.
      expect(store.getChart('starter-mtt-7max-20-bb-vs-limpers-1')?.revision).toBe(1);
    } finally { store.close(); }
  });

  it('adds the multiway charts at the new depths to a database seeded with the first four', () => {
    const file = tempFile();
    let store = new Store(file);
    // Recreate a schema 22 library: only 10, 20, 35 and 60 BB multiway charts.
    const added = store.listCharts().filter(({ note, chart }) => note === 'Multiway study starter' && chart.spot.gameType === 'tournament' &&
      [500, 1500, 2500, 5000, 10000].includes(chart.spot.depth) && chart.spot.scenario !== 'vs-limp' && chart.spot.scenario !== 'vs-iso');
    expect(added.length).toBeGreaterThan(400);
    const kept = 'starter-mtt-7max-25-btn-vs-limpers-1';
    for (const { chart } of added) {
      if (chart.id === kept) continue;
      store.db.prepare('DELETE FROM chart_revisions WHERE chart_id = ?').run(chart.id);
      store.db.prepare('DELETE FROM charts WHERE id = ?').run(chart.id);
    }
    // A chart the player already made for one of the new spots stays theirs.
    const mine = store.getChart(kept)!;
    store.saveChart({ ...mine.chart, name: 'My 25 BB limp chart' }, 'my edit', 1);
    store.db.exec('DELETE FROM schema_migrations WHERE version >= 23');
    store.close();

    store = new Store(file);
    try {
      const after = store.listCharts();
      expect(after.filter(({ note }) => note === 'Multiway study starter').length).toBe(831 - 1);
      expect(store.getChart(kept)).toMatchObject({ revision: 2, chart: { name: 'My 25 BB limp chart' } });
      expect(store.getChart('starter-mtt-6max-100-bb-vs-open-callers-2')?.chart.spot).toMatchObject({ depth: 10000, others: 2 });
    } finally { store.close(); }
  });

  it('upgrades a milestone 1 database: hands kept, starter charts seeded once', () => {
    const file = tempFile();
    // A database exactly as milestone 1 left it (schema version 1) with one hand.
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (1, '2026-11-28');
      CREATE TABLE hands (id TEXT PRIMARY KEY, origin_kind TEXT NOT NULL, source_hand_id TEXT, game_type TEXT NOT NULL, played_at TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, revision INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE hand_revisions (hand_id TEXT NOT NULL, revision INTEGER NOT NULL, saved_at TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (hand_id, revision));
      CREATE TABLE presets (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL, settings TEXT NOT NULL);`);
    const hand = { ...newHand(BUILT_IN_PRESETS[0].settings, 'old-hand'), heroSeat: 6, holeCards: { 6: ['Ah', 'Jd'] as [string, string] },
      actions: [{ seat: 3, type: 'fold' as const }, { seat: 4, type: 'fold' as const }, { seat: 5, type: 'raise' as const, to: 250 }, { seat: 6, type: 'call' as const }] };
    old.prepare("INSERT INTO hands VALUES ('old-hand','real',NULL,'cash','2026-11-28','x','x',NULL,1,?)").run(JSON.stringify(hand));
    old.close();

    let store = new Store(file);
    expect(store.schemaVersion()).toBe(27);
    expect(store.getHand('old-hand')?.hand.actions).toHaveLength(4);
    const charts = store.listCharts();
    // 879 single-raiser and blind charts, 813 multiway lines at every depth, 18 six-handed copies of the blind limp lines
    // and 111 six-handed copies of the deep opens, defenses and 3-bet replies.
    expect(charts).toHaveLength(1821);
    expect(charts.filter((c) => c.note === '6-max deep tournament study starter')).toHaveLength(111);
    expect(charts.every((c) => c.chart.provenance.kind === 'starter')).toBe(true);
    const multiway = charts.filter((c) => c.note === 'Multiway study starter');
    expect(multiway).toHaveLength(831);
    // The 1 and 2+ limper charts share every other key, so both seeded.
    expect(multiway.filter(({ chart: { spot } }) => spot.tableSize === 7 && spot.depth === 2000 && spot.heroPosition === 'BTN' &&
      spot.scenario === 'vs-limpers').map(({ chart }) => chart.spot.others).sort()).toEqual([1, 2]);
    // Observed decisions come from the library.
    expect(store.listDecisions()).toMatchObject([{ handId: 'old-hand', handClass: 'AJo', spot: { scenario: 'vs-open', villainPosition: 'CO' } }]);
    store.deleteChart('starter-cash-utg-open');
    store.close();

    store = new Store(file);
    expect(store.listCharts().some((c) => c.chart.id === 'starter-cash-utg-open')).toBe(false);
    expect(store.getChart('starter-cash-utg-open', 1)).not.toBeNull(); // revision kept
    store.close();
  });

  it('adds the requested stack depths without overwriting existing edits or historical drills', () => {
    const file = tempFile();
    const store = openBeforeStackUpdate(file);
    const btn = store.getChart('starter-mtt-10-btn-open')!;
    const historical = { chartId: btn.chart.id, chartRevision: btn.revision, cards: ['Ah', 'Ad'] as [string, string] };
    store.recordDrillResult(drill({ ...historical, action: { kind: 'fold', to: null } }), 'historical-fold');
    const sb = store.getChart('starter-mtt-10-sb-open')!;
    const edited = store.saveChart({ ...sb.chart, name: 'My 10 BB range' }, 'My update', sb.revision);
    const deletedId = 'starter-mtt-15-btn-open';
    store.deleteChart(deletedId);
    const custom = { ...btn.chart, id: 'my-20-bb-chart', spot: { ...btn.chart.spot, depth: 2000 } };
    store.saveChart(custom, 'Existing 20 BB chart', null);
    store.close();

    const upgraded = new Store(file);
    try {
      expect(upgraded.schemaVersion()).toBe(27);
      expect(upgraded.getChart(btn.chart.id)?.chart.frequencies.AA).toEqual({ 'raise:200': 50, 'raise:1000': 50 });
      expect(upgraded.getChart(btn.chart.id, btn.revision)).toEqual(btn);
      expect(upgraded.getAttempt('historical-fold')).toMatchObject({ chartRevision: 1,
        grade: { options: expect.arrayContaining([expect.objectContaining({ key: 'raise:1000', frequency: 100 })]) } });
      expect(upgraded.getChart(sb.chart.id)).toEqual(edited);
      expect(upgraded.getChart(deletedId)).toBeNull();
      expect(upgraded.getChart('starter-mtt-20-btn-open')).toBeNull();
      expect(upgraded.getChart(custom.id)?.chart.spot.depth).toBe(2000);
      expect(upgraded.getChart('starter-mtt-5-bb-vs-btn-jam')?.revision).toBe(1);
      expect(upgraded.getChart('starter-mtt-15-utg-open')?.revision).toBe(1);
    } finally {
      upgraded.close();
    }
    const reopened = new Store(file);
    try {
      expect(reopened.chartRevisions(btn.chart.id)).toHaveLength(2);
      expect(reopened.chartRevisions('starter-mtt-5-bb-vs-btn-jam')).toHaveLength(1);
    } finally {
      reopened.close();
    }
  });

  it('copies the deep seven-handed lines to six-handed seats with the same players behind, keeping existing charts', () => {
    const file = tempFile();
    let store = new Store(file);
    const lj = store.getChart('starter-mtt-7max-50-lj-open')!.chart;
    const utg = store.getChart('starter-mtt-6max-50-utg-open')!.chart;
    expect(utg.spot).toMatchObject({ gameType: 'tournament', tableSize: 6, depth: 5000, heroPosition: 'UTG', scenario: 'open' });
    expect(utg.name).toBe('6-max 50 BB · UTG first in');
    expect(utg.frequencies).toEqual(lj.frequencies);
    expect(utg.provenance.note).toContain('6-max UTG plays the 7-max LJ ranges');
    const defense = store.getChart('starter-mtt-6max-100-bb-vs-utg')!.chart;
    expect(defense.spot).toMatchObject({ tableSize: 6, heroPosition: 'BB', villainPosition: 'UTG', scenario: 'vs-open' });
    expect(defense.frequencies).toEqual(store.getChart('starter-mtt-7max-100-bb-vs-lj')!.chart.frequencies);
    expect(store.getChart('starter-mtt-6max-35-btn-vs-bb-3bet-jam')!.chart.frequencies)
      .toEqual(store.getChart('starter-mtt-7max-35-btn-vs-bb-3bet-jam')!.chart.frequencies);
    // 7-max UTG has no six-handed seat.
    expect(store.listCharts().filter(({ chart: { spot } }) => spot.gameType === 'tournament' && spot.tableSize === 6 && spot.depth >= 3500 &&
      ['open', 'vs-open', 'vs-3bet'].includes(spot.scenario))).toHaveLength(111);
    const match = matchChart(store.listCharts().map(({ chart }) => chart), { gameType: 'tournament', tableSize: 6, heroPosition: 'UTG',
      scenario: 'open', villainPosition: null, depth: 5000, openTo: null, threeBetTo: null });
    expect(match).toMatchObject({ chart: { id: 'starter-mtt-6max-50-utg-open' }, depthDifference: 0 });

    // Before the migration, a player's own chart at a copied spot stays and the copy is not added.
    store.db.exec(`DELETE FROM chart_revisions WHERE note = '6-max deep tournament study starter';
      DELETE FROM charts WHERE id NOT IN (SELECT chart_id FROM chart_revisions);
      DELETE FROM schema_migrations WHERE version >= 27;`);
    const mine = store.saveChart({ ...utg, id: 'my-6max-50-utg', name: 'My 50 BB UTG open', provenance: { kind: 'custom', note: 'My chart' } },
      'Existing chart', null);
    store.close();
    store = new Store(file);
    try {
      expect(store.schemaVersion()).toBe(27);
      expect(store.getChart(mine.chart.id)).toEqual(mine);
      expect(store.getChart('starter-mtt-6max-50-utg-open')).toBeNull();
      expect(store.getChart('starter-mtt-6max-50-hj-open')?.revision).toBe(1);
    } finally { store.close(); }
  });

  it('seeds heads-up charts once and preserves an existing chart and previous drill', () => {
    const file = tempFile();
    let store = new Store(file);
    const seeded = store.getChart('starter-hu-tournament-20-vs-limp')!;
    const seven = store.getChart('starter-mtt-7max-20-bb-vs-sb-limp')!;
    const deep = store.getChart('starter-mtt-7max-50-lj-open')!;
    const at35 = store.getChart('starter-mtt-7max-35-lj-open')!;
    const old = store.getChart('starter-hu-tournament-5-open')!;
    store.recordDrillResult(drill({ chartId: old.chart.id, chartRevision: old.revision, cards: ['As', 'Ah'],
      action: { kind: 'fold', to: null } }), 'old-heads-up-fold');
    store.db.exec(`DELETE FROM chart_revisions WHERE note IN ('Heads-up tournament study starter', '7-max tournament study starter', '7-max deep tournament study starter', '7-max 35 BB tournament study starter');
      DELETE FROM charts WHERE id NOT IN (SELECT chart_id FROM chart_revisions);
      DELETE FROM schema_migrations WHERE version >= 11;`);
    const custom = store.saveChart({ ...seeded.chart, id: 'custom-heads-up-check', name: 'My heads-up check',
      provenance: { kind: 'custom', note: 'My chart' } }, 'Existing chart', null);
    const customSeven = store.saveChart({ ...seven.chart, id: 'custom-seven-max-check', name: 'My 7-max check',
      provenance: { kind: 'custom', note: 'My chart' } }, 'Existing seven-handed chart', null);
    const customDeep = store.saveChart({ ...deep.chart, id: 'custom-seven-max-deep', name: 'My 50 BB LJ open',
      provenance: { kind: 'custom', note: 'My chart' } }, 'Existing deep chart', null);
    const custom35 = store.saveChart({ ...at35.chart, id: 'custom-seven-max-35', name: 'My 35 BB LJ open',
      provenance: { kind: 'custom', note: 'My chart' } }, 'Existing 35 BB chart', null);
    store.close();

    store = new Store(file);
    expect(store.schemaVersion()).toBe(27);
    expect(store.getChart('starter-hu-tournament-20-vs-limp')).toBeNull();
    expect(store.getChart(custom.chart.id)).toEqual(custom);
    expect(store.getChart(seven.chart.id)).toBeNull();
    expect(store.getChart(customSeven.chart.id)).toEqual(customSeven);
    expect(store.getChart('starter-mtt-7max-25-lj-open')?.revision).toBe(1);
    expect(store.getChart(deep.chart.id)).toBeNull();
    expect(store.getChart(customDeep.chart.id)).toEqual(customDeep);
    expect(store.getChart(at35.chart.id)).toBeNull();
    expect(store.getChart(custom35.chart.id)).toEqual(custom35);
    expect(store.getChart('starter-mtt-7max-35-btn-vs-bb-3bet-jam')?.revision).toBe(1);
    expect(store.getChart('starter-mtt-7max-100-lj-open')?.revision).toBe(1);
    expect(store.getAttempt('old-heads-up-fold')).toMatchObject({ chartId: old.chart.id, chartRevision: old.revision });
    expect(store.getChart(old.chart.id, old.revision)).toEqual(old);
    expect(store.getChart('starter-hu-tournament-25-vs-iso-jam')?.revision).toBe(1);
    store.recordDrillResult(drill({ chartId: custom.chart.id, chartRevision: 1, cards: ['3s', '2d'],
      action: { kind: 'check', to: null } }), 'new-heads-up-check');
    store.close();

    store = new Store(file);
    try {
      expect(store.chartRevisions(custom.chart.id)).toHaveLength(1);
      expect(store.drillCounts()).toEqual(expect.arrayContaining([
        expect.objectContaining({ chartId: custom.chart.id, handClass: '32o', actionKey: 'check', count: 1 }),
      ]));
    } finally {
      store.close();
    }
  });

  it('adds uncovered charts while preserving user edits, deleted charts, and historical grades', () => {
    const file = tempFile();
    const store = openBeforeStudyUpdate(file);
    const untouchedId = 'starter-cash-btn-vs-co';
    const original = store.getChart(untouchedId)!;
    store.recordDrillResult(drill({ action: { kind: 'fold', to: null } }), 'earlier-grade');
    const edited = store.getChart('starter-mtt-sb-open')!;
    const saved = store.saveChart({ ...edited.chart, name: 'My SB range' }, 'My revision', edited.revision);
    const deletedId = 'starter-cash-utg-open';
    store.deleteChart(deletedId);
    const existingSpot = { ...original.chart, id: 'my-chart', spot: { ...original.chart.spot, heroPosition: 'HJ', villainPosition: 'UTG' },
      provenance: { kind: 'custom' as const, note: 'My existing chart' } };
    store.saveChart(existingSpot, 'Existing custom spot', null);
    store.close();

    const upgraded = new Store(file);
    try {
      expect(upgraded.getChart(untouchedId)?.revision).toBe(original.revision + 1);
      expect(upgraded.getChart(untouchedId, original.revision)).toEqual(original);
      expect(upgraded.getAttempt('earlier-grade')).toMatchObject({ chartRevision: original.revision, grade: { departure: 'action' } });
      expect(upgraded.getChart(edited.chart.id)).toEqual(saved);
      expect(upgraded.getChart(deletedId)).toBeNull();
      expect(upgraded.getChart('starter-cash-hj-vs-utg')).toBeNull();
      expect(upgraded.getChart(existingSpot.id)?.chart.spot).toEqual(existingSpot.spot);
      expect(upgraded.getChart('starter-cash-bb-vs-utg')?.revision).toBe(1);
      expect(upgraded.getChart('starter-mtt-10-bb-vs-sb-jam')?.revision).toBe(1);
    } finally {
      upgraded.close();
    }
  });

  it('saves revisions, refuses stale saves, and keeps attempts on the revision they used', () => {
    const file = tempFile();
    let store = new Store(file);
    const starter = store.getChart('starter-cash-btn-vs-co')!;
    const r1 = store.getChart(starter.chart.id, 1)!;
    expect(r1.chart.frequencies.AJo).toEqual({ 'raise:800': 50, call: 50 });

    // A departure (folding AJo, which the chart never folds) is stored as a full attempt.
    const fold = store.recordDrillResult(drill({ action: { kind: 'fold', to: null } }), 'a1');
    expect(fold).toMatchObject({ stored: 'attempt', attemptId: 'a1', grade: { departure: 'action' } });
    // Supported actions only increment counts.
    expect(store.recordDrillResult(drill(), 'x').stored).toBe('count');
    expect(store.recordDrillResult(drill(), 'y').stored).toBe('count');
    expect(store.recordDrillResult(drill({ action: { kind: 'raise', to: 800 } }), 'z').stored).toBe('count');
    // Wrong sizing is a departure too.
    expect(store.recordDrillResult(drill({ action: { kind: 'raise', to: 1000 } }), 'a2').grade.departure).toBe('sizing');

    // Edit AJo to always fold and save revision 2.
    const edited = structuredClone(r1.chart);
    edited.name = 'Updated BTN vs CO';
    edited.frequencies.AJo = { fold: 100 };
    const editedRevision = store.saveChart(edited, 'Fold AJo', starter.revision);
    expect(editedRevision.revision).toBe(3);
    expect(() => store.saveChart(edited, 'stale', starter.revision)).toThrow(ConflictError);

    // The same fold is now supported under revision 2, but the old attempt still says revision 1.
    expect(store.recordDrillResult(drill({ chartRevision: editedRevision.revision, action: { kind: 'fold', to: null } }), 'b').stored).toBe('count');
    const archived = store.setAttemptArchived('a1', true);
    expect(archived?.archivedAt).toEqual(expect.any(String));
    expect(store.setAttemptArchived('a1', true)).toEqual(archived);
    store.close();

    store = new Store(file);
    const a1 = store.getAttempt('a1')!;
    expect(a1.archivedAt).toBe(archived?.archivedAt);
    expect(a1).toMatchObject({ chartRevision: 1, handClass: 'AJo', grade: { departure: 'action' } });
    expect(a1.grade.options.filter((o) => o.frequency > 0).map((o) => o.label)).toEqual(['Call', '3-bet to 8 BB']);
    expect(store.listAttempts().map((a) => a.id).sort()).toEqual(['a1', 'a2']);
    expect(store.listAttempts().find((a) => a.id === 'a1')?.archivedAt).toBe(archived?.archivedAt);
    expect(store.chartRevisions('starter-cash-btn-vs-co').map((r) => r.revision)).toEqual([3, 2, 1]);
    expect(store.getChart('starter-cash-btn-vs-co', 1)?.chart.frequencies.AJo).toEqual({ 'raise:800': 50, call: 50 });
    const counts = store.drillCounts();
    expect(counts.find((c) => c.chartRevision === 1 && c.actionKey === 'call')?.count).toBe(2);
    expect(counts.find((c) => c.chartRevision === editedRevision.revision && c.actionKey === 'fold')?.count).toBe(1);
    store.deleteChart(r1.chart.id);
    expect(store.drillProgress()).toEqual([
      {
        chartId: r1.chart.id, chartRevision: 1, chartName: r1.chart.name, spot: r1.chart.spot,
        supported: 3, actionDepartures: 1, sizingDepartures: 1,
      },
      {
        chartId: editedRevision.chart.id, chartRevision: editedRevision.revision, chartName: editedRevision.chart.name, spot: editedRevision.chart.spot,
        supported: 1, actionDepartures: 0, sizingDepartures: 0,
      },
    ]);
    expect(store.setAttemptArchived('a1', false)?.archivedAt).toBeNull();
    expect(store.getAttempt('a1')?.grade).toEqual(a1.grade);
    store.close();
  });
});

describe('chart and drill API', () => {
  it('validates charts and drill results', async () => {
    const store = new Store(':memory:');
    const app = createApp(store).listen(0, '127.0.0.1');
    try {
      await once(app, 'listening');
      const api = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api`;
      const call = (method: string, path: string, body?: unknown) => fetch(api + path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      const current = await (await call('GET', '/charts/starter-cash-btn-vs-co')).json();
      const chart = current.chart;
      expect(await (await call('GET', '/drills/progress')).json()).toEqual([]);

      const bad = structuredClone(chart);
      bad.frequencies.AA = { fold: 40 };
      const rejected = await call('PUT', '/charts/starter-cash-btn-vs-co', { chart: bad, note: 'x', baseRevision: 1 });
      expect(rejected.status).toBe(400);
      expect((await rejected.json()).error).toContain('AA adds up to 40%');

      const impossibleSpot = { ...chart, spot: { ...chart.spot, openTo: 150 } };
      expect((await call('PUT', '/charts/starter-cash-btn-vs-co', { chart: impossibleSpot, note: 'x', baseRevision: 1 })).status).toBe(400);

      const ok = await call('PUT', '/charts/starter-cash-btn-vs-co', { chart, note: 'same', baseRevision: current.revision });
      expect((await ok.json()).revision).toBe(current.revision + 1);
      expect((await call('PUT', '/charts/starter-cash-btn-vs-co', { chart, note: 'stale', baseRevision: current.revision })).status).toBe(409);
      expect((await (await call('GET', '/charts/starter-cash-btn-vs-co/revisions/1')).json()).revision).toBe(1);

      expect((await call('POST', '/drills', { ...drill(), cards: ['Ah', 'Ah'] })).status).toBe(400);
      expect((await call('POST', '/drills', drill({ chartRevision: 9 }))).status).toBe(404);
      expect((await call('POST', '/drills', drill({ action: { kind: 'raise', to: 300 } }))).status).toBe(400);
      const res = await (await call('POST', '/drills', drill({ action: { kind: 'fold', to: null } }))).json();
      expect(res.stored).toBe('attempt');
      expect((await (await call('GET', `/drills/attempts/${res.attemptId}`)).json()).chartRevision).toBe(1);
      expect(await (await call('GET', '/drills/attempts')).json()).toHaveLength(1);
      expect(await (await call('GET', '/drills/counts')).json()).toEqual([]);
      const progress = await (await call('GET', '/drills/progress')).json();
      expect(progress).toMatchObject([{
        chartId: chart.id, chartRevision: 1, spot: chart.spot,
        supported: 0, actionDepartures: 1, sizingDepartures: 0,
      }]);
      const attemptPath = `/drills/attempts/${res.attemptId}`;
      expect((await call('PATCH', attemptPath, { archived: 'yes' })).status).toBe(400);
      expect((await call('PATCH', '/drills/attempts/missing', { archived: true })).status).toBe(404);
      expect(await (await call('PATCH', attemptPath, { archived: true })).json()).toMatchObject({
        id: res.attemptId, archivedAt: expect.any(String),
      });
      expect(await (await call('GET', '/drills/progress')).json()).toEqual(progress);
      expect(await (await call('PATCH', attemptPath, { archived: false })).json()).toMatchObject({
        id: res.attemptId, archivedAt: null,
      });
      expect(await (await call('POST', '/drills', drill({ retryOf: res.attemptId, dealMode: 'retry' }))).json())
        .toMatchObject({ stored: 'count', reviewedAttemptIds: [res.attemptId] });
      expect(await (await call('GET', attemptPath)).json()).toMatchObject({ archivedAt: expect.any(String) });
    } finally {
      await new Promise<void>((done) => app.close(() => done()));
      store.close();
    }
  });
});
