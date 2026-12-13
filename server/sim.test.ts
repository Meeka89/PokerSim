import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BUILT_IN_PRESETS, newHand } from '../src/engine/hand.ts';
import type { OpponentType } from '../src/engine/types.ts';
import { advance, createSimulation, freshDealConfig, heroAct, randomDealConfig } from '../src/engine/sim.ts';
import type { ProfileRevision } from '../src/engine/opponents.ts';
import { ConflictError, Store } from './db.ts';
import { createApp } from './main.ts';

let store: Store;
beforeEach(() => {
  store = new Store(':memory:');
});
afterEach(() => store.close());

const profiles = () => Object.fromEntries(store.listProfiles().map((p) => [p.profile.id, p])) as Record<OpponentType, ProfileRevision>;

describe('opponent types in the store', () => {
  it('seeds regular, unknown, rookie, and maniac at revision 1', () => {
    expect(store.schemaVersion()).toBe(25);
    expect(store.listProfiles().map((p) => [p.profile.id, p.revision])).toEqual([['regular', 1], ['unknown', 1], ['rookie', 1], ['maniac', 1]]);
  });

  it('saves revisions, keeps old ones, and refuses a stale save', () => {
    const r1 = store.getProfile('rookie')!;
    const edited = structuredClone(r1.profile);
    edited.assumptions.limpPct = 30;
    const r2 = store.saveProfile(edited, 'Limps even more', 1);
    expect(r2.revision).toBe(2);
    expect(store.getProfile('rookie', 1)?.profile.assumptions.limpPct).toBe(20);
    expect(store.getProfile('rookie')?.profile.assumptions.limpPct).toBe(30);
    expect(store.profileRevisions('rookie').map((r) => r.note)).toEqual(['Limps even more', 'Default assumptions']);
    expect(() => store.saveProfile(edited, 'stale', 1)).toThrow(ConflictError);
  });

  it('loads a format 2 hand with every seat typed as unknown', () => {
    const v2 = { ...newHand(BUILT_IN_PRESETS[0].settings, 'old'), formatVersion: 2 } as Record<string, unknown>;
    v2.seats = (v2.seats as { type?: string }[]).map(({ type: _t, ...s }) => s);
    store.db.prepare("INSERT INTO hands (id, origin_kind, game_type, created_at, updated_at, revision, data) VALUES ('old','real','cash','x','x',1,?)").run(JSON.stringify(v2));
    const loaded = store.getHand('old')!.hand;
    expect(loaded.formatVersion).toBe(3);
    expect(loaded.seats.every((s) => s.type === 'unknown')).toBe(true);
  });
});

describe('opponent and simulated-hand API', () => {
  it('validates opponent types and stores simulated practice hands linked to their source', async () => {
    const app = createApp(store).listen(0, '127.0.0.1');
    try {
      await once(app, 'listening');
      const api = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api`;
      const call = (method: string, path: string, body?: unknown) => fetch(api + path, { method, body: body === undefined ? undefined : JSON.stringify(body) });

      const regular = (await (await call('GET', '/opponents/regular')).json()).profile;
      const bad = structuredClone(regular);
      bad.assumptions.cbetPct = 120;
      const rejected = await call('PUT', '/opponents/regular', { profile: bad, note: 'x', baseRevision: 1 });
      expect(rejected.status).toBe(400);
      expect((await rejected.json()).error).toBe('C-bet must be a percent from 0 to 100');
      expect((await call('PUT', '/opponents/regular', { profile: { ...regular, id: 'rookie' }, note: 'x', baseRevision: 1 })).status).toBe(400);
      expect((await call('PUT', '/opponents/shark', { profile: { ...regular, id: 'shark' }, note: 'x', baseRevision: 1 })).status).toBe(400);
      expect((await call('PUT', '/opponents/regular', { profile: regular, note: 'same', baseRevision: 1 })).status).toBe(200);
      expect((await call('PUT', '/opponents/regular', { profile: regular, note: 'stale', baseRevision: 1 })).status).toBe(409);
      expect((await call('GET', '/opponents/regular/revisions/1')).status).toBe(200);
      expect((await call('GET', '/opponents/regular/revisions/9')).status).toBe(404);

      // A real hand, then a simulated practice hand that started from its decision.
      const source = newHand(BUILT_IN_PRESETS[0].settings, 'source');
      expect((await call('PUT', '/hands/source', source)).status).toBe(200);
      const sim = createSimulation(freshDealConfig({ id: 'sim-1', seed: 9, profiles: profiles(), defaultType: 'rookie', settings: BUILT_IN_PRESETS[0].settings, heroPosition: 'BTN', stack: 10000 }));
      let status = advance(sim, profiles());
      while (status.kind === 'hero') {
        const r = heroAct(sim, { seat: sim.hand.heroSeat, type: status.replay.next!.canCheck ? 'check' : 'fold' }, profiles());
        if ('error' in r) throw new Error(r.error);
        status = r;
      }
      if (sim.hand.origin.kind !== 'simulated') throw new Error('expected simulated');
      sim.hand.origin.start = { kind: 'hand', sourceHandId: 'source', sourceActionIndex: 0 };
      expect((await call('PUT', '/hands/sim-1', sim.hand)).status).toBe(200);
      const list = await (await call('GET', '/hands')).json();
      const summary = list.find((h: { id: string }) => h.id === 'sim-1');
      expect(summary).toMatchObject({ originKind: 'simulated', sourceHandId: 'source', opponentTypes: ['Rookie'], status: 'complete' });
      expect(typeof summary.heroNet).toBe('number');

      // Malformed simulated origins and seat types are rejected.
      const broken = [
        { ...sim.hand, origin: { ...sim.hand.origin, seed: 1.5 } },
        { ...sim.hand, origin: { ...sim.hand.origin, opponents: [{ seat: 1, type: 'shark', profileRevision: 1 }] } },
        { ...sim.hand, origin: { ...sim.hand.origin, start: { kind: 'hand', sourceHandId: 'source' } } },
        { ...sim.hand, seats: sim.hand.seats.map((s) => ({ ...s, type: 'fish' })) },
      ];
      for (const body of broken) expect((await call('PUT', '/hands/sim-1', body)).status).toBe(400);

      const headsUp = freshDealConfig({ id: 'heads-up', seed: 9, profiles: profiles(), defaultType: 'regular',
        settings: { ...BUILT_IN_PRESETS[0].settings, tableSize: 2 }, heroPosition: 'BB', stack: 10000 });
      headsUp.preflopCharts = store.listCharts();
      headsUp.knownHole[headsUp.buttonSeat] = ['As', 'Ah'];
      const opponent = createSimulation(headsUp);
      advance(opponent, headsUp.profiles);
      heroAct(opponent, { seat: opponent.hand.heroSeat, type: 'fold' }, headsUp.profiles);
      expect((await call('PUT', '/hands/heads-up', opponent.hand)).status).toBe(200);
      expect((await (await call('GET', '/hands/heads-up')).json()).hand.origin).toMatchObject({
        opponentChartActions: [{ chartId: 'starter-hu-cash-100-open', chartRevision: 1, actionIndex: 0 }],
      });
      const origin = opponent.hand.origin;
      if (origin.kind !== 'simulated' || !origin.opponentChartActions) throw new Error('Missing chart use');
      const wrongSeat = { ...opponent.hand, origin: { ...origin, opponentChartActions: [{ ...origin.opponentChartActions[0], actionIndex: 1 }] } };
      expect((await call('PUT', '/hands/heads-up', wrongSeat)).status).toBe(400);

      const lineup = randomDealConfig({ id: 'random-cash', seed: 4, profiles: profiles(), gameType: 'cash', opponents: 'mixed' });
      const random = createSimulation(lineup);
      let result = advance(random, lineup.profiles);
      while (result.kind === 'hero') {
        const next = heroAct(random, { seat: random.hand.heroSeat, type: result.replay.next!.canCheck ? 'check' : 'fold' }, lineup.profiles);
        if ('error' in next) throw new Error(next.error);
        result = next;
      }
      expect((await call('PUT', '/hands/random-cash', random.hand)).status).toBe(200);
      expect((await (await call('GET', '/hands/random-cash')).json()).hand).toMatchObject({ seats: random.hand.seats, origin: random.hand.origin });
      expect((await (await call('GET', '/practice-results')).json())).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'random-cash', sample: 'fresh' })]));
      const badRandom = { ...random.hand, origin: { ...random.hand.origin, start: { kind: 'fresh', random: { opponents: 'shark' } } } };
      expect((await call('PUT', '/hands/random-cash', badRandom)).status).toBe(400);
    } finally {
      await new Promise<void>((done) => app.close(() => done()));
    }
  });
});
