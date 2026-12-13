import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { BUILT_IN_PRESETS, newHand } from '../src/engine/hand.ts';
import { Store } from './db.ts';
import { createApp } from './main.ts';

it('keeps partial and repairable hands accessible after a rejected write', async () => {
  const store = new Store(':memory:');
  const app = createApp(store).listen(0, '127.0.0.1');
  try {
    await once(app, 'listening');
    const api = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api`;
    const put = (path: string, body: unknown) => fetch(api + path, { method: 'PUT', body: JSON.stringify(body) });
    const hand = newHand(BUILT_IN_PRESETS[0].settings, 'cash');
    expect((await put('/hands/cash', hand)).status).toBe(200);
    for (const change of [{ holeCards: null }, { formatVersion: 99 }, { actions: [null] }]) {
      expect((await put('/hands/cash', { ...hand, ...change })).status).toBe(400);
    }
    expect(await (await fetch(api + '/hands/cash')).json()).toMatchObject({ revision: 1, hand: { id: 'cash' } });
    hand.actions = [{ seat: 3, type: 'check' }];
    expect((await put('/hands/cash', hand)).status).toBe(200);
    expect(await (await fetch(api + '/hands')).json()).toMatchObject([{ id: 'cash', status: 'invalid', revision: 2 }]);
    const preset = { ...BUILT_IN_PRESETS[1], id: 'custom', builtIn: false };
    expect((await put('/presets/custom', preset)).status).toBe(200);
    expect((await put('/presets/custom', { ...preset, settings: {} })).status).toBe(400);
    expect(await (await fetch(api + '/presets')).json()).toContainEqual(preset);
  } finally {
    await new Promise<void>((done) => app.close(() => done()));
    store.close();
  }
});

it('saves unknown tournament buy-ins and formats in logged hands and presets', async () => {
  const store = new Store(':memory:');
  const app = createApp(store).listen(0, '127.0.0.1');
  try {
    await once(app, 'listening');
    const api = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api`;
    const put = (path: string, body: unknown) => fetch(api + path, { method: 'PUT', body: JSON.stringify(body) });
    const hand = newHand(BUILT_IN_PRESETS[1].settings, 'tournament-record');
    const game = hand.settings.game;
    if (game.type !== 'tournament') throw new Error('Expected a tournament preset');
    game.buyIn = null;

    for (const format of [null, 'turbo', 'regular', 'deepstack'] as const) {
      game.format = format;
      expect((await put('/hands/tournament-record', hand)).status).toBe(200);
      expect(await (await fetch(api + '/hands/tournament-record')).json()).toMatchObject({ hand: { settings: { game: { buyIn: null, format } } } });
    }

    game.format = null;
    const preset = { id: 'unknown-tournament', name: 'Unknown tournament', builtIn: false, settings: hand.settings };
    expect((await put('/presets/unknown-tournament', preset)).status).toBe(200);
    expect(await (await fetch(api + '/presets')).json()).toContainEqual(preset);
  } finally {
    await new Promise<void>((done) => app.close(() => done()));
    store.close();
  }
});
