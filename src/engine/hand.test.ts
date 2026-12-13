import { describe, expect, it } from 'vitest';
import { BUILT_IN_PRESETS, migrateHand, migrateSettings } from './hand.ts';
import { replayHand } from './replay.ts';

/** A hand as format 1 stored it: cents for cash, chips for tournaments. */
const v1Cash = {
  id: 'old-cash', formatVersion: 1, origin: { kind: 'real' }, createdAt: '2026-11-28T00:00:00Z', updatedAt: '2026-11-28T00:00:00Z',
  playedAt: '2026-11-28', label: 'old', notes: '',
  settings: { game: { type: 'cash', currency: 'USD' }, tableSize: 6, blinds: { sb: 2, bb: 5, ante: 0, anteType: 'none' }, defaultStack: 500 },
  buttonSeat: 6, heroSeat: 6,
  seats: [1, 2, 3, 4, 5, 6].map((seat) => ({ seat, name: '', stack: seat === 3 ? null : 500 })),
  holeCards: { 6: ['Kh', 'As'] }, board: [],
  actions: [{ seat: 3, type: 'fold' }, { seat: 4, type: 'raise', to: 15 }, { seat: 5, type: 'fold' }, { seat: 6, type: 'raise', to: 45 }],
  decisionPoint: null,
};

describe('format 1 → 3 migration', () => {
  it('converts a cash hand from cents to big blinds and keeps the stakes', () => {
    const h = migrateHand(v1Cash);
    expect(h.formatVersion).toBe(3);
    expect(h.seats.every((s) => s.type === 'unknown')).toBe(true);
    expect(h.settings.game).toEqual({ type: 'cash', stakes: { sb: 2, bb: 5 } });
    expect(h.settings.blinds).toEqual({ sb: 40, bb: 100, ante: 0, anteType: 'none' });
    expect(h.seats[0].stack).toBe(10000);
    expect(h.seats[2].stack).toBeNull();
    expect(h.actions[1]).toEqual({ seat: 4, type: 'raise', to: 300 });
    expect(h.notes).toBe('');
    expect(replayHand(h).actions.every((a) => a.status === 'ok')).toBe(true);
  });

  it('converts tournament chips and notes any rounding', () => {
    const t = {
      ...v1Cash,
      id: 'old-t',
      settings: { game: { type: 'tournament', buyIn: 200, format: 'hyper', level: 1, playersRemaining: null }, tableSize: 6, blinds: { sb: 15, bb: 30, ante: 30, anteType: 'bb' }, defaultStack: 500 },
      actions: [{ seat: 3, type: 'raise', to: 47 }],
    };
    const h = migrateHand(t);
    expect(h.settings.game).toMatchObject({ type: 'tournament', buyIn: 200, name: '' });
    expect(h.settings.blinds).toEqual({ sb: 50, bb: 100, ante: 100, anteType: 'bb' });
    expect(h.seats[0].stack).toBe(1667); // 16.666… BB rounded
    expect(h.actions[0].to).toBe(157);
    expect(h.notes).toContain('rounded');
  });

  it('leaves current hands and settings alone and upgrades old presets', () => {
    const h = migrateHand(v1Cash);
    expect(migrateHand(h)).toBe(h);
    expect(migrateSettings(v1Cash.settings).blinds.sb).toBe(40);
    expect(migrateSettings(h.settings)).toBe(h.settings);
  });
});

describe('the played date of a new hand', () => {
  it('uses the local calendar day, not the UTC date', async () => {
    const { localDate, newHand: make } = await import('./hand.ts');
    // 9 pm on Dec 12 in Chicago is 03:00 UTC on Dec 13.
    const evening = new Date(2026, 11, 12, 21, 0);
    expect(localDate(evening)).toBe('2026-12-12');
    const hand = make(BUILT_IN_PRESETS[0].settings, 'evening', evening.toISOString());
    expect(hand.playedAt).toBe('2026-12-12');
    expect(hand.createdAt).toBe(evening.toISOString());
  });
});
