import { heroEntered, type TournamentSummary } from './tournament.ts';

export interface TournamentBankrollSettings {
  opening: number | null;
  targetBuyIns: number | null;
}

export function isTournamentBankrollSettings(value: unknown): value is TournamentBankrollSettings {
  if (!value || typeof value !== 'object') return false;
  const { opening, targetBuyIns } = value as Partial<TournamentBankrollSettings>;
  return (opening === null || (typeof opening === 'number' && Number.isSafeInteger(opening) && opening >= 0)) &&
    (targetBuyIns === null || (typeof targetBuyIns === 'number' && Number.isSafeInteger(targetBuyIns) && targetBuyIns > 0));
}

export function tournamentBankroll(entries: Pick<TournamentSummary, 'buyIn' | 'finish' | 'entryStatus'>[], settings: TournamentBankrollSettings) {
  let spent = 0n;
  let completedBuyIns = 0n;
  let prizes = 0n;
  let finished = 0;
  let cashed = 0;
  let entered = 0;
  for (const entry of entries) {
    if (!heroEntered(entry)) continue;
    entered++;
    const buyIn = BigInt(entry.buyIn);
    spent += buyIn;
    if (entry.finish) {
      completedBuyIns += buyIn;
      prizes += BigInt(entry.finish.prize);
      finished++;
      if (entry.finish.prize > 0) cashed++;
    }
  }
  const profit = prizes - completedBuyIns;
  const balance = settings.opening === null ? null : BigInt(settings.opening) - spent + prizes;
  return { spent, prizes, profit, balance, finished, cashed, active: entered - finished,
    activeBuyIns: spent - completedBuyIns, roi: completedBuyIns === 0n ? null : Number(profit) / Number(completedBuyIns) };
}
