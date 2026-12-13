import { TOURNAMENT_FORMAT_LABELS, UNITS_PER_BB, type CashStakes, type GameSettings, type Units } from './types.ts';

/**
 * Parses a non-negative decimal string into an exact rational
 * { num, den } with den a power of ten. Returns null when malformed.
 */
function parseDecimal(text: string): { num: bigint; den: bigint } | null {
  const t = text.trim().replace(/[$,\s]/g, '').replace(/bb$/i, '');
  const m = /^(\d*)(?:\.(\d*))?$/.exec(t);
  if (!m || (m[1] === '' && (m[2] ?? '') === '')) return null;
  const whole = m[1] || '0';
  const frac = m[2] ?? '';
  return { num: BigInt(whole + frac), den: 10n ** BigInt(frac.length) };
}

export type ParseResult = { ok: true; units: Units } | { ok: false; error: string };

/** "0.15" → 15 cents. Rejects fractions of a cent. */
export function parseDollars(text: string): ParseResult {
  const d = parseDecimal(text);
  if (!d) return { ok: false, error: 'Enter a dollar amount such as 0.05' };
  const cents = d.num * 100n;
  if (cents % d.den !== 0n) return { ok: false, error: 'Amounts must be whole cents' };
  return { ok: true, units: Number(cents / d.den) };
}

/** "2.5" BB → units, exactly. Rejects amounts finer than the unit. */
export function parseBigBlinds(text: string, bb: Units = UNITS_PER_BB): ParseResult {
  const d = parseDecimal(text);
  if (!d) return { ok: false, error: 'Enter big blinds, such as 2.5' };
  const scaled = d.num * BigInt(bb);
  if (scaled % d.den !== 0n) return { ok: false, error: 'Use at most two decimals (0.01 BB)' };
  return { ok: true, units: Number(scaled / d.den) };
}

export function formatDollars(cents: Units): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Big blinds with at most two decimals; marked "≈" when rounded. */
export function formatBB(units: Units, bb: Units = UNITS_PER_BB): string {
  if (bb <= 0) return '— BB';
  return `${bbNumber(units, bb)} BB`;
}

/** The number of big blinds as a short decimal string, e.g. "2.5". */
export function bbNumber(units: Units, bb: Units = UNITS_PER_BB): string {
  const exact = units / bb;
  const rounded = Math.round(exact * 100) / 100;
  const text = rounded.toFixed(2).replace(/\.?0+$/, '');
  return `${Math.abs(exact * 100 - Math.round(exact * 100)) > 1e-9 ? '≈' : ''}${text}`;
}

export function stakesText(stakes: CashStakes): string {
  return `${formatDollars(stakes.sb)}/${formatDollars(stakes.bb)}`;
}

/** Small blind in units for a cash game, or null when it is not a whole 0.01 BB. */
export function cashSmallBlindUnits(stakes: CashStakes): Units | null {
  const scaled = stakes.sb * UNITS_PER_BB;
  return stakes.bb > 0 && scaled % stakes.bb === 0 ? scaled / stakes.bb : null;
}

/** What was played: "Cash $0.02/$0.05" or "Tournament $2.00 hyper · Daily". */
export function gameLabel(settings: GameSettings): string {
  const g = settings.game;
  if (g.type === 'cash') return `Cash ${stakesText(g.stakes)}`;
  const buyIn = g.buyIn === null ? '(buy-in unknown)' : formatDollars(g.buyIn);
  const format = g.format === null ? ' · format unknown' : g.format === 'other' ? '' : ` ${TOURNAMENT_FORMAT_LABELS[g.format].toLowerCase()}`;
  return `Tournament ${buyIn}${format}${g.name ? ` · ${g.name}` : ''}`;
}

/** Blind structure in BB, e.g. "0.5/1 BB, BB ante 1 BB". */
export function blindsLabel(settings: GameSettings): string {
  const { sb, bb, ante, anteType } = settings.blinds;
  const anteText = anteType === 'none' || ante === 0 ? '' : `, ${anteType === 'bb' ? 'BB ante' : 'ante each'} ${formatBB(ante, bb)}`;
  return `${bbNumber(sb, bb)}/${bbNumber(bb, bb)} BB${anteText}`;
}

export function stakesLabel(settings: GameSettings): string {
  return `${gameLabel(settings)} · ${blindsLabel(settings)}`;
}
