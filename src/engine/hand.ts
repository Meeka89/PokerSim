import { UNITS_PER_BB, type GameSettings, type HandAction, type HandRecord, type Preset, type Units } from './types.ts';

export const CURRENT_FORMAT_VERSION = 3;

/** Common cash stakes offered in the setup (cents). "Other" allows any. */
export const CASH_STAKES = [
  { sb: 1, bb: 2 },
  { sb: 2, bb: 5 },
  { sb: 5, bb: 10 },
  { sb: 10, bb: 25 },
  { sb: 25, bb: 50 },
];

/** Common tournament buy-ins offered in the setup (cents). "Other" allows any. */
export const TOURNAMENT_BUY_INS = [100, 200, 300];

const BB = UNITS_PER_BB;

export const BUILT_IN_PRESETS: Preset[] = [
  {
    id: 'builtin-cash',
    name: 'Cash — 6-max, 100 BB',
    builtIn: true,
    settings: {
      game: { type: 'cash', stakes: { sb: 2, bb: 5 } },
      tableSize: 6,
      blinds: { sb: 0.4 * BB, bb: BB, ante: 0, anteType: 'none' },
      defaultStack: 100 * BB,
    },
  },
  {
    id: 'builtin-tournament',
    name: 'Tournament — 6-max, 25 BB, BB ante',
    builtIn: true,
    settings: {
      game: { type: 'tournament', buyIn: 200, format: 'hyper', name: '', level: null, playersRemaining: null },
      tableSize: 6,
      blinds: { sb: 0.5 * BB, bb: BB, ante: BB, anteType: 'bb' },
      defaultStack: 25 * BB,
    },
  },
];

/** The calendar date on this computer's clock (YYYY-MM-DD). A UTC date runs a day ahead in the evening west of UTC. */
export function localDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function newHand(settings: GameSettings, id: string, now = new Date().toISOString()): HandRecord {
  const size = settings.tableSize;
  return {
    id,
    formatVersion: 3,
    origin: { kind: 'real' },
    createdAt: now,
    updatedAt: now,
    // The played date is the player's local day; creation times stay in UTC.
    playedAt: localDate(new Date(now)),
    label: '',
    notes: '',
    settings: structuredClone(settings),
    buttonSeat: size,
    heroSeat: 1,
    seats: Array.from({ length: size }, (_, i) => ({ seat: i + 1, name: '', stack: settings.defaultStack, type: 'unknown' as const })),
    holeCards: {},
    board: [],
    actions: [],
    decisionPoint: null,
  };
}

/** Resizes the table, keeping existing seats and dropping cards/actions for removed seats. */
export function resizeTable(hand: HandRecord, size: number): HandRecord {
  const seats = Array.from({ length: size }, (_, i) => hand.seats[i] ?? { seat: i + 1, name: '', stack: hand.settings.defaultStack, type: 'unknown' as const });
  const holeCards = Object.fromEntries(Object.entries(hand.holeCards).filter(([s]) => Number(s) <= size));
  return {
    ...hand,
    settings: { ...hand.settings, tableSize: size },
    seats,
    holeCards,
    buttonSeat: Math.min(hand.buttonSeat, size),
    heroSeat: Math.min(hand.heroSeat, size),
  };
}

/* ---------- Migrations from format 1 (cents/chips) to format 2 (1/100 BB) ---------- */

interface V1Settings {
  game: { type: 'cash'; currency?: string } | { type: 'tournament'; buyIn: number; format: 'hyper' | 'other'; level: number | null; playersRemaining: number | null; name?: string };
  tableSize: number;
  blinds: { sb: number; bb: number; ante: number; anteType: 'none' | 'bb' | 'each' };
  defaultStack: number | null;
}

/** True for settings saved before amounts were normalized to big blinds. */
function isV1Settings(s: unknown): boolean {
  const g = (s as { game?: Record<string, unknown> }).game ?? {};
  return g.type === 'cash' ? !('stakes' in g) : !('name' in g);
}

/** Converts old settings; `convert` rescales an amount to units and records inexact ones. */
function convertSettings(old: V1Settings, convert: (u: number) => Units): GameSettings {
  const { sb, bb, ante, anteType } = old.blinds;
  const game: GameSettings['game'] =
    old.game.type === 'cash'
      ? { type: 'cash', stakes: { sb, bb } } // v1 cash amounts were cents
      : { type: 'tournament', buyIn: old.game.buyIn, format: old.game.format, name: old.game.name ?? '', level: old.game.level, playersRemaining: old.game.playersRemaining };
  return {
    game,
    tableSize: old.tableSize,
    blinds: { sb: convert(sb), bb: UNITS_PER_BB, ante: convert(ante), anteType },
    defaultStack: old.defaultStack === null ? null : convert(old.defaultStack),
  };
}

function scaler(oldBB: number) {
  let inexact = false;
  const convert = (u: number) => {
    const scaled = (u * UNITS_PER_BB) / oldBB;
    if (!Number.isInteger(scaled)) inexact = true;
    return Math.round(scaled);
  };
  return { convert, wasInexact: () => inexact };
}

/** Upgrades a stored preset's settings to big-blind units. */
export function migrateSettings(data: unknown): GameSettings {
  if (!isV1Settings(data)) return data as GameSettings;
  const old = data as V1Settings;
  return convertSettings(old, scaler(old.blinds.bb || 1).convert);
}

/**
 * Upgrades a stored hand to the current format. Add a step per version bump
 * so hands saved by older releases keep loading.
 */
export function migrateHand(data: unknown): HandRecord {
  const hand = data as Record<string, unknown> & { formatVersion?: number; id?: string };
  if (!hand || typeof hand !== 'object') throw new Error('Stored hand is not an object');
  const version = hand.formatVersion ?? 1;
  if (version > CURRENT_FORMAT_VERSION) {
    throw new Error(`Hand ${hand.id} was saved by a newer version (format ${version})`);
  }
  if (version >= 3) return hand as unknown as HandRecord;
  return addSeatTypes(version === 2 ? hand : fromV1(hand));
}

/** Format 2 → 3: every seat gets an opponent type; with no read recorded it is "unknown". */
function addSeatTypes(hand: Record<string, unknown>): HandRecord {
  const v2 = hand as unknown as Omit<HandRecord, 'seats'> & { seats: Omit<HandRecord['seats'][number], 'type'>[] };
  return { ...v2, formatVersion: 3, seats: v2.seats.map((s) => ({ ...s, type: 'unknown' as const })) };
}

/** Format 1 → 2: cents/chips → hundredths of a big blind. */
function fromV1(hand: Record<string, unknown>): Record<string, unknown> {
  const v1 = hand as unknown as Omit<HandRecord, 'settings' | 'formatVersion'> & { settings: V1Settings };
  const { convert, wasInexact } = scaler(v1.settings.blinds.bb || 1);
  const settings = convertSettings(v1.settings, convert);
  const seats = v1.seats.map((s) => ({ ...s, stack: s.stack === null ? null : convert(s.stack) }));
  const actions: HandAction[] = v1.actions.map((a) => (a.to === undefined ? a : { ...a, to: convert(a.to) }));
  const note = wasInexact() ? 'Converted to big blinds; some amounts were rounded to 0.01 BB.' : '';
  return {
    ...v1,
    formatVersion: 2,
    settings,
    seats,
    actions,
    notes: note ? (v1.notes ? `${v1.notes}\n\n${note}` : note) : v1.notes,
  };
}
