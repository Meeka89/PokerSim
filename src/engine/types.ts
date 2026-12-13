/**
 * Core data types shared by the client, the server, and tests.
 *
 * Amounts are integers in 1/100 BB for logged hands and one-off practice.
 * Tournament event hands use whole chips and store the big blind in chips.
 */

export interface VacantPositions {
  deadButton: boolean;
  deadSmallBlind: boolean;
}

export type Units = number;
/** Units per big blind: amounts are stored in hundredths of a big blind. */
export const UNITS_PER_BB = 100;
/** Two-character card code such as "As", "Td", "2c". */
export type Card = string;
/** A card slot that is explicitly unknown is `null`. */
export type MaybeCard = Card | null;

export type AnteType = 'none' | 'bb' | 'each';
export type Street = 'preflop' | 'flop' | 'turn' | 'river';

export interface CashStakes {
  /** Small blind in cents. */
  sb: number;
  /** Big blind in cents. */
  bb: number;
}

export interface CashGameInfo {
  type: 'cash';
  /** The stakes played, e.g. $0.02/$0.05. The hand itself is recorded in BB. */
  stakes: CashStakes;
}

export const TOURNAMENT_FORMAT_LABELS = {
  hyper: 'Hyper', turbo: 'Turbo', regular: 'Regular', deepstack: 'Deepstack', other: 'Other',
} as const;
export type TournamentFormat = keyof typeof TOURNAMENT_FORMAT_LABELS;

export interface TournamentInfo {
  type: 'tournament';
  /** Buy-in in cents (e.g. 200 = $2), or null when unknown. */
  buyIn: number | null;
  format: TournamentFormat | null;
  /** Optional tournament name, e.g. "Daily Hyper $2". */
  name: string;
  /** Blind level number, if known. */
  level: number | null;
  /** Players left in the tournament, if known. */
  playersRemaining: number | null;
  /** Event hands store whole chips to carry amounts between blind levels exactly. */
  chipAmounts?: true;
}

export type GameInfo = CashGameInfo | TournamentInfo;

/** All amounts use the hand's unit, and `bb` says how many units make a big blind. */
export interface Blinds {
  sb: Units;
  bb: Units;
  /**
   * For anteType 'bb': the single ante the big blind posts for the table.
   * For anteType 'each': the ante every dealt-in player posts.
   */
  ante: Units;
  anteType: AnteType;
}

export interface GameSettings {
  game: GameInfo;
  /** Players dealt in, 2–10. */
  tableSize: number;
  blinds: Blinds;
  /** Starting stack (units) used to pre-fill seats; null means leave seats unknown. */
  defaultStack: Units | null;
}

export interface Preset {
  id: string;
  name: string;
  builtIn: boolean;
  settings: GameSettings;
}

/** How the player reads an opponent. "unknown" when there is no read. */
export type OpponentType = 'regular' | 'unknown' | 'rookie' | 'maniac';
export const OPPONENT_TYPES: OpponentType[] = ['regular', 'unknown', 'rookie', 'maniac'];
/** The original three types. Even random draws saved before the maniac type keep using them, so their seeds deal the same players. */
export const CLASSIC_OPPONENT_TYPES: OpponentType[] = ['regular', 'unknown', 'rookie'];

export interface SeatSetup {
  /** Seat number 1..tableSize, clockwise. */
  seat: number;
  name: string;
  /** Starting stack before antes and blinds; null = explicitly unknown. */
  stack: Units | null;
  /** Opponent type for this seat (ignored for the hero). */
  type: OpponentType;
}

export type ActionType = 'fold' | 'check' | 'call' | 'bet' | 'raise';

export type ChartDeparture = 'action' | 'sizing';

export interface PracticeDecisionReview {
  actionIndex: number;
  street: Street;
  chosen: string;
  frequency: number | null;
  alternatives: { label: string; frequency: number }[];
  reference: string;
  explanation: string;
  kind?: 'chart' | 'uncovered' | 'postflop';
  departure?: ChartDeparture;
  chart?: { id: string; revision: number };
  facts?: { label: string; value: string }[];
  /**
   * Display only, never saved: the same decision graded again with the current rules and the references that applied
   * to it, when the verdict differs from the saved grade. Saved grades and accuracy totals keep the original.
   */
  recalculated?: PracticeDecisionReview;
}

/**
 * A second try at a saved hand's decision, made before the rest of the hand is shown. The hand itself is unchanged. The
 * new choice and the recorded one are graded together, with the same references and only what the hero knew then.
 */
export interface Reconsideration {
  id: string;
  handId: string;
  /** The hand revision the decision was taken from. */
  handRevision: number;
  actionIndex: number;
  savedAt: string;
  action: HandAction;
  review: PracticeDecisionReview;
  /** What the hero did at this decision in that revision, when recorded, and its review under the same references. */
  recorded: HandAction | null;
  recordedReview: PracticeDecisionReview | null;
}

export interface HandAction {
  seat: number;
  type: ActionType;
  /**
   * For bet and raise: the player's total commitment on this street after the
   * action ("raise to"). Calls and all-ins are derived from the stacks.
   */
  to?: Units;
}

/**
 * A simulated player's own lasting tendencies on top of its type, each from -1 to 1: looser or tighter ranges, more or
 * less betting and raising, and more or less willingness to keep calling. Read by opponent policy 3 and later.
 */
export interface OpponentTraits {
  loose: number;
  aggressive: number;
  sticky: number;
}

/** The opponent profile revision a simulated seat played with. */
export interface SimulatedOpponent {
  seat: number;
  type: OpponentType;
  profileRevision: number;
  traits?: OpponentTraits;
}

/**
 * Public tournament facts at the deal that simulated players weigh: players left, the prize for each place from first
 * down to the last paid place, and the average and shortest stack in the whole field (chips).
 */
export interface TournamentPressure {
  playersLeft: number;
  payouts: number[];
  averageStack: number;
  shortestStack: number;
}

/** A reference actually used by a simulated opponent for a particular action. */
export interface OpponentChartAction {
  actionIndex: number;
  chartId: string;
  chartRevision: number;
  chartName: string;
  /** Effective depth minus the chart's depth, in hundredths of a big blind. */
  depthDifference?: Units;
  /** Size of the reference table when it differs from the actual table. */
  referenceTableSize?: number;
}

export type RandomOpponentChoice = OpponentType | 'mixed';

export type SimulationStart =
  | { kind: 'fresh'; random?: { opponents: RandomOpponentChoice } }
  | { kind: 'tournament'; tournamentId: string; handNumber: number; tableNumber?: number }
  | { kind: 'chart'; chartId: string; chartRevision: number }
  | {
    kind: 'hand'; sourceHandId: string; sourceActionIndex: number;
    /**
     * Sampled: unknown and recorded opponent cards alike are drawn from each opponent's assumed range. Shown: recorded
     * opponent cards are kept. Practice copies saved before the choice kept recorded cards.
     */
    opponentCards?: PracticeOpponentCards;
  };

/**
 * Why a logged hand was saved. A hand picked for review (the default, and every hand logged before the choice existed)
 * is a selected example, usually a loss, so it stays out of leak trends. A hand from a fully recorded session counts.
 */
export type LoggedSelection = 'picked' | 'session';

/** Which cards the opponents hold in a practice copy of a logged decision. */
export type PracticeOpponentCards = 'sampled' | 'shown';

export type HandOrigin =
  | { kind: 'real'; selection?: LoggedSelection }
  | { kind: 'practice'; sourceHandId: string; sourceActionIndex: number }
  | {
      kind: 'simulated';
      start: SimulationStart;
      /** Seed for every deal and opponent decision, so the hand can be reproduced. */
      seed: number;
      opponents: SimulatedOpponent[];
      opponentChartActions?: OpponentChartAction[];
      /** Tournament hands: the payout and field facts the simulated players saw. */
      pressure?: TournamentPressure;
      /** Index of the first decision offered to the hero, if the hand reached one. */
      firstHeroAction: number | null;
    };

export interface HandRecord {
  id: string;
  /** 1: amounts in cents/chips. 2: amounts in 1/100 BB. 3: seats carry an opponent type. */
  formatVersion: 3;
  origin: HandOrigin;
  createdAt: string;
  updatedAt: string;
  /** ISO date (yyyy-mm-dd) the hand was played, if known. */
  playedAt: string | null;
  label: string;
  notes: string;
  settings: GameSettings;
  /** When the button is vacant, this anchors clockwise action at the last occupied seat before it. */
  buttonSeat: number;
  vacantPositions?: VacantPositions;
  heroSeat: number;
  seats: SeatSetup[];
  /** Keyed by seat number. A missing seat means its cards are unknown. */
  holeCards: Record<string, [MaybeCard, MaybeCard]>;
  /** Board cards dealt so far; `null` entries are dealt but unknown. */
  board: MaybeCard[];
  actions: HandAction[];
  /**
   * Index into `actions` where the hero faces the decision the player wants
   * to study. The action at that index (if any) is what the hero did.
   */
  decisionPoint: number | null;
  /** Feedback captured when the hero acted in a practice hand. */
  decisionReviews?: PracticeDecisionReview[];
}
