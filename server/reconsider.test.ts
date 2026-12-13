import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { BUILT_IN_PRESETS, newHand } from '../src/engine/hand.ts';
import type { HandAction, HandRecord, Reconsideration } from '../src/engine/types.ts';
import { Store } from './db.ts';
import { createApp } from './main.ts';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const dataFile = () => {
  const dir = mkdtempSync(join(tmpdir(), 'poker-reconsider-'));
  dirs.push(dir);
  return join(dir, 'test.sqlite');
};

const f = (seat: number): HandAction => ({ seat, type: 'fold' });
const x = (seat: number): HandAction => ({ seat, type: 'check' });

/** A logged loss: the BTN hero calls a CO open with AJo (a 50/50 chart mix) and checks down against kings. */
function loggedLoss(): HandRecord {
  return {
    ...newHand(BUILT_IN_PRESETS[0].settings, 'logged-loss'), label: 'BTN vs CO', heroSeat: 6,
    holeCards: { 6: ['Ah', 'Jd'], 5: ['Kc', 'Kd'] },
    board: ['2s', '7d', '9c', '3h', '4s'],
    actions: [f(3), f(4), { seat: 5, type: 'raise', to: 250 }, { seat: 6, type: 'call' }, f(1), f(2), x(5), x(6), x(5), x(6), x(5), x(6)],
    decisionPoint: 3,
  };
}

async function withApp(store: Store, run: (api: string) => Promise<void>) {
  const app = createApp(store).listen(0, '127.0.0.1');
  try {
    await once(app, 'listening');
    await run(`http://127.0.0.1:${(app.address() as AddressInfo).port}/api`);
  } finally {
    await new Promise<void>((done) => app.close(() => done()));
  }
}

const put = (url: string, body: unknown) => fetch(url, { method: 'PUT', body: JSON.stringify(body) });
const attemptId = '0b6f3c1e-7d0a-4c9b-9a51-3f2e6c1d8a40';

it('saves a second try at a logged decision, grades it beside the recorded one, and keeps it after reopening', async () => {
  const file = dataFile();
  let store = new Store(file);
  await withApp(store, async (api) => {
    expect((await put(`${api}/hands/logged-loss`, loggedLoss())).status).toBe(200);
    // Logged hands are picked for review unless marked as part of a full session.
    expect(await (await fetch(`${api}/hands`)).json()).toMatchObject([{ id: 'logged-loss', selection: 'picked', reconsiderations: 0 }]);

    const body = { revision: 1, actionIndex: 3, action: { seat: 6, type: 'raise', to: 800 } };
    const saved = await put(`${api}/hands/logged-loss/reconsiderations/${attemptId}`, body);
    expect(saved.status).toBe(200);
    const attempt = await saved.json() as Reconsideration;
    expect(attempt).toMatchObject({
      handId: 'logged-loss', handRevision: 1, actionIndex: 3, action: body.action,
      review: { chosen: '3-bet to 8 BB', frequency: 50, chart: { id: 'starter-cash-btn-vs-co' } },
      recorded: { seat: 6, type: 'call' }, recordedReview: { chosen: 'Call', frequency: 50 },
    });
    // Saving the same attempt again is harmless; a different choice under its id, a stale revision or an illegal action is not.
    expect((await put(`${api}/hands/logged-loss/reconsiderations/${attemptId}`, body)).status).toBe(200);
    expect((await put(`${api}/hands/logged-loss/reconsiderations/${attemptId}`, { ...body, action: f(6) })).status).toBe(409);
    const other = '5d1c2b3a-0000-4000-8000-000000000001';
    expect((await put(`${api}/hands/logged-loss/reconsiderations/${other}`, { ...body, revision: 2 })).status).toBe(409);
    expect((await put(`${api}/hands/logged-loss/reconsiderations/${other}`, { ...body, action: { seat: 6, type: 'raise', to: 300 } })).status).toBe(400);
    expect((await put(`${api}/hands/logged-loss/reconsiderations/${other}`, { ...body, actionIndex: 2 })).status).toBe(400);
    expect((await put(`${api}/hands/missing/reconsiderations/${other}`, body)).status).toBe(404);
  });
  store.close();

  store = new Store(file);
  await withApp(store, async (api) => {
    expect(await (await fetch(`${api}/hands/logged-loss/reconsiderations`)).json()).toHaveLength(1);
    expect(await (await fetch(`${api}/hands`)).json()).toMatchObject([{ id: 'logged-loss', reconsiderations: 1 }]);
    // Editing the hand keeps the attempt with the revision it was made on.
    const hand = (await (await fetch(`${api}/hands/logged-loss`)).json()).hand as HandRecord;
    expect((await put(`${api}/hands/logged-loss`, { ...hand, origin: { kind: 'real', selection: 'session' } })).status).toBe(200);
    expect((await put(`${api}/hands/logged-loss`, { ...hand, origin: { kind: 'real', selection: 'other' } })).status).toBe(400);
    expect(await (await fetch(`${api}/hands`)).json()).toMatchObject([{ selection: 'session', revision: 2, reconsiderations: 1 }]);
    expect(await (await fetch(`${api}/hands/logged-loss/reconsiderations`)).json()).toMatchObject([{ id: attemptId, handRevision: 1 }]);
  });
  store.close();
});

it('pins charts for flashcard study and keeps the pins', async () => {
  const file = dataFile();
  let store = new Store(file);
  await withApp(store, async (api) => {
    expect(await (await fetch(`${api}/study-pins`)).json()).toEqual([]);
    expect(await (await put(`${api}/study-pins/starter-cash-btn-vs-co`, { pinned: true })).json()).toEqual(['starter-cash-btn-vs-co']);
    expect((await put(`${api}/study-pins/no-such-chart`, { pinned: true })).status).toBe(404);
    expect((await put(`${api}/study-pins/starter-cash-btn-vs-co`, { pinned: 'yes' })).status).toBe(400);
  });
  store.close();
  store = new Store(file);
  expect(store.listStudyPins()).toEqual(['starter-cash-btn-vs-co']);
  expect(store.setStudyPin('starter-cash-btn-vs-co', false)).toEqual([]);
  store.close();
});
