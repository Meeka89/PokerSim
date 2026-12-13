/**
 * Local SQLite store. Schema changes are applied as numbered migrations so
 * that saved hands, presets, and (later) chart revisions and attempts survive
 * upgrades. Hands are stored as JSON documents with a format version, plus
 * an append-only revision history.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { migrateHand, migrateSettings } from '../src/engine/hand.ts';
import { stakesLabel } from '../src/engine/money.ts';
import { replayHand } from '../src/engine/replay.ts';
import type { GameSettings, HandAction, HandRecord, Preset, Reconsideration } from '../src/engine/types.ts';
import { cardLabel } from '../src/engine/cards.ts';
import { gradeAction, makeOption, optionKey, referenceTableSizes, type Chart, type ChartRevision } from '../src/engine/charts.ts';
import { preflopDecisions, type PreflopDecision } from '../src/engine/decisions.ts';
import { observeHand, type ObservedHand } from '../src/engine/observed.ts';
import { practiceResult, type PracticeResult } from '../src/engine/practiceResults.ts';
import { buildDrillHand, drillActionProblem } from '../src/engine/drill.ts';
import { starterCharts } from '../src/engine/starterCharts.ts';
import { actionKind, mixFromKeys, referenceMix, type TrendEvidence } from '../src/engine/trends.ts';
import { lowStakesCharts } from '../src/engine/lowStakesCharts.ts';
import { tournamentStackCharts } from '../src/engine/tournamentStackCharts.ts';
import { headsUpCharts } from '../src/engine/headsUpCharts.ts';
import { headsUpTournamentCharts } from '../src/engine/headsUpTournamentCharts.ts';
import { sevenMaxTournamentCharts, withSevenMaxCallRanges } from '../src/engine/sevenMaxTournamentCharts.ts';
import { SEVEN_MAX_CALL_RANGES } from '../src/engine/sevenMaxTournamentCalls.ts';
import { sevenMaxDeepTournamentCharts, sixMaxDeepTournamentCharts } from '../src/engine/sevenMaxDeepTournamentCharts.ts';
import { multiwayCharts, sixMaxBlindLimpCharts } from '../src/engine/multiwayCharts.ts';
import { SEVEN_MAX_35_CALL_RANGES } from '../src/engine/sevenMax35TournamentCalls.ts';
import { reviewIcmSpot, type IcmAttempt, type IcmChoice, type IcmPracticeInput } from '../src/engine/icmPractice.ts';
import { legacyChartReference, reconsiderDecision, regradeSizingDepartures, reviewsForReplay } from '../src/engine/practiceReview.ts';
import type { DecisionReferences } from '../src/engine/postflopReview.ts';
import { randomSeed } from '../src/engine/drill.ts';
import {
  actInTournament, dealTournamentHand, enterTournamentLate, newTournament, playOutTournament, simulateRegistrationRounds, tournamentSummary, tournamentView,
  type Tournament, type TournamentConfig, type TournamentProfiles, type TournamentSummary, type TournamentView,
} from '../src/engine/tournament.ts';
import type { TournamentBankrollSettings } from '../src/engine/tournamentBankroll.ts';
import { eventStats, type EventStats } from '../src/engine/tournamentStats.ts';
import { exportTournamentHandsForReview } from '../src/engine/handExport.ts';
import { reviewTournamentHands, type TournamentHandSelection, type TournamentReviewHand } from '../src/engine/tournamentReview.ts';
import { CURRENT_POLICY, defaultProfiles, STUDY_CHART_DEFAULTS, type OpponentProfile, type ProfileRevision } from '../src/engine/opponents.ts';
import { OPPONENT_LABEL } from '../src/engine/sim.ts';
import { OPPONENT_TYPES, type OpponentType } from '../src/engine/types.ts';
import type { DrillAttempt, DrillCount, DrillProgress, DrillResult, DrillResultInput } from '../src/engine/attempts.ts';

export class ConflictError extends Error {}
export class NotFoundError extends Error {}
export class InvalidDrillError extends Error {}

type Migration = string | ((db: DatabaseSync) => void);

function installStudyCharts(db: DatabaseSync, charts: Chart[], originals: Chart[], notes: { insert: string; update: string },
  previousSeed: (row: { id: string; revision: number; note: string }) => boolean) {
  // Read only each chart's spot: parsing every full chart (169 hands of frequencies) here made each migration slow.
  const rows = db.prepare(`SELECT c.id, c.created_at, c.deleted_at, c.revision, r.note, json_extract(r.data, '$.spot') AS spot
    FROM charts c JOIN chart_revisions r ON r.chart_id = c.id AND r.revision = c.revision`).all() as
    { id: string; created_at: string; deleted_at: string | null; revision: number; note: string; spot: string }[];
  const currentData = db.prepare('SELECT data FROM chart_revisions WHERE chart_id = ? AND revision = ?');
  const byId = new Map(rows.map((row) => [row.id, row]));
  const originalById = new Map(originals.map((chart) => [chart.id, chart]));
  const key = ({ gameType, tableSize, heroPosition, scenario, villainPosition, depth, openTo, threeBetTo, others }: Chart['spot']) =>
    JSON.stringify([gameType, tableSize, heroPosition, scenario, villainPosition, depth, openTo, threeBetTo, others ?? null]);
  const occupied = new Set(rows.filter((row) => !row.deleted_at).map((row) => key(JSON.parse(row.spot) as Chart['spot'])));
  const content = ({ name, spot, options, frequencies, provenance }: Chart) => ({ name, spot, options, frequencies, provenance });
  const insert = db.prepare('INSERT INTO charts (id, created_at, updated_at, revision, data) VALUES (?,?,?,1,?)');
  const update = db.prepare('UPDATE charts SET updated_at=?, revision=?, data=? WHERE id=?');
  const revisionRow = db.prepare('INSERT INTO chart_revisions (chart_id, revision, saved_at, note, data) VALUES (?,?,?,?,?)');
  for (const chart of charts) {
    const row = byId.get(chart.id);
    if (row) {
      const original = originalById.get(chart.id);
      if (row.deleted_at || !original || !previousSeed(row)) continue;
      const current = content(JSON.parse((currentData.get(row.id, row.revision) as { data: string }).data));
      if (!isDeepStrictEqual(current, content(original)) || isDeepStrictEqual(current, content(chart))) continue;
      const data = JSON.stringify({ ...chart, createdAt: row.created_at });
      update.run(chart.updatedAt, row.revision + 1, data, chart.id);
      revisionRow.run(chart.id, row.revision + 1, chart.updatedAt, notes.update, data);
    } else if (!occupied.has(key(chart.spot))) {
      const data = JSON.stringify(chart);
      insert.run(chart.id, chart.createdAt, chart.updatedAt, data);
      revisionRow.run(chart.id, 1, chart.updatedAt, notes.insert, data);
      occupied.add(key(chart.spot));
    }
  }
}

const MIGRATIONS: Migration[] = [
  // 1: hands, hand revisions, presets
  `CREATE TABLE hands (
     id TEXT PRIMARY KEY,
     origin_kind TEXT NOT NULL,
     source_hand_id TEXT,
     game_type TEXT NOT NULL,
     played_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     deleted_at TEXT,
     revision INTEGER NOT NULL,
     data TEXT NOT NULL
   );
   CREATE TABLE hand_revisions (
     hand_id TEXT NOT NULL REFERENCES hands(id),
     revision INTEGER NOT NULL,
     saved_at TEXT NOT NULL,
     data TEXT NOT NULL,
     PRIMARY KEY (hand_id, revision)
   );
   CREATE TABLE presets (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     created_at TEXT NOT NULL,
     settings TEXT NOT NULL
   );`,
  // 2: reference charts with revisions, drill attempts, and drill counts
  `CREATE TABLE charts (
     id TEXT PRIMARY KEY,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     deleted_at TEXT,
     revision INTEGER NOT NULL,
     data TEXT NOT NULL
   );
   CREATE TABLE chart_revisions (
     chart_id TEXT NOT NULL REFERENCES charts(id),
     revision INTEGER NOT NULL,
     saved_at TEXT NOT NULL,
     note TEXT NOT NULL,
     data TEXT NOT NULL,
     PRIMARY KEY (chart_id, revision)
   );
   CREATE TABLE drill_attempts (
     id TEXT PRIMARY KEY,
     chart_id TEXT NOT NULL,
     chart_revision INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     retry_of TEXT,
     data TEXT NOT NULL,
     FOREIGN KEY (chart_id, chart_revision) REFERENCES chart_revisions(chart_id, revision)
   );
   CREATE TABLE drill_counts (
     chart_id TEXT NOT NULL,
     chart_revision INTEGER NOT NULL,
     hand_class TEXT NOT NULL,
     action_key TEXT NOT NULL,
     count INTEGER NOT NULL,
     last_at TEXT NOT NULL,
     PRIMARY KEY (chart_id, chart_revision, hand_class, action_key),
     FOREIGN KEY (chart_id, chart_revision) REFERENCES chart_revisions(chart_id, revision)
   );`,
  // 3: seed the illustrative starter charts once (deleting one later does not bring it back)
  (db) => {
    const now = new Date().toISOString();
    for (const chart of starterCharts(now)) {
      const data = JSON.stringify(chart);
      db.prepare('INSERT INTO charts (id, created_at, updated_at, revision, data) VALUES (?,?,?,1,?)').run(chart.id, now, now, data);
      db.prepare('INSERT INTO chart_revisions (chart_id, revision, saved_at, note, data) VALUES (?,1,?,?,?)').run(chart.id, now, 'Illustrative starter range', data);
    }
  },
  // 4: the big blind's ante reduces its available raise-to from 25 BB to 24 BB.
  (db) => {
    const id = 'starter-mtt-bb-vs-btn';
    const row = db.prepare('SELECT data, revision FROM charts WHERE id = ? AND deleted_at IS NULL').get(id) as
      { data: string; revision: number } | undefined;
    if (!row) return;
    const chart = JSON.parse(row.data) as Chart;
    if (chart.spot.gameType !== 'tournament' || chart.spot.heroPosition !== 'BB' ||
        chart.spot.depth !== 2500 || !chart.options.some((o) => o.key === 'raise:2500')) return;
    const shove = makeOption('raise', 2400);
    chart.options = chart.options.filter((o) => o.key !== 'raise:2500');
    if (!chart.options.some((o) => o.key === shove.key)) chart.options.push(shove);
    for (const frequencies of Object.values(chart.frequencies)) {
      const moved = frequencies['raise:2500'];
      if (moved !== undefined) frequencies[shove.key] = (frequencies[shove.key] ?? 0) + moved;
      delete frequencies['raise:2500'];
    }
    chart.updatedAt = new Date().toISOString();
    const data = JSON.stringify(chart);
    const revision = row.revision + 1;
    db.prepare('UPDATE charts SET updated_at=?, revision=?, data=? WHERE id=?').run(chart.updatedAt, revision, data, id);
    db.prepare('INSERT INTO chart_revisions (chart_id, revision, saved_at, note, data) VALUES (?,?,?,?,?)')
      .run(id, revision, chart.updatedAt, 'Adjusted the all-in size for the big-blind ante', data);
  },
  // 5: archive reviewed departures separately from their original grades.
  'ALTER TABLE drill_attempts ADD COLUMN archived_at TEXT',
  // 6: retry chains are walked by retry_of when a hand is answered correctly.
  'CREATE INDEX IF NOT EXISTS drill_attempts_retry_of ON drill_attempts (retry_of)',
  // 7: simulated opponent types with revisions, seeded with the three defaults.
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS opponent_profiles (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS opponent_profile_revisions (
        profile_id TEXT NOT NULL REFERENCES opponent_profiles(id), revision INTEGER NOT NULL, saved_at TEXT NOT NULL, note TEXT NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY (profile_id, revision));
      CREATE INDEX IF NOT EXISTS hands_source_hand_id ON hands (source_hand_id);`);
    const now = new Date().toISOString();
    for (const p of defaultProfiles(now)) {
      const data = JSON.stringify(p);
      db.prepare('INSERT OR IGNORE INTO opponent_profiles (id, revision, updated_at, data) VALUES (?,1,?,?)').run(p.id, now, data);
      db.prepare('INSERT OR IGNORE INTO opponent_profile_revisions (profile_id, revision, saved_at, note, data) VALUES (?,1,?,?,?)').run(p.id, now, 'Default assumptions', data);
    }
  },
  // 8: expand the starter library and append revisions to unedited starter charts.
  (db) => {
    const now = new Date().toISOString();
    installStudyCharts(db, lowStakesCharts(now), starterCharts(now), { insert: 'Low-stakes study starter', update: 'Low-stakes study update' },
      (row) => (row.revision === 1 && row.note === 'Illustrative starter range') ||
        (row.id === 'starter-mtt-bb-vs-btn' && row.revision === 2 && row.note === 'Adjusted the all-in size for the big-blind ante'));
  },
  // 9: add the 5, 10, 15, and 20 BB tournament groups as new chart revisions.
  (db) => {
    const now = new Date().toISOString();
    installStudyCharts(db, tournamentStackCharts(now), lowStakesCharts(now), { insert: 'Tournament stack study starter', update: 'Tournament stack study update' },
      (row) => row.revision === 1 && row.note === 'Low-stakes study starter');
  },
  // 10: seed the two-player cash and tournament charts.
  (db) => {
    installStudyCharts(db, headsUpCharts(new Date().toISOString()), [], { insert: 'Heads-up study starter', update: '' }, () => false);
  },
  // 11: add the heads-up tournament limp and raise lines at 15, 20, and 25 BB.
  (db) => {
    installStudyCharts(db, headsUpTournamentCharts(new Date().toISOString()), [], { insert: 'Heads-up tournament study starter', update: '' }, () => false);
  },
  // 12: add seven-handed tournament study charts as independent revisions.
  (db) => {
    const charts = withSevenMaxCallRanges(sevenMaxTournamentCharts(new Date().toISOString()), SEVEN_MAX_CALL_RANGES);
    installStudyCharts(db, charts, [], { insert: '7-max tournament study starter', update: '' }, () => false);
  },
  // 13: add the 50 and 100 BB seven-handed tournament charts.
  (db) => {
    installStudyCharts(db, sevenMaxDeepTournamentCharts(new Date().toISOString(), [50, 100]), [],
      { insert: '7-max deep tournament study starter', update: '' }, () => false);
  },
  // 14: add the 35 BB opening, defense, re-raise and blind-shove lines.
  (db) => {
    const charts = withSevenMaxCallRanges(sevenMaxDeepTournamentCharts(new Date().toISOString(), [35]), SEVEN_MAX_35_CALL_RANGES);
    installStudyCharts(db, charts, [], { insert: '7-max 35 BB tournament study starter', update: '' }, () => false);
  },
  // 15: retain the inputs and reference used for each payout practice decision.
  `CREATE TABLE IF NOT EXISTS icm_attempts (
    id TEXT PRIMARY KEY,
    saved_at TEXT NOT NULL,
    data TEXT NOT NULL
  );`,
  // 16: retain each tournament and the live hand needed to resume play.
  `CREATE TABLE IF NOT EXISTS tournaments (
    id TEXT PRIMARY KEY,
    revision INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    data TEXT NOT NULL
  );`,
  // 17: keep the simulated opening balance and the player's buy-in target in the backup.
  `CREATE TABLE IF NOT EXISTS tournament_bankroll (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    opening_cents INTEGER,
    target_buy_ins INTEGER
  );`,
  // 18: enable contextual play for new hands and retain the legacy policy for pinned profile revisions.
  (db) => {
    const rows = db.prepare('SELECT id, revision, data FROM opponent_profiles').all() as { id: string; revision: number; data: string }[];
    const now = new Date().toISOString();
    for (const row of rows) {
      const profile = JSON.parse(row.data) as OpponentProfile;
      // Profiles seeded with a later policy are already contextual.
      if ((profile.policyVersion ?? 1) >= 2) continue;
      const data = JSON.stringify({ ...profile, policyVersion: 2, updatedAt: now });
      const revision = row.revision + 1;
      db.prepare('UPDATE opponent_profiles SET revision = ?, updated_at = ?, data = ? WHERE id = ?').run(revision, now, data, row.id);
      db.prepare('INSERT INTO opponent_profile_revisions (profile_id, revision, saved_at, note, data) VALUES (?,?,?,?,?)')
        .run(row.id, revision, now, 'Contextual bets and calls', data);
    }
  },
  // 19: only regulars always follow the study charts preflop; earlier revisions keep following them every time.
  (db) => {
    const rows = db.prepare('SELECT id, revision, data FROM opponent_profiles').all() as { id: OpponentType; revision: number; data: string }[];
    const now = new Date().toISOString();
    for (const row of rows) {
      const profile = JSON.parse(row.data) as OpponentProfile;
      const share = STUDY_CHART_DEFAULTS[row.id];
      if (share === undefined || profile.assumptions.studyChartPct !== undefined) continue;
      const data = JSON.stringify({ ...profile, assumptions: { ...profile.assumptions, studyChartPct: share }, updatedAt: now });
      const revision = row.revision + 1;
      db.prepare('UPDATE opponent_profiles SET revision = ?, updated_at = ?, data = ? WHERE id = ?').run(revision, now, data, row.id);
      db.prepare('INSERT INTO opponent_profile_revisions (profile_id, revision, saved_at, note, data) VALUES (?,?,?,?,?)')
        .run(row.id, revision, now, `Follows the study charts in ${share}% of preflop spots`, data);
    }
  },
  // 20: add the maniac, a loose-aggressive recreational type.
  (db) => {
    const now = new Date().toISOString();
    const maniac = defaultProfiles(now).find((profile) => profile.id === 'maniac')!;
    const data = JSON.stringify(maniac);
    db.prepare('INSERT OR IGNORE INTO opponent_profiles (id, revision, updated_at, data) VALUES (?,1,?,?)').run(maniac.id, now, data);
    db.prepare('INSERT OR IGNORE INTO opponent_profile_revisions (profile_id, revision, saved_at, note, data) VALUES (?,1,?,?,?)')
      .run(maniac.id, now, 'Default assumptions', data);
  },
  // 21: add multiway lines (limpers, raises over limpers, opens with callers, cold 4-bets) and six-handed blind limp lines.
  (db) => {
    const now = new Date().toISOString();
    const sevenMax = [...withSevenMaxCallRanges(sevenMaxTournamentCharts(now), SEVEN_MAX_CALL_RANGES),
      ...sevenMaxDeepTournamentCharts(now, [50, 100]), ...withSevenMaxCallRanges(sevenMaxDeepTournamentCharts(now, [35]), SEVEN_MAX_35_CALL_RANGES)];
    installStudyCharts(db, [...multiwayCharts(now), ...sixMaxBlindLimpCharts(sevenMax)], [],
      { insert: 'Multiway study starter', update: '' }, () => false);
  },
  // 22: correct multiway ranges where a hand that raised part of the time lost its calls, as a new revision of each
  // unedited starter chart. Edited and deleted charts, and every earlier revision, stay as they are.
  (db) => {
    const now = new Date().toISOString();
    const rows = db.prepare(`SELECT c.id, c.revision, c.created_at, c.deleted_at, r.note, r.data FROM charts c
      JOIN chart_revisions r ON r.chart_id = c.id AND r.revision = c.revision WHERE r.note = 'Multiway study starter'`).all() as
      { id: string; revision: number; created_at: string; deleted_at: string | null; note: string; data: string }[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const update = db.prepare('UPDATE charts SET updated_at=?, revision=?, data=? WHERE id=?');
    const revision = db.prepare('INSERT INTO chart_revisions (chart_id, revision, saved_at, note, data) VALUES (?,?,?,?,?)');
    for (const chart of multiwayCharts(now)) {
      const row = byId.get(chart.id);
      if (!row || row.deleted_at || row.revision !== 1) continue;
      const current = JSON.parse(row.data) as Chart;
      if (isDeepStrictEqual(current.options, chart.options) && isDeepStrictEqual(current.frequencies, chart.frequencies)) continue;
      const data = JSON.stringify({ ...chart, createdAt: row.created_at });
      update.run(now, 2, data, chart.id);
      revision.run(chart.id, 2, now, 'Multiway study update', data);
    }
  },
  // 23: chart the multiway lines at every tournament depth (5, 15, 25, 50 and 100 BB join 10, 20, 35 and 60).
  // Existing spots, edited or deleted, are left alone.
  (db) => {
    installStudyCharts(db, multiwayCharts(new Date().toISOString()), [], { insert: 'Multiway study starter', update: '' }, () => false);
  },
  // 24: a raise past the effective stack is the chart's all-in. Re-grade saved preflop sizing departures that were raises
  // against the chart revision each used, in the hand and its current revision (reviews are derived, not entered).
  (db) => {
    const rows = db.prepare(`SELECT h.id, h.revision, h.data FROM hands h WHERE h.deleted_at IS NULL AND h.data LIKE '%"departure":"sizing"%'`).all() as
      { id: string; revision: number; data: string }[];
    const chartRow = db.prepare('SELECT data, revision, saved_at, note FROM chart_revisions WHERE chart_id = ? AND revision = ?');
    const chartFor = (id: string, revision: number) => {
      const row = chartRow.get(id, revision) as { data: string; revision: number; saved_at: string; note: string } | undefined;
      return row ? { chart: JSON.parse(row.data) as Chart, revision: row.revision, savedAt: row.saved_at, note: row.note } : null;
    };
    const updateHand = db.prepare('UPDATE hands SET data = ? WHERE id = ?');
    const updateRevision = db.prepare('UPDATE hand_revisions SET data = ? WHERE hand_id = ? AND revision = ?');
    for (const row of rows) {
      const hand = JSON.parse(row.data) as HandRecord;
      const reviews = regradeSizingDepartures(hand, chartFor);
      if (!reviews) continue;
      const data = JSON.stringify({ ...hand, decisionReviews: reviews });
      updateHand.run(data, row.id);
      updateRevision.run(data, row.id, row.revision);
    }
  },
  // 25: opponent policy 3 as a new revision of every type, keeping its assumptions. Earlier revisions, and the events and
  // hands pinned to them, keep the policy they were played with.
  (db) => {
    const rows = db.prepare('SELECT id, revision, data FROM opponent_profiles').all() as { id: string; revision: number; data: string }[];
    const now = new Date().toISOString();
    for (const row of rows) {
      const profile = JSON.parse(row.data) as OpponentProfile;
      if ((profile.policyVersion ?? 1) >= CURRENT_POLICY) continue;
      const data = JSON.stringify({ ...profile, policyVersion: CURRENT_POLICY, updatedAt: now });
      const revision = row.revision + 1;
      db.prepare('UPDATE opponent_profiles SET revision = ?, updated_at = ?, data = ? WHERE id = ?').run(revision, now, data, row.id);
      db.prepare('INSERT INTO opponent_profile_revisions (profile_id, revision, saved_at, note, data) VALUES (?,?,?,?,?)')
        .run(row.id, revision, now, 'Policy 3: calls covering shoves on the chips at stake, sees locked boards, mixes bet sizes, weighs payout pressure, and gives tournament players their own traits', data);
    }
  },
  // 26: second tries at a saved hand's decisions, and the charts pinned for flashcard study. Logged hands need no change:
  // a hand without a selection was picked for review.
  `CREATE TABLE IF NOT EXISTS reconsiderations (
    id TEXT PRIMARY KEY,
    hand_id TEXT NOT NULL,
    hand_revision INTEGER NOT NULL,
    action_index INTEGER NOT NULL,
    saved_at TEXT NOT NULL,
    data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reconsiderations_hand ON reconsiderations (hand_id, saved_at);
  CREATE TABLE IF NOT EXISTS study_pins (
    chart_id TEXT PRIMARY KEY,
    pinned_at TEXT NOT NULL
  );`,
  // 27: six-handed tournament opens, defenses and 3-bet replies at 35, 50 and 100 BB, copied from the seven-handed seat
  // with the same players behind. Spots that already hold one of the player's charts are left alone.
  (db) => {
    const now = new Date().toISOString();
    const sevenMax = [...sevenMaxDeepTournamentCharts(now, [50, 100]),
      ...withSevenMaxCallRanges(sevenMaxDeepTournamentCharts(now, [35]), SEVEN_MAX_35_CALL_RANGES)];
    installStudyCharts(db, sixMaxDeepTournamentCharts(sevenMax), [], { insert: '6-max deep tournament study starter', update: '' }, () => false);
  },
];

interface StoredAttempt {
  data: string;
  archived_at: string | null;
}

function readAttempt(row: StoredAttempt): DrillAttempt {
  return { ...JSON.parse(row.data), archivedAt: row.archived_at };
}

export interface HandSummary {
  id: string;
  label: string;
  originKind: string;
  gameType: string;
  stakes: string;
  playedAt: string | null;
  updatedAt: string;
  revision: number;
  heroPosition: string;
  heroCards: string;
  status: string;
  issueCount: number;
  actionCount: number;
  hasDecisionPoint: boolean;
  /** For practice hands: the logged hand they started from. */
  sourceHandId: string | null;
  /** For simulated hands: opponent types faced, e.g. "Rookie". */
  opponentTypes: string[];
  /** Hero's net result in units when the hand is over and resolved. */
  heroNet: number | null;
  bigBlind: number;
  tournamentId: string | null;
  /** Logged hands: picked for review or part of a full session. */
  selection: 'picked' | 'session' | null;
  /** Saved second tries at this hand's decisions. */
  reconsiderations: number;
}

export class Store {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate() {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const row = this.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null };
    const current = row.v ?? 0;
    MIGRATIONS.forEach((sql, i) => {
      const version = i + 1;
      if (version <= current) return;
      this.db.exec('BEGIN');
      try {
        if (typeof sql === 'string') this.db.exec(sql);
        else sql(this.db);
        this.db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(version, new Date().toISOString());
        this.db.exec('COMMIT');
      } catch (e) {
        this.db.exec('ROLLBACK');
        throw e;
      }
    });
  }

  schemaVersion(): number {
    return (this.db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number }).v;
  }

  close() {
    this.db.close();
  }

  listIcmAttempts(): IcmAttempt[] {
    const rows = this.db.prepare('SELECT data FROM icm_attempts ORDER BY saved_at DESC, rowid DESC LIMIT 50').all() as { data: string }[];
    return rows.map((row) => JSON.parse(row.data) as IcmAttempt);
  }

  listTournaments(): TournamentSummary[] {
    const rows = this.db.prepare('SELECT data FROM tournaments ORDER BY updated_at DESC, rowid DESC').all() as { data: string }[];
    return rows.map((row) => tournamentSummary(JSON.parse(row.data) as Tournament));
  }

  /** Per-event results and decision agreement, from each event and the player's own hands in it. */
  tournamentStats(): EventStats[] {
    const hands = this.db.prepare(`SELECT json_extract(data, '$.origin.start.tournamentId') AS tournamentId, json_extract(data, '$.heroSeat') AS heroSeat,
      json_extract(data, '$.actions') AS actions, json_extract(data, '$.decisionReviews') AS reviews, json_extract(data, '$.createdAt') AS createdAt FROM hands
      WHERE deleted_at IS NULL AND json_extract(data, '$.origin.kind') = 'simulated' AND json_extract(data, '$.origin.start.kind') = 'tournament'`)
      .all() as { tournamentId: string; heroSeat: number; actions: string; reviews: string | null; createdAt: string | null }[];
    return eventStats(this.listTournaments(), hands.map((row) => ({
      tournamentId: row.tournamentId, heroSeat: row.heroSeat, actions: JSON.parse(row.actions), ...(row.createdAt ? { createdAt: row.createdAt } : {}),
      ...(row.reviews ? { decisionReviews: JSON.parse(row.reviews) } : {}),
    })));
  }

  getTournamentBankroll(): TournamentBankrollSettings {
    const saved = this.db.prepare('SELECT opening_cents AS opening, target_buy_ins AS targetBuyIns FROM tournament_bankroll WHERE id = 1').get();
    return saved ? saved as unknown as TournamentBankrollSettings : { opening: null, targetBuyIns: null };
  }

  saveTournamentBankroll(settings: TournamentBankrollSettings): TournamentBankrollSettings {
    this.db.prepare(`INSERT INTO tournament_bankroll (id, opening_cents, target_buy_ins) VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET opening_cents = excluded.opening_cents, target_buy_ins = excluded.target_buy_ins`)
      .run(settings.opening, settings.targetBuyIns);
    return settings;
  }

  private loadTournament(id: string): { tournament: Tournament; revision: number } | null {
    const row = this.db.prepare('SELECT data, revision FROM tournaments WHERE id = ?').get(id) as { data: string; revision: number } | undefined;
    return row ? { tournament: JSON.parse(row.data) as Tournament, revision: row.revision } : null;
  }

  getTournament(id: string): TournamentView | null {
    const row = this.loadTournament(id);
    return row ? tournamentView(row.tournament, row.revision) : null;
  }

  private readTournamentHands(history: Tournament['history']): TournamentReviewHand[] {
    return history.map(({ id, number, net }) => ({ id, number, net, record: this.getHand(id)?.hand ?? null }));
  }

  tournamentReview(id: string) {
    const saved = this.loadTournament(id);
    return saved ? reviewTournamentHands(this.readTournamentHands(saved.tournament.history)) : null;
  }

  tournamentHandExport(id: string, selection: TournamentHandSelection): string | null {
    const saved = this.loadTournament(id);
    if (!saved) return null;
    const { config, history } = saved.tournament;
    const chosen = history.filter(({ net }) => selection === 'won' ? net > 0 : net < 0);
    return exportTournamentHandsForReview(config.name, selection, this.readTournamentHands(chosen));
  }

  private tournamentProfiles(revisions?: Tournament['profiles']): TournamentProfiles {
    return Object.fromEntries(OPPONENT_TYPES.map((type) => {
      const profile = this.getProfile(type, revisions?.[type]);
      if (!profile) throw new Error('The saved tournament opponent profile could not be loaded.');
      return [type, profile];
    })) as TournamentProfiles;
  }

  startTournament(id: string, config: TournamentConfig): TournamentView {
    const existing = this.loadTournament(id);
    if (existing) {
      if (!isDeepStrictEqual(existing.tournament.config, config)) throw new ConflictError('This tournament is already saved with different settings.');
      return tournamentView(existing.tournament, existing.revision);
    }
    const profiles = this.tournamentProfiles();
    const tournament = newTournament(id, randomSeed(), config, profiles);
    const hand = config.registration?.entry === 'late' ? null : dealTournamentHand(tournament, profiles, this.listCharts(), randomSeed());
    return this.transaction(() => {
      this.db.prepare('INSERT INTO tournaments (id, revision, updated_at, data) VALUES (?, 1, ?, ?)')
        .run(id, new Date().toISOString(), JSON.stringify(tournament));
      if (hand) this.writeHand(hand);
      return tournamentView(tournament, 1);
    });
  }

  playTournament(id: string, revision: number, action: HandAction | null | 'enter' | 'simulate' | 'playout'): TournamentView {
    const row = this.loadTournament(id);
    if (!row) throw new NotFoundError('Tournament not found.');
    if (row.revision !== revision) throw new ConflictError('The tournament has moved on. Reload the current decision.');
    const { tournament } = row;
    const profiles = this.tournamentProfiles(tournament.profiles);
    let hand: HandRecord | null = null;
    if (action === 'enter') hand = enterTournamentLate(tournament, profiles, this.listCharts(), randomSeed());
    else if (action === 'simulate') simulateRegistrationRounds(tournament, profiles, this.listCharts());
    else if (action === 'playout') playOutTournament(tournament, profiles, this.listCharts());
    else if (action === null) hand = dealTournamentHand(tournament, profiles, this.listCharts(), randomSeed());
    else hand = actInTournament(tournament, action, profiles, this.tournamentHandCharts(tournament));
    return this.transaction(() => {
      const now = new Date().toISOString();
      // Stats group prizes by when the hero finished, which a later play-out of the field must not move.
      if (tournament.players[0]?.finish && !tournament.heroFinishedAt) tournament.heroFinishedAt = now;
      const updated = this.db.prepare('UPDATE tournaments SET revision = ?, updated_at = ?, data = ? WHERE id = ? AND revision = ?')
        .run(revision + 1, now, JSON.stringify(tournament), id, revision);
      if (updated.changes !== 1) throw new ConflictError('The tournament has moved on. Reload the current decision.');
      if (hand) this.writeHand(hand);
      return tournamentView(tournament, revision + 1);
    });
  }

  private tournamentHandCharts(tournament: Tournament): ChartRevision[] {
    const current = tournament.current;
    if (!current) return [];
    const references = current.chartRefs.map(({ id, revision }) => {
      const chart = this.getChart(id, revision);
      if (!chart) throw new Error('A saved chart revision could not be loaded.');
      return chart;
    });
    const { tableSize } = current.sim.hand.settings;
    // Short-handed and vacant-seat hands also need the charts named for the full table.
    const fallbacks = referenceTableSizes('tournament', tableSize, current.sim.hand.vacantPositions)
      .filter((size) => size !== tableSize && !references.some(({ chart }) => chart.spot.tableSize === size));
    if (!fallbacks.length) return references;
    // An in-progress hand created before short-handed coverage needs its reference pinned once.
    const added = this.listCharts().filter(({ chart }) =>
      chart.spot.gameType === 'tournament' && fallbacks.includes(chart.spot.tableSize));
    current.chartRefs.push(...added.map(({ chart, revision }) => ({ id: chart.id, revision })));
    return [...references, ...added];
  }

  recordIcmAttempt(id: string, choice: IcmChoice, input: IcmPracticeInput): IcmAttempt {
    if (choice !== 'fold' && choice !== (input.mode ?? 'call')) throw new InvalidDrillError('Choose an action available for this payout practice spot.');
    const existing = this.db.prepare('SELECT data FROM icm_attempts WHERE id = ?').get(id) as { data: string } | undefined;
    if (existing) {
      const attempt = JSON.parse(existing.data) as IcmAttempt;
      if (attempt.choice !== choice || !isDeepStrictEqual(attempt.input, input)) {
        throw new ConflictError('This payout practice attempt was already saved with a different decision.');
      }
      return attempt;
    }
    const result = reviewIcmSpot(input);
    if (!result.review) throw new InvalidDrillError(result.error);
    const attempt = { id, savedAt: new Date().toISOString(), choice, input, review: result.review };
    this.db.prepare('INSERT INTO icm_attempts (id, saved_at, data) VALUES (?, ?, ?)').run(id, attempt.savedAt, JSON.stringify(attempt));
    return attempt;
  }

  listHands(): HandSummary[] {
    const rows = this.db
      .prepare('SELECT data, revision FROM hands WHERE deleted_at IS NULL ORDER BY COALESCE(played_at, created_at) DESC, updated_at DESC')
      .all() as { data: string; revision: number }[];
    const counts = new Map((this.db.prepare('SELECT hand_id, COUNT(*) AS n FROM reconsiderations GROUP BY hand_id').all() as
      { hand_id: string; n: number }[]).map((row) => [row.hand_id, row.n]));
    return rows.map((r) => {
      const hand = migrateHand(JSON.parse(r.data));
      return summarize(hand, r.revision, counts.get(hand.id) ?? 0);
    });
  }

  /** Second tries at this hand's decisions, newest first. */
  listReconsiderations(handId: string): Reconsideration[] {
    const rows = this.db.prepare('SELECT data FROM reconsiderations WHERE hand_id = ? ORDER BY saved_at DESC, rowid DESC').all(handId) as { data: string }[];
    return rows.map((row) => JSON.parse(row.data) as Reconsideration);
  }

  /**
   * Grades a new choice at a saved decision of the current hand revision, next to the recorded one, and keeps both
   * grades. Saving the same attempt again returns it; a different choice under the same id is a conflict.
   */
  saveReconsideration(id: string, handId: string, input: { revision: number; actionIndex: number; action: HandAction }): Reconsideration {
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT data FROM reconsiderations WHERE id = ?').get(id) as { data: string } | undefined;
      if (existing) {
        const attempt = JSON.parse(existing.data) as Reconsideration;
        if (attempt.handId !== handId || attempt.actionIndex !== input.actionIndex || !isDeepStrictEqual(attempt.action, input.action)) {
          throw new ConflictError('This attempt was already saved with a different choice.');
        }
        return attempt;
      }
      const saved = this.getHand(handId);
      if (!saved) throw new NotFoundError('Hand not found');
      if (saved.revision !== input.revision) throw new ConflictError('The hand changed since it was opened. Reload it and choose again.');
      const graded = reconsiderDecision(saved.hand, input.actionIndex, input.action, this.decisionReferences(saved.hand).references);
      if ('error' in graded) throw new InvalidDrillError(graded.error);
      const attempt: Reconsideration = {
        id, handId, handRevision: saved.revision, actionIndex: input.actionIndex, savedAt: new Date().toISOString(), action: input.action, ...graded,
      };
      this.db.prepare('INSERT INTO reconsiderations (id, hand_id, hand_revision, action_index, saved_at, data) VALUES (?,?,?,?,?,?)')
        .run(id, handId, saved.revision, input.actionIndex, attempt.savedAt, JSON.stringify(attempt));
      return attempt;
    });
  }

  /** Charts pinned for flashcard study, oldest pin first. */
  listStudyPins(): string[] {
    return (this.db.prepare('SELECT chart_id FROM study_pins ORDER BY pinned_at, chart_id').all() as { chart_id: string }[]).map((row) => row.chart_id);
  }

  setStudyPin(chartId: string, pinned: boolean): string[] {
    if (pinned) this.db.prepare('INSERT OR IGNORE INTO study_pins (chart_id, pinned_at) VALUES (?, ?)').run(chartId, new Date().toISOString());
    else this.db.prepare('DELETE FROM study_pins WHERE chart_id = ?').run(chartId);
    return this.listStudyPins();
  }

  getHand(id: string): { hand: HandRecord; revision: number } | null {
    const row = this.db.prepare('SELECT data, revision FROM hands WHERE id = ? AND deleted_at IS NULL').get(id) as
      | { data: string; revision: number }
      | undefined;
    return row ? { hand: migrateHand(JSON.parse(row.data)), revision: row.revision } : null;
  }

  /**
   * The references a hand's decisions are graded against: the chart library, and the opponent profiles that played a
   * simulated hand. A logged hand's opponents are modeled by the current revision of each seat's assigned type.
   */
  private decisionReferences(hand: HandRecord): { references: DecisionReferences; legacyCharts: ChartRevision[] } {
    const origin = hand.origin.kind === 'simulated' ? hand.origin : null;
    const seatTypes = origin ? origin.opponents.map(({ type, profileRevision }) => ({ type, profileRevision }))
      : hand.seats.filter((seat) => seat.seat !== hand.heroSeat).map(({ type }) => ({ type, profileRevision: undefined }));
    const profiles = Object.fromEntries(seatTypes.flatMap(({ type, profileRevision }) => {
      const profile = this.getProfile(type, profileRevision);
      return profile ? [[type, profile]] : [];
    }));
    const opponentCharts = (origin?.opponentChartActions ?? []).flatMap((ref) => {
      const chart = this.getChart(ref.chartId, ref.chartRevision);
      return chart ? [chart] : [];
    });
    const startingChart = origin?.start.kind === 'chart'
      ? this.getChart(origin.start.chartId, origin.start.chartRevision) ?? undefined : undefined;
    const archive = this.db.prepare(`SELECT data, revision, saved_at, note FROM chart_revisions
      WHERE revision = ? AND json_extract(data, '$.name') = ?`);
    const legacy = (hand.decisionReviews ?? []).flatMap((review) => {
      const ref = legacyChartReference(review);
      if (!ref) return [];
      const rows = archive.all(ref.revision, ref.name) as Parameters<Store['toRevision']>[0][];
      return rows.map((row) => this.toRevision(row));
    });
    const legacyCharts = [...new Map(legacy.map((ref) => [`${ref.chart.id}:${ref.revision}`, ref])).values()];
    const gradedCharts = (hand.decisionReviews ?? []).flatMap((review) => {
      const chart = review.chart && this.getChart(review.chart.id, review.chart.revision);
      return chart ? [chart] : [];
    });
    return { references: { charts: this.listCharts(), profiles, opponentCharts, startingChart, gradedCharts }, legacyCharts };
  }

  handDecisionReviews(id: string) {
    const saved = this.getHand(id);
    if (!saved) return null;
    const { hand, revision } = saved;
    const { references, legacyCharts } = this.decisionReferences(hand);
    return { revision, reviews: reviewsForReplay(hand, references, legacyCharts) };
  }

  /** Inserts or updates a hand and appends a revision. */
  saveHand(input: HandRecord): { hand: HandRecord; revision: number } {
    return this.transaction(() => this.writeHand(input));
  }

  private writeHand(input: HandRecord): { hand: HandRecord; revision: number } {
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT revision, created_at FROM hands WHERE id = ?').get(input.id) as
      | { revision: number; created_at: string }
      | undefined;
    const hand: HandRecord = { ...input, createdAt: existing?.created_at ?? input.createdAt ?? now, updatedAt: now };
    const revision = (existing?.revision ?? 0) + 1;
    const data = JSON.stringify(hand);
    const sourceId = sourceHandId(hand);
    if (existing) {
      this.db
        .prepare('UPDATE hands SET origin_kind=?, source_hand_id=?, game_type=?, played_at=?, updated_at=?, deleted_at=NULL, revision=?, data=? WHERE id=?')
        .run(hand.origin.kind, sourceId, hand.settings.game.type, hand.playedAt, now, revision, data, hand.id);
    } else {
      this.db
        .prepare('INSERT INTO hands (id, origin_kind, source_hand_id, game_type, played_at, created_at, updated_at, revision, data) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(hand.id, hand.origin.kind, sourceId, hand.settings.game.type, hand.playedAt, hand.createdAt, now, revision, data);
    }
    this.db.prepare('INSERT INTO hand_revisions (hand_id, revision, saved_at, data) VALUES (?,?,?,?)').run(hand.id, revision, now, data);
    return { hand, revision };
  }

  /** Soft delete: the row and its revisions stay in the file. */
  deleteHand(id: string): boolean {
    const res = this.db.prepare('UPDATE hands SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(new Date().toISOString(), id);
    return Number(res.changes) > 0;
  }

  handRevisions(id: string): { revision: number; savedAt: string }[] {
    return (this.db.prepare('SELECT revision, saved_at FROM hand_revisions WHERE hand_id = ? ORDER BY revision').all(id) as {
      revision: number;
      saved_at: string;
    }[]).map((r) => ({ revision: r.revision, savedAt: r.saved_at }));
  }

  listPresets(): Preset[] {
    const rows = this.db.prepare('SELECT id, name, settings FROM presets ORDER BY created_at').all() as { id: string; name: string; settings: string }[];
    return rows.map((r) => ({ id: r.id, name: r.name, builtIn: false, settings: migrateSettings(JSON.parse(r.settings)) as GameSettings }));
  }

  savePreset(preset: Preset): Preset {
    this.db
      .prepare('INSERT INTO presets (id, name, created_at, settings) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, settings=excluded.settings')
      .run(preset.id, preset.name, new Date().toISOString(), JSON.stringify(preset.settings));
    return { ...preset, builtIn: false };
  }

  deletePreset(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM presets WHERE id = ?').run(id).changes) > 0;
  }

  /* ---------------- Opponent types ---------------- */

  private toProfileRevision(row: { data: string; revision: number; saved_at: string; note: string }): ProfileRevision {
    return { profile: JSON.parse(row.data) as OpponentProfile, revision: row.revision, savedAt: row.saved_at, note: row.note };
  }

  listProfiles(): ProfileRevision[] {
    const rows = this.db.prepare(`SELECT r.data, r.revision, r.saved_at, r.note FROM opponent_profiles p
      JOIN opponent_profile_revisions r ON r.profile_id = p.id AND r.revision = p.revision`).all() as { data: string; revision: number; saved_at: string; note: string }[];
    const order = OPPONENT_TYPES as string[];
    return rows.map((r) => this.toProfileRevision(r)).sort((a, b) => order.indexOf(a.profile.id) - order.indexOf(b.profile.id));
  }

  getProfile(id: string, revision?: number): ProfileRevision | null {
    const row = (revision === undefined
      ? this.db.prepare(`SELECT r.data, r.revision, r.saved_at, r.note FROM opponent_profiles p
          JOIN opponent_profile_revisions r ON r.profile_id = p.id AND r.revision = p.revision WHERE p.id = ?`).get(id)
      : this.db.prepare('SELECT data, revision, saved_at, note FROM opponent_profile_revisions WHERE profile_id = ? AND revision = ?').get(id, revision)) as
      { data: string; revision: number; saved_at: string; note: string } | undefined;
    return row ? this.toProfileRevision(row) : null;
  }

  profileRevisions(id: string): { revision: number; savedAt: string; note: string }[] {
    return (this.db.prepare('SELECT revision, saved_at, note FROM opponent_profile_revisions WHERE profile_id = ? ORDER BY revision DESC').all(id) as
      { revision: number; saved_at: string; note: string }[]).map((r) => ({ revision: r.revision, savedAt: r.saved_at, note: r.note }));
  }

  /** Saves a new revision of an opponent type; `baseRevision` must be the current one. */
  saveProfile(input: OpponentProfile, note: string, baseRevision: number): ProfileRevision {
    const current = this.db.prepare('SELECT revision FROM opponent_profiles WHERE id = ?').get(input.id) as { revision: number } | undefined;
    if (!current) throw new NotFoundError(`Opponent type ${input.id} not found`);
    if (current.revision !== baseRevision) throw new ConflictError(`This opponent type is now at revision ${current.revision}; reload it before saving`);
    const now = new Date().toISOString();
    const profile: OpponentProfile = { ...input, policyVersion: CURRENT_POLICY, updatedAt: now };
    const revision = current.revision + 1;
    const data = JSON.stringify(profile);
    this.transaction(() => {
      this.db.prepare('UPDATE opponent_profiles SET revision = ?, updated_at = ?, data = ? WHERE id = ?').run(revision, now, data, profile.id);
      this.db.prepare('INSERT INTO opponent_profile_revisions (profile_id, revision, saved_at, note, data) VALUES (?,?,?,?,?)').run(profile.id, revision, now, note, data);
    });
    return { profile, revision, savedAt: now, note };
  }

  /* ---------------- Charts ---------------- */

  private toRevision(row: { data: string; revision: number; saved_at: string; note: string }): ChartRevision {
    return { chart: JSON.parse(row.data) as Chart, revision: row.revision, savedAt: row.saved_at, note: row.note };
  }

  /** Current revision of every chart that hasn't been deleted. */
  private chartCache: { fingerprint: string; charts: ChartRevision[] } | null = null;

  /**
   * Every live chart at its current revision. Parsing the library takes about 100 ms, and tournaments read it on
   * every deal, so the parsed list is reused until the charts table changes by any route, including direct writes.
   */
  listCharts(): ChartRevision[] {
    const fingerprint = JSON.stringify(this.db.prepare(`SELECT COUNT(*) AS n, SUM(deleted_at IS NULL) AS live, SUM(revision) AS revisions,
      MAX(updated_at) AS updated, MAX(deleted_at) AS deleted FROM charts`).get());
    if (this.chartCache?.fingerprint !== fingerprint) {
      const rows = this.db.prepare(`SELECT r.data, r.revision, r.saved_at, r.note FROM charts c
        JOIN chart_revisions r ON r.chart_id = c.id AND r.revision = c.revision
        WHERE c.deleted_at IS NULL ORDER BY c.id`).all() as { data: string; revision: number; saved_at: string; note: string }[];
      this.chartCache = { fingerprint, charts: rows.map((r) => this.toRevision(r)) };
    }
    // Callers get their own array; the chart records are shared and treated as read-only.
    return [...this.chartCache.charts];
  }

  getChart(id: string, revision?: number): ChartRevision | null {
    const row = (revision === undefined
      ? this.db.prepare(`SELECT r.data, r.revision, r.saved_at, r.note FROM charts c JOIN chart_revisions r ON r.chart_id = c.id AND r.revision = c.revision
          WHERE c.id = ? AND c.deleted_at IS NULL`).get(id)
      : this.db.prepare('SELECT data, revision, saved_at, note FROM chart_revisions WHERE chart_id = ? AND revision = ?').get(id, revision)) as
      { data: string; revision: number; saved_at: string; note: string } | undefined;
    return row ? this.toRevision(row) : null;
  }

  chartRevisions(id: string): { revision: number; savedAt: string; note: string }[] {
    return (this.db.prepare('SELECT revision, saved_at, note FROM chart_revisions WHERE chart_id = ? ORDER BY revision DESC').all(id) as
      { revision: number; saved_at: string; note: string }[]).map((r) => ({ revision: r.revision, savedAt: r.saved_at, note: r.note }));
  }

  /**
   * Saves a new revision. `baseRevision` is the revision the editor started
   * from (null for a new chart); a mismatch means someone saved in between.
   */
  saveChart(input: Chart, note: string, baseRevision: number | null): ChartRevision {
    const now = new Date().toISOString();
    const existing = this.db.prepare('SELECT revision, created_at, deleted_at FROM charts WHERE id = ?').get(input.id) as
      { revision: number; created_at: string; deleted_at: string | null } | undefined;
    if ((existing?.revision ?? null) !== baseRevision) {
      throw new ConflictError(existing ? `This chart is now at revision ${existing.revision}; reload it before saving` : 'This chart no longer exists');
    }
    const chart: Chart = { ...input, createdAt: existing?.created_at ?? now, updatedAt: now };
    const revision = (existing?.revision ?? 0) + 1;
    const data = JSON.stringify(chart);
    this.transaction(() => {
      if (existing) this.db.prepare('UPDATE charts SET updated_at=?, deleted_at=NULL, revision=?, data=? WHERE id=?').run(now, revision, data, chart.id);
      else this.db.prepare('INSERT INTO charts (id, created_at, updated_at, revision, data) VALUES (?,?,?,?,?)').run(chart.id, now, now, revision, data);
      this.db.prepare('INSERT INTO chart_revisions (chart_id, revision, saved_at, note, data) VALUES (?,?,?,?,?)').run(chart.id, revision, now, note, data);
    });
    return { chart, revision, savedAt: now, note };
  }

  /** Soft delete: revisions stay so earlier attempts keep their reference. */
  deleteChart(id: string): boolean {
    return Number(this.db.prepare('UPDATE charts SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(new Date().toISOString(), id).changes) > 0;
  }

  /* ---------------- Drills ---------------- */

  /** Grades against the revision the player saw and stores an attempt (departure) or a count (supported). */
  recordDrillResult(input: DrillResultInput, id: string): DrillResult {
    const rev = this.getChart(input.chartId, input.chartRevision);
    if (!rev) throw new NotFoundError(`Chart ${input.chartId} revision ${input.chartRevision} not found`);
    const source = input.retryOf === null ? null : this.getAttempt(input.retryOf);
    if (input.retryOf !== null && (input.dealMode !== 'retry' || !source || source.chartId !== input.chartId ||
        !source.cards.every((card) => input.cards.includes(card)))) {
      throw new InvalidDrillError('A linked retry must use the saved departure’s chart and cards');
    }
    let table;
    try {
      table = buildDrillHand(rev.chart.spot, input.cards);
    } catch (error) {
      throw new InvalidDrillError(error instanceof Error ? error.message : String(error));
    }
    const problem = drillActionProblem(table, input.action);
    if (problem) throw new InvalidDrillError(problem);
    const { handClass } = table;
    const grade = gradeAction(rev.chart, handClass, input.action);
    const now = new Date().toISOString();
    if (grade.supported) {
      const key = optionKey(input.action.kind, input.action.to);
      let reviewedAttemptIds: string[] = [];
      this.transaction(() => {
        this.db.prepare(`INSERT INTO drill_counts (chart_id, chart_revision, hand_class, action_key, count, last_at) VALUES (?,?,?,?,1,?)
          ON CONFLICT DO UPDATE SET count = count + 1, last_at = excluded.last_at`).run(input.chartId, input.chartRevision, handClass, key, now);
        if (source) reviewedAttemptIds = this.archiveRetryChain(source.id, now);
      });
      return { grade, stored: 'count', attemptId: null, reviewedAttemptIds };
    }
    const attempt: Omit<DrillAttempt, 'archivedAt'> = {
      id, createdAt: now, chartId: input.chartId, chartRevision: input.chartRevision, chartName: rev.chart.name, spot: rev.chart.spot,
      provenance: rev.chart.provenance, cards: input.cards, handClass, action: input.action, grade, seed: input.seed, dealMode: input.dealMode, retryOf: input.retryOf,
    };
    this.db.prepare('INSERT INTO drill_attempts (id, chart_id, chart_revision, created_at, retry_of, data) VALUES (?,?,?,?,?,?)')
      .run(id, input.chartId, input.chartRevision, now, input.retryOf, JSON.stringify(attempt));
    return { grade, stored: 'attempt', attemptId: id, reviewedAttemptIds: [] };
  }

  /**
   * A supported answer resolves the hand, so archive every pending departure
   * for it: the original and any missed retries linked to it, in either
   * direction. Returns the ids that were archived by this call.
   */
  private archiveRetryChain(attemptId: string, now: string): string[] {
    const rows = this.db.prepare(`
      WITH RECURSIVE
        up(id, retry_of, depth) AS (
          SELECT id, retry_of, 0 FROM drill_attempts WHERE id = ?
          UNION ALL
          SELECT a.id, a.retry_of, up.depth + 1 FROM drill_attempts AS a JOIN up ON a.id = up.retry_of WHERE up.depth < 100
        ),
        root(id) AS (SELECT id FROM up ORDER BY depth DESC LIMIT 1),
        chain(id, depth) AS (
          SELECT id, 0 FROM root
          UNION ALL
          SELECT a.id, chain.depth + 1 FROM drill_attempts AS a JOIN chain ON a.retry_of = chain.id WHERE chain.depth < 100
        )
      UPDATE drill_attempts SET archived_at = ?
      WHERE archived_at IS NULL AND id IN (SELECT id FROM chain)
      RETURNING id
    `).all(attemptId, now) as { id: string }[];
    return rows.map((r) => r.id).sort();
  }

  listAttempts(): DrillAttempt[] {
    return (this.db.prepare('SELECT data, archived_at FROM drill_attempts ORDER BY created_at DESC').all() as unknown as StoredAttempt[])
      .map(readAttempt);
  }

  getAttempt(id: string): DrillAttempt | null {
    const row = this.db.prepare('SELECT data, archived_at FROM drill_attempts WHERE id = ?').get(id) as StoredAttempt | undefined;
    return row ? readAttempt(row) : null;
  }

  setAttemptArchived(id: string, archived: boolean): DrillAttempt | null {
    const row = this.db.prepare(`
      UPDATE drill_attempts
      SET archived_at = CASE WHEN ? THEN COALESCE(archived_at, ?) ELSE NULL END
      WHERE id = ?
      RETURNING data, archived_at
    `).get(archived ? 1 : 0, new Date().toISOString(), id) as StoredAttempt | undefined;
    return row ? readAttempt(row) : null;
  }

  drillCounts(): DrillCount[] {
    return (this.db.prepare('SELECT * FROM drill_counts ORDER BY last_at DESC').all() as {
      chart_id: string; chart_revision: number; hand_class: string; action_key: string; count: number; last_at: string;
    }[]).map((r) => ({ chartId: r.chart_id, chartRevision: r.chart_revision, handClass: r.hand_class, actionKey: r.action_key, count: r.count, lastAt: r.last_at }));
  }

  /**
   * Every drill decision as trend evidence, each judged against the chart
   * revision it was drilled on: counted (supported) actions use that
   * revision's frequencies, and departures use the frequencies saved with them.
   * Archived departures still count: archiving only hides them from review.
   */
  drillEvidence(): TrendEvidence[] {
    const revisions = new Map<string, ChartRevision | null>();
    const revisionOf = (id: string, revision: number) => {
      const key = `${id}:${revision}`;
      if (!revisions.has(key)) revisions.set(key, this.getChart(id, revision));
      return revisions.get(key)!;
    };
    const evidence: TrendEvidence[] = [];
    for (const c of this.drillCounts()) {
      const rev = revisionOf(c.chartId, c.chartRevision);
      if (!rev) continue;
      evidence.push({
        sample: 'drill', source: { kind: 'drill' }, date: c.lastAt.slice(0, 10), chartId: c.chartId, chartRevision: c.chartRevision,
        chartName: rev.chart.name, spot: rev.chart.spot, handClass: c.handClass, action: actionKind(c.actionKey),
        reference: referenceMix(rev.chart, c.handClass), count: c.count, depth: rev.chart.spot.depth,
      });
    }
    for (const a of this.listAttempts()) {
      evidence.push({
        sample: 'drill', source: { kind: 'drill' }, date: a.createdAt.slice(0, 10), chartId: a.chartId, chartRevision: a.chartRevision,
        chartName: a.chartName, spot: a.spot, handClass: a.handClass, action: actionKind(a.action.kind),
        reference: mixFromKeys(a.grade.options), count: 1, depth: a.spot.depth,
      });
    }
    return evidence;
  }

  /** Combines counted actions and saved departures against each original chart revision. */
  drillProgress(): DrillProgress[] {
    const rows = this.db.prepare(`
      WITH results AS (
        SELECT chart_id, chart_revision, SUM(count) AS supported, 0 AS action_departures, 0 AS sizing_departures
        FROM drill_counts
        GROUP BY chart_id, chart_revision
        UNION ALL
        SELECT chart_id, chart_revision, 0,
          COUNT(*) FILTER (WHERE json_extract(data, '$.grade.departure') = 'action'),
          COUNT(*) FILTER (WHERE json_extract(data, '$.grade.departure') = 'sizing')
        FROM drill_attempts
        GROUP BY chart_id, chart_revision
      ), totals AS (
        SELECT chart_id, chart_revision, SUM(supported) AS supported,
          SUM(action_departures) AS action_departures, SUM(sizing_departures) AS sizing_departures
        FROM results
        GROUP BY chart_id, chart_revision
      )
      SELECT totals.*, json_extract(revision.data, '$.name') AS chart_name, json_extract(revision.data, '$.spot') AS spot
      FROM totals
      JOIN chart_revisions AS revision ON revision.chart_id = totals.chart_id AND revision.revision = totals.chart_revision
      ORDER BY chart_name COLLATE NOCASE, totals.chart_id, totals.chart_revision DESC
    `).all() as {
      chart_id: string; chart_revision: number; chart_name: string; spot: string;
      supported: number; action_departures: number; sizing_departures: number;
    }[];
    return rows.map((row) => ({
      chartId: row.chart_id,
      chartRevision: row.chart_revision,
      chartName: row.chart_name,
      spot: JSON.parse(row.spot) as DrillProgress['spot'],
      supported: row.supported,
      actionDepartures: row.action_departures,
      sizingDepartures: row.sizing_departures,
    }));
  }

  /** The hero's preflop decisions from every hand in the library. */
  listDecisions(): PreflopDecision[] {
    const rows = this.db.prepare('SELECT data FROM hands WHERE deleted_at IS NULL').all() as { data: string }[];
    return rows.flatMap((r) => preflopDecisions(migrateHand(JSON.parse(r.data))));
  }

  observedHands(): ObservedHand[] {
    const rows = this.db.prepare('SELECT data FROM hands WHERE deleted_at IS NULL ORDER BY COALESCE(played_at, created_at) DESC, id').all() as { data: string }[];
    return rows.map((row) => observeHand(migrateHand(JSON.parse(row.data)))).filter((hand) => hand !== null);
  }

  practiceResults(): PracticeResult[] {
    const rows = this.db.prepare(`SELECT data FROM hands WHERE deleted_at IS NULL AND origin_kind IN ('simulated', 'practice')
      ORDER BY created_at, rowid`).all() as { data: string }[];
    return rows.map((row) => practiceResult(migrateHand(JSON.parse(row.data)))).filter((result) => result !== null);
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}

export function summarize(hand: HandRecord, revision: number, reconsiderations = 0): HandSummary {
  const rep = replayHand(hand);
  const cards = hand.holeCards[String(hand.heroSeat)];
  return {
    id: hand.id,
    label: hand.label,
    originKind: hand.origin.kind,
    gameType: hand.settings.game.type,
    stakes: stakesLabel(hand.settings),
    playedAt: hand.playedAt,
    updatedAt: hand.updatedAt,
    revision,
    heroPosition: rep.positions[hand.heroSeat] ?? '?',
    heroCards: cards ? cards.map(cardLabel).join(' ') : '?? ??',
    status: rep.status,
    issueCount: rep.issues.filter((i) => i.level === 'error').length + rep.setupErrors.length,
    actionCount: hand.actions.length,
    hasDecisionPoint: hand.decisionPoint !== null,
    sourceHandId: sourceHandId(hand),
    opponentTypes: hand.origin.kind === 'simulated' ? [...new Set(hand.origin.opponents.map((o) => OPPONENT_LABEL[o.type]))] : [],
    heroNet: rep.outcome?.net?.[hand.heroSeat] ?? null,
    bigBlind: hand.settings.blinds.bb,
    tournamentId: hand.origin.kind === 'simulated' && hand.origin.start.kind === 'tournament' ? hand.origin.start.tournamentId : null,
    selection: hand.origin.kind === 'real' ? hand.origin.selection ?? 'picked' : null,
    reconsiderations,
  };
}

function sourceHandId(hand: HandRecord): string | null {
  if (hand.origin.kind === 'practice') return hand.origin.sourceHandId;
  if (hand.origin.kind === 'simulated' && hand.origin.start.kind === 'hand') return hand.origin.start.sourceHandId;
  return null;
}
