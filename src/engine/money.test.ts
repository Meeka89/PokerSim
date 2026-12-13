import { describe, expect, it } from 'vitest';
import { blindsLabel, cashSmallBlindUnits, formatBB, formatDollars, gameLabel, parseBigBlinds, parseDollars } from './money.ts';
import { BUILT_IN_PRESETS } from './hand.ts';
import type { TournamentInfo } from './types.ts';

describe('exact amounts in big blinds', () => {
  it('parses big blinds to hundredths exactly', () => {
    expect(parseBigBlinds('2.5')).toEqual({ ok: true, units: 250 });
    expect(parseBigBlinds('0.4')).toEqual({ ok: true, units: 40 });
    expect(parseBigBlinds('100 BB')).toEqual({ ok: true, units: 10000 });
    expect(parseBigBlinds('2.555').ok).toBe(false);
    expect(parseBigBlinds('abc').ok).toBe(false);
  });
  it('parses dollars for stakes and buy-ins', () => {
    expect(parseDollars('0.05')).toEqual({ ok: true, units: 5 });
    expect(parseDollars('0.105').ok).toBe(false);
  });
  it('derives the cash small blind in BB from the stakes', () => {
    expect(cashSmallBlindUnits({ sb: 2, bb: 5 })).toBe(40);
    expect(cashSmallBlindUnits({ sb: 1, bb: 2 })).toBe(50);
    expect(cashSmallBlindUnits({ sb: 100, bb: 300 })).toBeNull(); // 0.333… BB
  });
  it('formats', () => {
    expect(formatDollars(5)).toBe('$0.05');
    expect(formatBB(250)).toBe('2.5 BB');
    expect(formatBB(10000)).toBe('100 BB');
    expect(formatBB(10, 3)).toBe('≈3.33 BB');
    const [cash, tourney] = BUILT_IN_PRESETS.map((p) => p.settings);
    expect(gameLabel(cash)).toBe('Cash $0.02/$0.05');
    expect(blindsLabel(cash)).toBe('0.4/1 BB');
    expect(gameLabel({ ...tourney, game: { ...(tourney.game as TournamentInfo), name: 'Daily Hyper' } })).toBe('Tournament $2.00 hyper · Daily Hyper');
    expect(blindsLabel(tourney)).toBe('0.5/1 BB, BB ante 1 BB');
    const game = tourney.game as TournamentInfo;
    expect(gameLabel({ ...tourney, game: { ...game, buyIn: null, format: null } })).toBe('Tournament (buy-in unknown) · format unknown');
    expect(gameLabel({ ...tourney, game: { ...game, buyIn: 0, format: 'deepstack' } })).toBe('Tournament $0.00 deepstack');
  });
});
