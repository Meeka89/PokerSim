import type { HandAction, HandRecord, PracticeDecisionReview, Preset, Reconsideration } from '../engine/types.ts';
import type { Chart, ChartRevision } from '../engine/charts.ts';
import type { DrillAttempt, DrillProgress, DrillResult, DrillResultInput } from '../engine/attempts.ts';
import type { ObservedHand } from '../engine/observed.ts';
import type { TrendEvidence } from '../engine/trends.ts';
import type { PracticeResult } from '../engine/practiceResults.ts';
import type { OpponentProfile, ProfileRevision } from '../engine/opponents.ts';
import type { IcmAttempt, IcmChoice, IcmPracticeInput } from '../engine/icmPractice.ts';
import type { TournamentConfig, TournamentSummary, TournamentView } from '../engine/tournament.ts';
import type { TournamentBankrollSettings } from '../engine/tournamentBankroll.ts';
import type { EventStats } from '../engine/tournamentStats.ts';
import type { TournamentHandSelection, TournamentReview } from '../engine/tournamentReview.ts';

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
  sourceHandId: string | null;
  opponentTypes: string[];
  heroNet: number | null;
  bigBlind: number;
  tournamentId: string | null;
  /** Logged hands: picked for review or part of a full session. */
  selection: 'picked' | 'session' | null;
  /** Saved second tries at this hand's decisions. */
  reconsiderations: number;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

export const api = {
  listHands: () => request<HandSummary[]>('GET', '/api/hands'),
  getHand: (id: string) => request<{ hand: HandRecord; revision: number }>('GET', `/api/hands/${encodeURIComponent(id)}`),
  getHandDecisionReviews: (id: string) => request<{ reviews: PracticeDecisionReview[]; revision: number }>(
    'GET', `/api/hands/${encodeURIComponent(id)}/decision-review`),
  saveHand: (hand: HandRecord) => request<{ hand: HandRecord; revision: number }>('PUT', `/api/hands/${encodeURIComponent(hand.id)}`, hand),
  deleteHand: (id: string) => request<{ ok: true }>('DELETE', `/api/hands/${encodeURIComponent(id)}`),
  listReconsiderations: (handId: string) => request<Reconsideration[]>('GET', `/api/hands/${encodeURIComponent(handId)}/reconsiderations`),
  saveReconsideration: (handId: string, id: string, input: { revision: number; actionIndex: number; action: HandAction }) =>
    request<Reconsideration>('PUT', `/api/hands/${encodeURIComponent(handId)}/reconsiderations/${encodeURIComponent(id)}`, input),
  listStudyPins: () => request<string[]>('GET', '/api/study-pins'),
  setStudyPin: (chartId: string, pinned: boolean) => request<string[]>('PUT', `/api/study-pins/${encodeURIComponent(chartId)}`, { pinned }),
  listTournaments: () => request<TournamentSummary[]>('GET', '/api/tournaments'),
  getTournamentBankroll: () => request<TournamentBankrollSettings>('GET', '/api/tournament-bankroll'),
  tournamentStats: () => request<EventStats[]>('GET', '/api/tournament-stats'),
  saveTournamentBankroll: (settings: TournamentBankrollSettings) => request<TournamentBankrollSettings>('PUT', '/api/tournament-bankroll', settings),
  getTournament: (id: string) => request<TournamentView>('GET', `/api/tournaments/${encodeURIComponent(id)}`),
  getTournamentReview: (id: string) => request<TournamentReview>('GET', `/api/tournaments/${encodeURIComponent(id)}/review`),
  getTournamentHandExport: (id: string, selection: TournamentHandSelection) =>
    request<{ text: string }>('GET', `/api/tournaments/${encodeURIComponent(id)}/hand-export?result=${selection}`),
  startTournament: (id: string, config: TournamentConfig) =>
    request<TournamentView>('PUT', `/api/tournaments/${encodeURIComponent(id)}`, config),
  playTournament: (id: string, revision: number, action: HandAction | null | 'enter' | 'simulate' | 'playout') =>
    request<TournamentView>('POST', `/api/tournaments/${encodeURIComponent(id)}`, { revision, action }),
  listPresets: () => request<Preset[]>('GET', '/api/presets'),
  savePreset: (p: Preset) => request<Preset>('PUT', `/api/presets/${encodeURIComponent(p.id)}`, p),
  deletePreset: (id: string) => request<{ ok: true }>('DELETE', `/api/presets/${encodeURIComponent(id)}`),
  listCharts: () => request<ChartRevision[]>('GET', '/api/charts'),
  getChart: (id: string, revision?: number) =>
    request<ChartRevision>('GET', `/api/charts/${encodeURIComponent(id)}${revision === undefined ? '' : `/revisions/${revision}`}`),
  chartRevisions: (id: string) => request<{ revision: number; savedAt: string; note: string }[]>('GET', `/api/charts/${encodeURIComponent(id)}/revisions`),
  saveChart: (chart: Chart, note: string, baseRevision: number | null) =>
    request<ChartRevision>('PUT', `/api/charts/${encodeURIComponent(chart.id)}`, { chart, note, baseRevision }),
  deleteChart: (id: string) => request<{ ok: true }>('DELETE', `/api/charts/${encodeURIComponent(id)}`),
  recordDrill: (input: DrillResultInput) => request<DrillResult>('POST', '/api/drills', input),
  listAttempts: () => request<DrillAttempt[]>('GET', '/api/drills/attempts'),
  getAttempt: (id: string) => request<DrillAttempt>('GET', `/api/drills/attempts/${encodeURIComponent(id)}`),
  setAttemptArchived: (id: string, archived: boolean) =>
    request<DrillAttempt>('PATCH', `/api/drills/attempts/${encodeURIComponent(id)}`, { archived }),
  drillProgress: () => request<DrillProgress[]>('GET', '/api/drills/progress'),
  observedHands: () => request<ObservedHand[]>('GET', '/api/observed'),
  drillEvidence: () => request<TrendEvidence[]>('GET', '/api/trends/drills'),
  practiceResults: () => request<PracticeResult[]>('GET', '/api/practice-results'),
  listIcmAttempts: () => request<IcmAttempt[]>('GET', '/api/icm-attempts'),
  recordIcmAttempt: (id: string, choice: IcmChoice, input: IcmPracticeInput) =>
    request<IcmAttempt>('PUT', `/api/icm-attempts/${encodeURIComponent(id)}`, { choice, input }),
  listProfiles: () => request<ProfileRevision[]>('GET', '/api/opponents'),
  getProfile: (id: string, revision?: number) =>
    request<ProfileRevision>('GET', `/api/opponents/${encodeURIComponent(id)}${revision === undefined ? '' : `/revisions/${revision}`}`),
  profileRevisions: (id: string) => request<{ revision: number; savedAt: string; note: string }[]>('GET', `/api/opponents/${encodeURIComponent(id)}/revisions`),
  saveProfile: (profile: OpponentProfile, note: string, baseRevision: number) =>
    request<ProfileRevision>('PUT', `/api/opponents/${encodeURIComponent(profile.id)}`, { profile, note, baseRevision }),
};
