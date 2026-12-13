/**
 * Local server: JSON API over the SQLite store, plus the built client from
 * dist/. Listens on localhost only.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILT_IN_PRESETS } from '../src/engine/hand.ts';
import type { HandRecord, Preset } from '../src/engine/types.ts';
import { chartProblems, isDrillInput, isHand, isHandAction, isSettings, profileShapeProblems } from './records.ts';
import type { OpponentProfile } from '../src/engine/opponents.ts';
import { ConflictError, InvalidDrillError, NotFoundError, Store } from './db.ts';
import { randomUUID } from 'node:crypto';
import type { Chart } from '../src/engine/charts.ts';
import { isIcmInput } from '../src/engine/icmPractice.ts';
import { TournamentError, tournamentConfigProblem, type TournamentConfig } from '../src/engine/tournament.ts';
import { isTournamentBankrollSettings } from '../src/engine/tournamentBankroll.ts';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const dataFile = resolve(process.env.POKER_DATA_FILE ?? join(root, 'data', 'pokerpractice.sqlite'));

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null; // Routes return a 400 for invalid documents.
  }
}

function isTournamentHand(hand: HandRecord | undefined): boolean {
  return hand?.origin.kind === 'simulated' && hand.origin.start.kind === 'tournament';
}

export function createApp(store: Store, distDir = join(root, 'dist')) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
      if (parts[0] === 'api') {
        const [, resource, id, sub, subId] = parts;
        const method = req.method ?? 'GET';
        if (resource === 'health') return send(res, 200, { ok: true, schemaVersion: store.schemaVersion(), dataFile });
        if (resource === 'hands' && !id && method === 'GET') return send(res, 200, store.listHands());
        if (resource === 'hands' && id && sub === 'revisions' && method === 'GET') return send(res, 200, store.handRevisions(id));
        if (resource === 'hands' && id && sub === 'reconsiderations' && !subId && method === 'GET') {
          return store.getHand(id) ? send(res, 200, store.listReconsiderations(id)) : send(res, 404, { error: 'Hand not found' });
        }
        if (resource === 'hands' && id && sub === 'reconsiderations' && subId && method === 'PUT') {
          const body = (await readJson(req)) as { revision?: unknown; actionIndex?: unknown; action?: unknown } | null;
          if (!/^[a-f0-9-]{36}$/i.test(subId) || typeof body?.revision !== 'number' || !Number.isSafeInteger(body.revision) ||
              typeof body.actionIndex !== 'number' || !Number.isSafeInteger(body.actionIndex) || !isHandAction(body.action)) {
            return send(res, 400, { error: 'Provide the hand revision, the decision and a valid action.' });
          }
          return send(res, 200, store.saveReconsideration(subId, id, { revision: body.revision, actionIndex: body.actionIndex, action: body.action }));
        }
        if (resource === 'study-pins' && !id && method === 'GET') return send(res, 200, store.listStudyPins());
        if (resource === 'study-pins' && id && method === 'PUT') {
          const body = (await readJson(req)) as { pinned?: unknown } | null;
          if (typeof body?.pinned !== 'boolean') return send(res, 400, { error: 'Set pinned to true or false' });
          if (body.pinned && !store.getChart(id)) return send(res, 404, { error: 'Chart not found' });
          return send(res, 200, store.setStudyPin(id, body.pinned));
        }
        if (resource === 'hands' && id && sub === 'decision-review' && method === 'GET') {
          const found = store.handDecisionReviews(id);
          return found ? send(res, 200, found) : send(res, 404, { error: 'Hand not found' });
        }
        if (resource === 'hands' && id && method === 'GET') {
          const found = store.getHand(id);
          return found ? send(res, 200, found) : send(res, 404, { error: 'Hand not found' });
        }
        if (resource === 'hands' && id && method === 'PUT') {
          const body = await readJson(req);
          if (!isHand(body) || body.id !== id) return send(res, 400, { error: 'Body is not a supported hand record for this id' });
          if (isTournamentHand(body) || isTournamentHand(store.getHand(id)?.hand)) {
            return send(res, 409, { error: 'This replay records a settled tournament hand.' });
          }
          return send(res, 200, store.saveHand(body));
        }
        if (resource === 'hands' && id && method === 'DELETE') {
          if (isTournamentHand(store.getHand(id)?.hand)) return send(res, 409, { error: 'This replay records a settled tournament hand.' });
          return store.deleteHand(id) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Hand not found' });
        }
        if (resource === 'tournament-bankroll' && !id && method === 'GET') return send(res, 200, store.getTournamentBankroll());
        if (resource === 'tournament-stats' && !id && method === 'GET') return send(res, 200, store.tournamentStats());
        if (resource === 'tournament-bankroll' && !id && method === 'PUT') {
          const settings = await readJson(req);
          if (!isTournamentBankrollSettings(settings)) return send(res, 400, { error: 'Enter a valid opening balance and buy-in target.' });
          return send(res, 200, store.saveTournamentBankroll(settings));
        }
        if (resource === 'tournaments' && !id && method === 'GET') return send(res, 200, store.listTournaments());
        if (resource === 'tournaments' && id && sub === 'review' && method === 'GET') {
          const report = store.tournamentReview(id);
          return report ? send(res, 200, report) : send(res, 404, { error: 'Tournament not found.' });
        }
        if (resource === 'tournaments' && id && sub === 'hand-export' && method === 'GET') {
          const selection = url.searchParams.get('result');
          if (selection !== 'won' && selection !== 'lost') return send(res, 400, { error: 'Choose winning or losing hands.' });
          const text = store.tournamentHandExport(id, selection);
          return text === null ? send(res, 404, { error: 'Tournament not found.' }) : send(res, 200, { text });
        }
        if (resource === 'tournaments' && id && !sub && method === 'GET') {
          const tournament = store.getTournament(id);
          return tournament ? send(res, 200, tournament) : send(res, 404, { error: 'Tournament not found.' });
        }
        if (resource === 'tournaments' && id && !sub && method === 'PUT') {
          const config = await readJson(req);
          const problem = tournamentConfigProblem(config);
          if (problem || !/^[a-f0-9-]{36}$/i.test(id)) return send(res, 400, { error: problem ?? 'Invalid tournament identifier.' });
          return send(res, 200, store.startTournament(id, config as TournamentConfig));
        }
        if (resource === 'tournaments' && id && !sub && method === 'POST') {
          const body = (await readJson(req)) as { revision?: unknown; action?: unknown } | null;
          if (typeof body?.revision !== 'number' || !Number.isSafeInteger(body.revision) ||
              (body.action !== null && body.action !== 'enter' && body.action !== 'simulate' && body.action !== 'playout' && !isHandAction(body.action))) {
            return send(res, 400, { error: 'Provide the current tournament revision and a valid action.' });
          }
          return send(res, 200, store.playTournament(id, body.revision, body.action));
        }
        if (resource === 'opponents' && !id && method === 'GET') return send(res, 200, store.listProfiles());
        if (resource === 'opponents' && id && sub === 'revisions' && !subId && method === 'GET') return send(res, 200, store.profileRevisions(id));
        if (resource === 'opponents' && id && method === 'GET') {
          const rev = sub === 'revisions' ? Number(subId) : undefined;
          const found = rev === undefined || Number.isInteger(rev) ? store.getProfile(id, rev) : null;
          return found ? send(res, 200, found) : send(res, 404, { error: 'Opponent type not found' });
        }
        if (resource === 'opponents' && id && !sub && method === 'PUT') {
          const body = (await readJson(req)) as { profile?: unknown; note?: unknown; baseRevision?: unknown } | null;
          const problems = profileShapeProblems(body?.profile, id);
          if (typeof body?.note !== 'string' || !Number.isInteger(body?.baseRevision)) problems.unshift('A revision note and base revision are required');
          if (problems.length) return send(res, 400, { error: problems[0], problems });
          return send(res, 200, store.saveProfile(body!.profile as OpponentProfile, (body!.note as string).trim(), body!.baseRevision as number));
        }
        if (resource === 'presets' && !id && method === 'GET') return send(res, 200, [...BUILT_IN_PRESETS, ...store.listPresets()]);
        if (resource === 'presets' && id && method === 'PUT') {
          const body = (await readJson(req)) as Preset;
          if (!body || body.id !== id || typeof body.name !== 'string' || !isSettings(body.settings)) return send(res, 400, { error: 'Invalid preset' });
          if (id.startsWith('builtin-')) return send(res, 400, { error: 'Built-in presets cannot be changed' });
          return send(res, 200, store.savePreset(body));
        }
        if (resource === 'presets' && id && method === 'DELETE') {
          return store.deletePreset(id) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Preset not found' });
        }
        if (resource === 'charts' && !id && method === 'GET') return send(res, 200, store.listCharts());
        if (resource === 'charts' && id && sub === 'revisions' && !subId && method === 'GET') return send(res, 200, store.chartRevisions(id));
        if (resource === 'charts' && id && method === 'GET') {
          const rev = sub === 'revisions' ? Number(subId) : undefined;
          const found = rev === undefined || Number.isInteger(rev) ? store.getChart(id, rev) : null;
          return found ? send(res, 200, found) : send(res, 404, { error: 'Chart not found' });
        }
        if (resource === 'charts' && id && !sub && method === 'PUT') {
          const body = (await readJson(req)) as { chart?: unknown; note?: unknown; baseRevision?: unknown } | null;
          const problems = chartProblems(body?.chart);
          if (!body || (body.chart as Chart | undefined)?.id !== id) problems.unshift('Body is not a chart for this id');
          if (typeof body?.note !== 'string' || !(body.baseRevision === null || Number.isInteger(body.baseRevision))) problems.unshift('A revision note and base revision are required');
          if (problems.length) return send(res, 400, { error: problems[0], problems });
          return send(res, 200, store.saveChart(body!.chart as Chart, (body!.note as string).trim(), body!.baseRevision as number | null));
        }
        if (resource === 'charts' && id && method === 'DELETE') {
          return store.deleteChart(id) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'Chart not found' });
        }
        if (resource === 'drills' && !id && method === 'POST') {
          const body = await readJson(req);
          if (!isDrillInput(body)) return send(res, 400, { error: 'Body is not a drill result' });
          return send(res, 200, store.recordDrillResult(body, randomUUID()));
        }
        if (resource === 'drills' && id === 'attempts' && !sub && method === 'GET') return send(res, 200, store.listAttempts());
        if (resource === 'drills' && id === 'attempts' && sub && method === 'GET') {
          const found = store.getAttempt(sub);
          return found ? send(res, 200, found) : send(res, 404, { error: 'Attempt not found' });
        }
        if (resource === 'drills' && id === 'attempts' && sub && !subId && method === 'PATCH') {
          const body = (await readJson(req)) as { archived?: unknown } | null;
          if (typeof body?.archived !== 'boolean') return send(res, 400, { error: 'Set archived to true or false' });
          const updated = store.setAttemptArchived(sub, body.archived);
          return updated ? send(res, 200, updated) : send(res, 404, { error: 'Attempt not found' });
        }
        if (resource === 'drills' && id === 'counts' && method === 'GET') return send(res, 200, store.drillCounts());
        if (resource === 'drills' && id === 'progress' && !sub && method === 'GET') return send(res, 200, store.drillProgress());
        if (resource === 'decisions' && !id && method === 'GET') return send(res, 200, store.listDecisions());
        if (resource === 'observed' && !id && method === 'GET') return send(res, 200, store.observedHands());
        if (resource === 'trends' && id === 'drills' && !sub && method === 'GET') return send(res, 200, store.drillEvidence());
        if (resource === 'practice-results' && !id && method === 'GET') return send(res, 200, store.practiceResults());
        if (resource === 'icm-attempts' && !id && method === 'GET') return send(res, 200, store.listIcmAttempts());
        if (resource === 'icm-attempts' && id && !sub && method === 'PUT') {
          const body = (await readJson(req)) as { choice?: unknown; input?: unknown } | null;
          if (!/^[a-f0-9-]{36}$/i.test(id) || (body?.choice !== 'call' && body?.choice !== 'fold' && body?.choice !== 'shove') || !isIcmInput(body.input)) {
            return send(res, 400, { error: 'Enter a valid payout practice decision and setup.' });
          }
          return send(res, 200, store.recordIcmAttempt(id, body.choice, body.input));
        }
        return send(res, 404, { error: 'Unknown API route' });
      }
      // Static client with SPA fallback.
      let file = resolve(distDir, '.' + url.pathname);
      if (!file.startsWith(resolve(distDir) + sep) || !existsSync(file) || statSync(file).isDirectory()) file = join(distDir, 'index.html');
      if (!existsSync(file)) {
        res.writeHead(503, { 'Content-Type': 'text/plain' });
        return res.end('Client not built. Run "npm start" (or "npm run build") first.');
      }
      res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream' });
      res.end(readFileSync(file));
    } catch (e) {
      if (e instanceof ConflictError) return send(res, 409, { error: e.message });
      if (e instanceof NotFoundError) return send(res, 404, { error: e.message });
      if (e instanceof InvalidDrillError) return send(res, 400, { error: e.message });
      if (e instanceof TournamentError) return send(res, 400, { error: e.message });
      send(res, 500, { error: e instanceof Error ? e.message : String(e) });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.POKER_PORT ?? 5317);
  const store = new Store(dataFile);
  createApp(store).listen(port, '127.0.0.1', () => {
    console.log(`Poker Practice running at http://localhost:${port}`);
    console.log(`Data file: ${dataFile}`);
  });
  const shutdown = () => {
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
