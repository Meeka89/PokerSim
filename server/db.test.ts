import { mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUILT_IN_PRESETS, newHand } from '../src/engine/hand.ts';
import { HYPER_DEFAULTS } from '../src/engine/tournament.ts';
import { tournamentBankroll } from '../src/engine/tournamentBankroll.ts';
import { reviewPracticeDecision } from '../src/engine/practiceReview.ts';
import { replayHand } from '../src/engine/replay.ts';
import { Store } from './db.ts';

const dirs: string[] = [];
function tempFile() {
  const dir = mkdtempSync(join(tmpdir(), 'poker-'));
  dirs.push(dir);
  return join(dir, 'test.sqlite');
}
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('Store', () => {
  it('restores a live backup with hands, presets, chart revisions, and drill results', () => {
    const file = tempFile();
    const target = file + '.backup';
    const store = new Store(file);
    try {
      const settings = BUILT_IN_PRESETS[1].settings;
      const hand = newHand(settings, 'hyper');
      store.saveHand(hand);
      store.saveHand({ ...hand, label: 'second save' });
      store.savePreset({ id: 'hyper-preset', name: 'Hyper', settings, builtIn: false });
      const chartId = 'starter-cash-btn-vs-co';
      const original = store.getChart(chartId)!;
      const result = { chartId, chartRevision: original.revision, cards: ['Ah', 'Jd'] as [string, string], seed: 1, dealMode: 'all' as const, retryOf: null };
      store.recordDrillResult({ ...result, action: { kind: 'fold', to: null } }, 'departure');
      const archived = store.setAttemptArchived('departure', true);
      store.recordDrillResult({ ...result, action: { kind: 'call', to: null } }, 'supported');
      const updatedChart = store.saveChart({ ...original.chart, name: 'Updated BTN vs CO' }, 'Updated name', original.revision);
      const opponent = store.getProfile('rookie')!;
      const updatedOpponent = store.saveProfile({
        ...opponent.profile, assumptions: { ...opponent.profile.assumptions, limpPct: 30 },
      }, 'Wider limp range', opponent.revision);
      store.saveTournamentBankroll({ opening: 15000, targetBuyIns: 50 });
      execFileSync(process.execPath, [fileURLToPath(new URL('./backup.ts', import.meta.url)), target],
        { env: { ...process.env, POKER_DATA_FILE: file } });
      store.deleteHand(hand.id);
      const restored = new Store(target);
      try {
        expect(restored.getHand(hand.id)).toMatchObject({ revision: 2, hand: { label: 'second save' } });
        expect(restored.handRevisions(hand.id)).toHaveLength(2);
        expect(restored.listPresets()[0].settings).toEqual(settings);
        expect(restored.getChart(chartId)).toEqual(updatedChart);
        expect(restored.getChart(chartId, original.revision)).toEqual(original);
        expect(restored.getProfile('rookie')).toEqual(updatedOpponent);
        expect(restored.getProfile('rookie', 1)).toEqual(opponent);
        expect(restored.getTournamentBankroll()).toEqual({ opening: 15000, targetBuyIns: 50 });
        expect(restored.getAttempt('departure')).toMatchObject({
          chartRevision: original.revision, archivedAt: archived?.archivedAt, grade: { departure: 'action' },
        });
        expect(restored.drillCounts()).toMatchObject([{ chartId, chartRevision: original.revision, actionKey: 'call', count: 1 }]);
      } finally {
        restored.close();
      }
    } finally {
      store.close();
    }
  });

  it('counts a retried tournament start as one bankroll entry after reopening the file', () => {
    const file = tempFile();
    const settings = { opening: 10000, targetBuyIns: 40 };
    const store = new Store(file);
    try {
      store.saveTournamentBankroll(settings);
      const original = store.startTournament('bankroll-entry', HYPER_DEFAULTS);
      expect(store.startTournament('bankroll-entry', HYPER_DEFAULTS)).toEqual(original);
    } finally { store.close(); }
    const reopened = new Store(file);
    try {
      expect(reopened.getTournamentBankroll()).toEqual(settings);
      expect(reopened.listTournaments()).toHaveLength(1);
      expect(tournamentBankroll(reopened.listTournaments(), reopened.getTournamentBankroll())).toMatchObject({ spent: 200n });
    } finally { reopened.close(); }
  });

  it('re-grades a saved shove past the effective stack as the chart all-in on upgrade, leaving smaller raises alone', () => {
    const file = tempFile();
    let store = new Store(file);
    const settings = BUILT_IN_PRESETS.find((p) => p.settings.game.type === 'tournament')!.settings;
    // Hero on the CO with 15 BB and 22 against 10 BB stacks; the 10 BB chart shoves 22.
    const hand = { ...newHand({ ...settings, tableSize: 6 }, 'over-shove', '2026-12-07T00:00:00.000Z'), label: 'Over-shove' };
    const positions = replayHand(hand).positions;
    const seatOf = (name: string) => Number(Object.entries(positions).find(([, n]) => n === name)![0]);
    const hero = seatOf('CO');
    hand.seats.forEach((seat) => { seat.stack = seat.seat === hero ? 1500 : 1000; });
    Object.assign(hand, { heroSeat: hero, holeCards: { [hero]: ['2s', '2d'] }, actions: [
      { seat: seatOf('UTG'), type: 'fold' }, { seat: seatOf('HJ'), type: 'fold' }, { seat: hero, type: 'raise', to: 1500 },
      { seat: seatOf('BTN'), type: 'fold' }, { seat: seatOf('SB'), type: 'fold' }, { seat: seatOf('BB'), type: 'fold' }] });
    const chart = store.getChart('starter-mtt-10-co-open')!;
    const graded = reviewPracticeDecision({ ...hand, actions: hand.actions.slice(0, 2) }, replayHand({ ...hand, actions: hand.actions.slice(0, 2) }),
      hand.actions[2], { charts: [chart] })!;
    expect(graded).toMatchObject({ kind: 'chart', frequency: 100 });
    // What the earlier release saved for the same decision.
    hand.decisionReviews = [{ ...graded, frequency: 0, departure: 'sizing', chosen: 'All-in (15 BB)', explanation: 'Sizing departure.' }];
    store.saveHand(hand);
    store.db.exec('DELETE FROM schema_migrations WHERE version >= 24');
    store.close();

    store = new Store(file);
    try {
      const saved = store.getHand('over-shove')!;
      expect(saved.hand.decisionReviews![0]).toMatchObject({ frequency: 100, chosen: 'All-in (15 BB)', chart: { id: 'starter-mtt-10-co-open', revision: chart.revision } });
      expect(saved.hand.decisionReviews![0].departure).toBeUndefined();
      const revision = store.db.prepare('SELECT data FROM hand_revisions WHERE hand_id = ? AND revision = ?').get('over-shove', saved.revision) as { data: string };
      expect(JSON.parse(revision.data).decisionReviews[0].frequency).toBe(100);
    } finally { store.close(); }
  });

  it('persists hands, revisions, and presets across reopen', () => {
    const file = tempFile();
    const settings = BUILT_IN_PRESETS[0].settings;
    let store = new Store(file);
    const hand = newHand(settings, 'hand-1');
    hand.actions = [{ seat: 3, type: 'fold' }];
    store.saveHand(hand);
    store.saveHand({ ...hand, actions: [...hand.actions, { seat: 4, type: 'raise', to: 300 }] });
    store.savePreset({ id: 'p1', name: 'My preset', builtIn: false, settings });
    store.close();

    store = new Store(file);
    expect(store.schemaVersion()).toBe(26);
    const loaded = store.getHand('hand-1');
    expect(loaded?.revision).toBe(2);
    expect(loaded?.hand.actions).toEqual([{ seat: 3, type: 'fold' }, { seat: 4, type: 'raise', to: 300 }]);
    expect(store.handRevisions('hand-1').map((r) => r.revision)).toEqual([1, 2]);
    expect(store.listHands()[0]).toMatchObject({ id: 'hand-1', heroPosition: 'SB', status: 'partial', actionCount: 2 });
    expect(store.listPresets()[0].name).toBe('My preset');

    expect(store.deleteHand('hand-1')).toBe(true);
    expect(store.getHand('hand-1')).toBeNull();
    expect(store.handRevisions('hand-1').length).toBe(2); // history kept
    store.close();
  });

  it('upgrades the current opponent policy while retaining an edited historical revision', () => {
    const file = tempFile();
    const store = new Store(file);
    const revision = store.getProfile('rookie')!;
    const profile = { ...revision.profile, policyVersion: undefined,
      assumptions: { ...revision.profile.assumptions, limpPct: 28 } };
    const data = JSON.stringify(profile);
    store.db.prepare('UPDATE opponent_profiles SET data = ? WHERE id = ?').run(data, 'rookie');
    store.db.prepare('UPDATE opponent_profile_revisions SET data = ? WHERE profile_id = ? AND revision = 1').run(data, 'rookie');
    store.db.prepare('DELETE FROM schema_migrations WHERE version >= 18').run();
    store.close();
    const reopened = new Store(file);
    try {
      // Each upgrade adds a revision; the edited assumptions carry forward and every earlier revision keeps its policy.
      expect(reopened.getProfile('rookie', 2)).toMatchObject({ profile: { policyVersion: 2, assumptions: { limpPct: 28 } } });
      expect(reopened.getProfile('rookie')).toMatchObject({ revision: 3, profile: { policyVersion: 3, assumptions: { limpPct: 28 } } });
      expect(reopened.getProfile('rookie', 1)?.profile).toEqual(JSON.parse(data));
      // A database seeded with the current policy needs no upgrade revision.
      expect(reopened.getProfile('regular')?.revision).toBe(1);
    } finally { reopened.close(); }
  });

  it('adds the study-chart share to saved profiles and keeps the earlier revisions following the charts', () => {
    const file = tempFile();
    const store = new Store(file);
    for (const type of ['regular', 'unknown', 'rookie'] as const) {
      const { profile } = store.getProfile(type)!;
      const { studyChartPct: _, ...assumptions } = profile.assumptions;
      const data = JSON.stringify({ ...profile, assumptions });
      store.db.prepare('UPDATE opponent_profiles SET data = ? WHERE id = ?').run(data, type);
      store.db.prepare('UPDATE opponent_profile_revisions SET data = ? WHERE profile_id = ? AND revision = 1').run(data, type);
    }
    store.db.prepare('DELETE FROM schema_migrations WHERE version >= 19').run();
    store.close();
    const reopened = new Store(file);
    try {
      expect(['regular', 'unknown', 'rookie'].map((type) => {
        const current = reopened.getProfile(type)!;
        return [type, current.revision, current.profile.assumptions.studyChartPct, reopened.getProfile(type, 1)!.profile.assumptions.studyChartPct];
      })).toEqual([['regular', 2, 100, undefined], ['unknown', 2, 50, undefined], ['rookie', 2, 0, undefined]]);
      expect(reopened.profileRevisions('rookie')[0].note).toBe('Follows the study charts in 0% of preflop spots');
    } finally { reopened.close(); }
  });

  it('adds the maniac to a database saved with three opponent types and leaves the others alone', () => {
    const file = tempFile();
    const store = new Store(file);
    store.db.exec(`DELETE FROM opponent_profile_revisions WHERE profile_id = 'maniac'; DELETE FROM opponent_profiles WHERE id = 'maniac';
      DELETE FROM schema_migrations WHERE version >= 20;`);
    expect(store.listProfiles().map((p) => p.profile.id)).toEqual(['regular', 'unknown', 'rookie']);
    store.close();
    const reopened = new Store(file);
    try {
      expect(reopened.listProfiles().map((p) => [p.profile.id, p.revision])).toEqual([['regular', 1], ['unknown', 1], ['rookie', 1], ['maniac', 1]]);
      expect(reopened.getProfile('maniac')?.profile.assumptions).toMatchObject({ threeBetPct: 22, studyChartPct: 0 });
    } finally { reopened.close(); }
  });
});
