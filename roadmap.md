# No-Limit Hold’em practice trainer

Build a desktop browser app for one player who practices on a PC and sometimes connects to it via remote desktop. A five-minute session should let the player drill a difficult preflop decision, play a hand from that same spot, or review a hand from a real game. Keep the hand library, chart revisions, and practice history on the PC.

## Game presets

There are two game types, **Cash** and **Tournament**. Every hand is recorded in big blinds. The stakes or tournament played are a label on the hand, not a separate preset.

| Setting | Cash | Tournament |
| --- | --- | --- |
| Starting preset | 6-max, 100 BB stacks, blinds 0.4/1 BB | 6-max, 25 BB stacks, blinds 0.5/1 BB, 1 BB big-blind ante |
| What was played | Stakes label: $0.01/$0.02, $0.02/$0.05, $0.05/$0.10, $0.10/$0.25, $0.25/$0.50, or other. The stakes set the small blind in BB. | Buy-in ($1, $2, $3, custom, or unknown), format (Hyper, Turbo, Regular, Deepstack, Other, or Unknown), optional tournament name |
| Spot controls | Table size, position, stacks, prior action, raise sizing, optional rake | Same controls plus small blind and ante in BB, blind level, players remaining, payout structure, and tournament stage |
| Review units | Big blinds. Dollars can be derived from the stakes where useful. | Big blinds for chip EV, payout units for ICM |

Start with a six-handed preset and editable table size. Store each seat’s actual stack so the same hand can have different effective stacks against different opponents. Allow settings to be saved as presets.

## Technical decisions

- **Storage:** a local Node server stores everything in one SQLite file (`data/pokerpractice.sqlite`), with numbered schema migrations and a revision history for each hand. The browser connects at `http://localhost:5317`, which also works over remote desktop. [README.md](README.md) covers launch, backup, and restore.
- **Stack:** React + TypeScript + Vite for the client. A single TypeScript rules engine in `src/engine/` is shared by the client and server.
- **Amounts:** logged hands and one-off practice use exact hundredths of a big blind (2.5 BB = 250). Tournament event hands use whole chips with the recorded big blind for display. Cash stakes and tournament buy-ins are kept with each hand. Hands saved in the earlier cents/chips format are converted automatically when loaded, and any rounding is noted on the hand.
- **Antes:** both big-blind antes and per-player antes are supported, and hyper presets default to the big-blind ante. With a big-blind ante, a short big blind posts the blind before the ante. Per-player antes are posted before the blinds.
- **Partial hands:** a hand can stop at a marked hero **decision point**. Recording the hero's action there is optional, and play after the last recorded action is explicitly not recorded.

## Hand generation decisions (for Milestones 2–3)

- **Spots:** generated hands start from a spot. A spot is an ordinary hand record (setup, prior action, and a marked hero decision), so the same rules engine runs drills, simulated play, and replays. Each deal stores its random seed, so a hand can be retried with the same cards.
- **Drill dealing is fully random,** like a real table. Folding is a single keystroke and the next hand is dealt immediately.
- **Storing drill decisions:** the same rule applies to every preflop action: fold, limp, call, or raise. A full attempt record is saved only when the chosen action departs from the reference chart, meaning the chart gives that action a 0% frequency for the hand. Examples: folding a hand the chart always plays, limping where the chart never limps, calling a hand the chart only folds or 3-bets, or raising a hand the chart folds. A raise in a size the chart doesn't use for that hand is also a departure, even when the chart does raise that hand (for example, 4 BB where the chart raises to 2.5 BB). The record stores the size chosen and the chart's sizes. Actions the chart supports, including one side of a mixed strategy, are saved only as a per-spot count of hand class, action, and chart revision. That way the observed action rates, mixed-strategy frequencies, and opportunity counts in Milestone 4 include every decision, and the leak checks aren't biased.
- **Practice copies of real hands:** the board and the opponents' unknown cards are re-dealt for each run, so practice is about the decision, not one result. Cards that were known in the real hand stay fixed.
- **Simulated opponents:** opponents make decisions through one interface. It receives only what that opponent could see (its own cards, the board, and the action so far) and returns an action, which the rules engine validates. The first opponents are three types built from tendencies you can inspect: regular, unknown, and rookie (Milestone 3). Stronger opponents backed by a language model, through an API or running locally, can be added later behind the same interface. They are not in scope yet.
- **Random fresh tables:** Play offers Random Cash and Random Tournament. The seed chooses 2–6 seats, the button, the hero position and each starting stack. Cash uses 40–150 BB and tournaments use 5–35 BB, with the default blinds and ante for each game. The default random mix picks a profile per opponent, and the player can choose a single type instead. Random tables are saved as fresh practice with their layout, seed and opponent revisions.

## Milestone 1 — Log a real hand and replay it ✅ Complete (verified 2026-11-28)

Build the local data store, game settings, and a guided manual hand-entry screen. Capture game type, stakes or buy-in, positions, blinds and antes, starting stacks, known cards, and street-by-street actions and amounts. Accept a partial hand that ends at the decision the player remembers. Mark unknown details explicitly. Validate turn order, cards, and chip commitments as the hand is entered.

**Done when** the player can enter a $0.02/$0.05 cash hand and a $2 hyper hand, close the browser, reopen either hand, and step through the action with the correct pot, stacks, and amount to call. Editing a mistaken raise size recalculates the replay and flags any later action that has become impossible.

**Verification:**
- The acceptance scenario was walked through in the browser. A $0.02/$0.05 hand: HJ opens, BTN 3-bets, HJ calls, then a flop check-raise at a marked decision point (pot $2.57, $0.80 to call). A $2 hyper hand: BTN shoves 420 into the BB ante, with the BB decision marked (pot 470, 400 to call, effective 420).
- The server was restarted and the page reloaded. Both hands were reopened and stepped through, with the correct pot, stacks, and amount to call.
- Editing the HJ open to $0.50 flagged the BTN 3-bet to $0.45 as impossible and marked every later action as blocked. Fixing the 3-bet to $1.50 re-derived the HJ call as $1.00 and the pot as $4.67.
- Unit tests cover min-raise, incomplete all-in reopening, side pots, uncalled-bet returns, heads-up order, short-stacked big-blind antes, and persistence across reopening.
- Follow-up review verified cumulative short all-ins and calls against an underposted big blind. The API tests cover rejected updates and editable invalid action sequences. The backup test reopens a snapshot taken while the source database is live and checks revisions and presets.
- A desktop Edge smoke check entered and saved $0.02/$0.05 cash and $2 hyper hands, canceled navigation from each dirty editor, and reloaded each replay. After a 2 BB open, the pots were 3.4 BB and 4.5 BB respectively, with 2 BB to call in both. The replay history revealed actions as the player stepped forward.
- Chrome saved a tournament hand with an unknown buy-in and format, replayed it after reload, and verified both unknown values in the copied history and a saved preset. Editing the hand to a $7.25 Turbo saved the updated details.

**Known limits:**
- Straddles, dead blinds, and missed blinds are not modeled.
- An action amount the player doesn't remember can't be entered: every recorded bet needs an exact size.
- Showdown winners and hand results are not recorded yet. *(Resolved in Milestone 3: replays now award every pot and show each seat's net result when the cards are known.)*
- Amounts are precise to 0.01 BB. A custom cash stake whose small blind isn't a whole 0.01 BB (for example $1/$3) is rejected.

## Milestone 2 — Look up ranges and drill hard preflop spots ✅ Complete (verified 2026-11-28)

Create a standalone chart library with an editable 13×13 hand grid. Key a chart by game type, table configuration, hero and opponent positions, stack depth, and action faced, including raise sizes. Support opening, facing an open, and facing a 3-bet. Provide clearly labeled illustrative starter ranges, editable action frequencies, and saved revisions. Show uncovered spots explicitly.

Let the player filter logged decisions into an **observed play** grid. Selecting a cell should reveal the underlying hands, action counts, positions, and stack depths. Keep this separate from the editable **reference range** used to grade drills. A logged fold is evidence of what the player did.

Deal targeted fold/call/raise drills from a selected chart, including hands with mixed actions. After the player acts, reveal the reference frequencies, sizing, and chart revision. Support retries from saved spots.

**Done when** the player can look up button versus cutoff at 100 BB, edit a hand to mix calls and 3-bets, practice that spot, and see both supported actions in feedback. Earlier attempts retain the chart revision used when they were played.

**Verification:**
- The acceptance scenario was walked through in the browser against an isolated SQLite file.
  - Looking up Cash 6-max, BTN facing a CO 2.5 BB open at 100 BB found the "BTN vs CO open" starter chart.
  - Before any edits, folding KQo in a drill was saved as a departure against revision 1 (the chart calls KQo 100%).
  - In the chart editor, KQo was changed to call 50% and 3-bet to 8 BB 50%, and saved as revision 2 with a note.
  - Drilling KQo showed "Supported (mixed strategy)" for both the call and the 3-bet. The feedback listed both actions at 50%, with the sizing and "revision 2".
  - A 3-bet to 10 BB was graded as a sizing departure.
  - After a reload, the drill history still showed the first fold as revision 1 ("now rev 2", chart said call 100%). Retrying it dealt the same K♦Q♣ and explained the revision change.
- **Fully random dealing:** folds the chart supports dealt the next hand immediately and were stored only as counts. A fold of 66, which the chart calls, was saved for review.
- **Unsaved-changes guard:** leaving the chart editor with unsaved changes asked for confirmation, and canceling kept the edit.
- **Chart navigation:** Chrome verified that hero, raiser, and stack filters open unique charts automatically and offer only the matching sizes when several charts fit. Browser Back and **Back to charts** restore coverage and lookup selections after reload. Canceling a switch kept the unsaved edit and the current history entry.
- **Observed play:** two logged hands appeared in the observed-play grid. Selecting a cell showed each hand, its action, position, situation, and depth.
- **Replay regression:** a saved hand replay reloaded and stepped through correctly.
- **Follow-up Edge check:** an observed AJo hand opened a targeted drill, and both the call and the 8 BB 3-bet were counted. The big-blind tournament drill rejected a raise to 25 BB and accepted the 24 BB shove after the ante. With a delayed save, advancing and retrying waited for the result, and retrying a departure kept its link to the original attempt.
- **Drill progress follow-up:** the Drills page shows chart agreement and decision counts across all saved drills and by spot and chart revision. Action and sizing departures have separate counts, with filters and links to retry saved hands. The Edge check confirmed a 60% overall rate from five decisions across two revisions and retried a filtered sizing departure.
- **Departure archive and drill selection:** the Edge check confirmed that archiving and restoring a departure preserves chart agreement and per-chart totals across revisions and reloads. Random drill opened different active charts with different random draws. The SQLite tests cover the archive upgrade, persistence, and backup restore.
- **Random departure review:** the Edge check retried unreviewed departures, kept an incorrect retry's original departure pending, archived it after a supported answer, and returned to Drills when the queue was clear.
- **Low-stakes chart update:** Chrome verified both default coverage grids, a lookup at an uncovered raise size, unsaved chart navigation, the flop/turn/river study tabs, a 10 BB call-off, and both sides of the 25 BB tournament BB 3-bet mix. An isolated cash hand reopened after reload and replayed to the correct 3.9 BB pot. A copy of the schema 7 database upgraded from 20 to 92 charts and reopened with existing hand, chart, and practice history intact.
- **Tournament stack expansion:** Chrome verified the 5, 10, 15, and 20 BB coverage grids and drills at each depth, including the 5 BB big blind's 4 BB shove after the ante, a 15 BB call/reshove mix, and a 20 BB 4-bet shove. The dirty-editor guard and saved hand replay also passed. A copy of the schema 8 database upgraded to 285 charts and reopened with all 114 prior chart revisions and saved records intact.
- **Automated tests:** 59 tests pass. The type check and production build pass. The suite covers
  - range notation, chart validation, and every starter chart;
  - mixed, action, and sizing grading, and chart matching at nearby depths;
  - classifying logged decisions;
  - reproducible seeded deals, and building every starter spot through the rules engine;
  - upgrading a Milestone 1 database (hands kept, starter charts seeded once);
  - stale-save conflicts and departure-only attempt storage that keeps its revision;
  - invalid chart spots, illegal drill actions, and observed decisions with invalid hero cards;
  - correcting the tournament shove in a new revision while retaining earlier grades, and restoring chart revisions, attempts, and counts from a live SQLite backup.

**Known limits:**
- The low-stakes study library covers every legal opening, facing-an-open and facing-a-3-bet position pairing at the listed sizes for cash 6-max at 100 BB and tournament 6-max at 5, 10, 15, 20, and 25 BB. The 5 BB first-in charts use shove or fold. The 5–15 BB libraries include small-open defense, reshove responses, and open-shove call-offs. The 20 BB library also includes small 3-bets and 4-bet shoves. Cash charts assume high postflop rake and no flop, no drop. Tournament charts use equal starting stacks, chip EV, a 0.5 BB small blind, and a 1 BB big-blind ante. Reference frequencies are illustrative approximations. Custom charts cover additional sizes and configurations.
- The 7-max tournament library covers 5, 10, 15, 20 and 25 BB. The first-in ranges use seven-handed benchmarks and LJ is second to act. All 21 pairings have small-open and open-shove defense and 3-bet-shove responses. Deep sets cover small 3-bets, and the blind-versus-blind limp branches cover 10 BB and deeper. Calls that close the action against a modeled shove use the rules engine’s price and pot. The acceptance scenario opens an LJ chart, drills a capped BB call and replays a seven-handed chart-driven action after reload.
- Chrome verified the 7-max coverage selector, switching the LJ chart from 20 to 25 BB, a BB check drill against a limp, and a 3 BB all-in call versus UTG at 5 BB. It stepped through a saved chart-driven UTG open after reload. Dirty chart and hand editors preserved edits when navigation was canceled. Reopening the isolated database preserved the drills and replay. Tests validate all 399 charts and preserve an existing custom seven-handed chart across the upgrade.
- The 50 and 100 BB seven-handed sets each add six first-in charts, open and 3-bet responses for all 21 position pairings, and two blind-versus-blind limp charts. Give the 3-bet and 4-bet lines deliberate deep-stack sizes. Verify the two groups in coverage, drill a mixed BB response at 50 BB, and replay a chart-driven 100 BB action after reload.
- Chrome switched the LJ chart from 50 to 100 BB, recorded a supported 1.3 BB call with 54s at 50 BB, and recorded a BB check against an SB limp at 100 BB. Seven-handed play used the 100 BB UTG chart to open to 2.1 BB and showed its revision after replay reload. The dirty-editor checks and isolated database reopen passed. Tests validated all 100 new spots and played the 3-bet and 4-bet lines at both depths.
- The 35 BB set adds the same standard preflop pairing and limp coverage plus an SB open shove and selected blind 3-bet shoves. Nearby 30 and 40 BB seven-handed benchmarks guide the mixed ranges, and the call-offs use the actual pot odds against each modeled shove. Verify chart switching into 35 BB, a call-off drill, and a chart-driven BB reshove that survives replay reload.
- Chrome switched from 50 to 35 BB, recorded a 31.9 BB call with AA against a BB reshove, and replayed a chart-driven 34 BB reshove after reload. The isolated database reopened with the chart revision and drill count. Dirty chart and hand editors kept their edits when navigation was canceled. The rules tests validate all 56 charts and check the ante in the shove lines.
- At each decision, chart matching uses the closest compatible depth by absolute distance in BB. When both depths cover the spot, 11.5 BB uses 10 BB and 13.5 BB uses 15 BB. A raise at or past the effective stack grades as the chart's all-in only when no live player can call past the chart's all-in; schema 24 re-graded the saved sizing departures this affected (4 on the working data). Since the December 12 audit, a bigger raise that deeper players behind could call is left ungraded with an explanation, and a raise faced that covers what the hero can contest is graded as the chart's effective-stack shove (see Audit fixes). Positions and non-all-in raise sizes match exactly, except on the multiway lines below, which match raise sizes from 0.6 to 1.75 times the chart size. Tournament shoves use the actual effective stack after antes. Drill sizes match the selected chart exactly. Recorded tournament spots must use the tournament preset’s blind and ante structure for chart matching.
- Observed play classifies first-in, single-raised, and 3-bet-pot decisions, and the four multiway lines below. 4-bet-or-more decisions, 3-bets with limpers or callers, and a raise after the hero limped are listed as "Other" without a chart.
- **Limped and multiway pots (schema 21).** Four lines have their own charts: facing limpers, a raise over limpers, an open with callers (squeeze), and an open and a 3-bet before the hero acts (cold 4-bet). Each chart covers one hero seat and any opponent positions, at 1 or 2+ limpers or callers. Tournament sets for 6- and 7-handed tables use 10, 20, 35 and 60 BB, and six-max cash uses 100 BB. The 10–35 BB tournament sets add versions facing an all-in raise. The 6-handed tournament set also gets copies of the seven-handed blind-versus-blind limp lines, which short-handed tables use through the six-max references. That adds 412 starter charts. Simulated regulars and unknowns follow them when they fit. Schema 22 corrects the first release's ranges, where a hand that raised part of the time lost its calling share (77 squeezing half the time but folding the rest) and a few calling ranges skipped a hand (JJ folding while TT called). Each unedited starter chart gets the correction as revision 2; edited charts keep the player's revision. A scan of every multiway chart now finds no pair or suited ace that plays less often than a weaker one, apart from wheel-ace bluffs. Schema 23 adds the same lines at 5, 15, 25, 50 and 100 BB, so every tournament stack in the library has them: the 5 BB set uses the 10 BB jam-or-fold templates, 15 and 25 BB use the 20 BB templates, and 50 and 100 BB use the deep 60 BB templates with their sizes. That brings the multiway set to 813 charts. Spots the player already charted are left alone.
- **Switching charts.** An open chart's switcher changes the hero seat, the situation (any of the nine lines the seat has), the opener or 3-bettor, the limper or caller count, and a raise or an all-in faced, plus the game, players and stack as three short lists. Each change opens the closest chart that keeps the rest of the selection; a seat missing at another table size maps to the seat the same distance from the big blind. The Charts page coverage view uses the same game, players and stack lists.
- **Verified.** On a copy of the working data, chart coverage of saved preflop decisions rose from 1,632 of 2,104 (78%) to 1,970 of 2,105 (94%), and tournament event decisions from 76% to 94%. Most remaining gaps are dead buttons, missing small blinds, forced all-ins and 4-bet pots. The in-app browser looked up a BTN-versus-limper spot, browsed the new coverage table, drilled a BB squeeze spot (76s graded as a supported call), and reopened an older tournament hand whose BTN fold against two limpers now cites the 2+ limper chart. Forty hands against all-Regular opponents ran without errors, with opponents following squeeze, cold 4-bet and six-handed blind limp charts. Tests round-trip every multiway chart through its drill, the decision classifier and the matcher. The parsed chart list is now cached until the charts table changes, so a tournament action is about 20% faster than before the larger library.
- Retrying a saved attempt is graded on the chart's current revision. The original attempt keeps its own revision.
- Charts don't record the small-blind size, so cash drill tables use the 0.4 BB small blind from the default cash preset.
- The postflop study tables use position, prior action, texture and example boards. They cover heads-up and multiway flops, turn barrels and probes, and river value, bluffs and pot odds. They are qualitative references within the chart library.

## Milestone 3 — Play a difficult spot through the river ✅ Complete (verified 2026-11-28)

Allow a fresh deal, a curated starting spot, or a practice copy of a logged decision. Run full betting rounds with legal actions, all-ins, side pots, and showdown. Keep opponents’ private cards hidden during decisions. Offer three selectable simulated opponent types:
- **Regular:** solid, balanced play.
- **Unknown:** a typical player from the pool, used when there is no read.
- **Rookie:** loose, and calls too often.

Give each type inspectable, editable assumptions such as opening range, fold-to-3-bet tendency, and continuation-bet frequency. Save them with revisions, and record on each practice hand which version it was played against.

In hand entry, let the player mark each opponent seat as regular, unknown, or rookie. The default is unknown. A practice copy of a logged decision starts against the opponent type recorded for that seat, and the player can change it.

**Done when** the player can start the same preflop spot against two profiles, finish both hands, then replay each decision. Keep simulated continuations linked to the original decision and store them as practice hands.

**How it works:**
- **Showdown:** the rules engine now evaluates hands (best five of seven) and awards every pot at showdown, including side pots and split pots. Odd units go to the first winner clockwise from the button. Replays show the winner of each pot and every seat's net result. When a live hand or the board was not recorded, the winner is left unknown and the replay says why.
- **Opponent types:** each type is a set of editable percentages, saved with revisions.
  - **Preflop:** an opening range by position, a limp range, 3-bet and call-an-open ranges, a fold-to-3-bet share, and a 4-bet range. Ranges are "the strongest X% of hands," ranked by all-in equity against a random hand (computed once by simulation).
  - **Postflop:** a c-bet frequency, a bet size, and bet, continue, and raise frequencies for five strength levels (monster, strong, medium, draw, weak). Strength counts only what the opponent's own cards add.
- **The decision interface:** every opponent decision goes through one interface that sees only that opponent's own cards, the board dealt so far, the action, and its legal options. A plugged-in decision maker (for example, a future language model) uses the same interface. An illegal decision is replaced with check or fold.
- **Dealing:**
  - Every deal and opponent decision comes from the hand's seed, so a practice hand can be reproduced.
  - In a practice copy of a logged decision, everything before the decision stays fixed: the history, your cards, any known opponent cards, and the board already dealt. Unknown opponent cards are dealt from the hands their type would have played the same way preflop, and the rest of the board is dealt again.
  - A chart spot deals the opener from its type's opening range.
- **Saving:** finished practice hands are saved with a "simulated" origin that records the starting point, seed, and each opponent's type and assumption revision. The source logged hand lists its practice hands, and every replay step where you act offers "Practice from here."
- **Heads-up preflop:** the chart library adds a 100 BB cash raise-or-fold baseline and tournament push/fold at each whole BB from 5 to 10 with the default big-blind ante. Two-player custom and random tables use those frequencies for matching opponent decisions by default. The selected profile handles uncovered and postflop decisions. Saved action references retain the chart and its revision. The acceptance scenario is a 2.5 BB cash open, a 5 BB tournament call for 3 BB into a 9 BB final pot, and replay of the saved chart action after reload.
- **Deeper heads-up tournaments:** at 15, 20 and 25 BB, play the button’s limp, 2 BB raise and shove branches and the BB’s check, isolation raise, 3-bet and defense branches. Support those same spots in the chart picker, drills and practice review. Label the mixed ranges as research-based approximations and calculate shove calls against the library’s ranges with the default ante. Verify that a BB check is counted in a drill and that a simulated isolation raise and a 3-bet retain their chart revisions after replay reload.

**Verification:**
- **Acceptance scenario,** walked through in the browser against an isolated SQLite file:
  - From a logged BTN-vs-CO-open hand (A♥J♦, with the CO tagged as a rookie), "Practice from here" started the same preflop spot against **all Regular** opponents.
  - I called and checked down. The big blind defended, the CO c-bet 4.8 BB, and the hand reached showdown, where the BTN won 17.5 BB on a kicker (+10.2 BB).
  - "Same spot vs Rookie" dealt again. The rookie checked the flop with trips and bet the turn and river, winning 25.6 BB (−12.1 BB for the hero).
  - Both hands were saved as practice hands and listed on the original hand. Each replayed from its decision point, with a banner naming the opponent types, assumption revisions, and source decision. Opponents' cards and future board cards stayed hidden until reached, and the end of each replay reported the winner and net result in BB.
- **Opponents page:** the rookie's limp rate was edited and saved as revision 2. The range preview updated, and leaving with unsaved changes asked first. The hand editor shows each opponent seat's type.
- **Follow-up review:** the Edge check recovered from an invalid stack entry, completed and saved a heads-up all-in, and reopened a linked practice copy of a partially recorded flop. Known cards stayed in their original slots, and opponent cards stayed hidden during play.
- **Decision feedback and hand export:** Edge verified a 50/50 preflop mix, a flop decision using the Regular practice model, and saved feedback appearing after its action in replay. Copy hand from the library and replay wrote the review text to the clipboard. Regression tests verify that a later runout and hidden opponent cards leave earlier feedback alone.
- **Random tables:** Chrome verified both modes, varied cash layouts on consecutive deals, and a tournament hand with the default big-blind ante and a fixed opponent type. A saved random replay retained its mode after reload and opened the matching setup. Reopening the database preserved all three tested hands and counted the completed ones as fresh practice.
- **Heads-up chart play:** Chrome opened both 2-max chart groups, restored the coverage selection, played a 2.5 BB cash open and a 5 BB tournament all-in with a 3 BB call, and showed the chart revision on the correct replay step after reload. The isolated SQLite file reopened with both saved references. The rules tests verify the 9 BB final tournament pot, excess-chip returns, mixed actions, and profile fallback.
- **15–25 BB heads-up tournament follow-up:** Chrome switched between a limp defense and a shove defense, kept the selected coverage group, and recorded a checked BB drill. Custom play used a 3.5 BB isolation raise at 20 BB, a 6 BB 3-bet at 25 BB, and a 15 BB all-in call for a 29 BB final pot. Each chart revision appeared at the right step after replay reload, and a random tournament deal used a covered heads-up range. Dirty chart and hand editors kept their edits when navigation was canceled. The isolated database reopened with the check count and all three chart references.
- **Automated tests:** 128 tests pass. The type check and production build pass. Tests cover
  - every hand category, the wheel, kickers, ties, and board-plays hands;
  - pot awards, including side pots won by different players, three-way splits with an odd unit, and the big-blind ante;
  - unresolved showdowns and invalid card records that must remain editable without a payout;
  - the preflop ranking and postflop strength levels;
  - each type's preflop choices;
  - the opponent view never containing other players' cards;
  - seeded reproducibility, and 300 full hands per type with only legal actions and chips conserved;
  - a guaranteed all-in runout, rejected hero actions, and the first hero decision after an opponent acts;
  - a plugged-in decision maker, and practice copies keeping their history, cards, and seat types;
  - schema 7 (profile revisions, stale saves, and backup restore) and format 2 hands loading with unknown seat types;
  - API validation of opponent types and simulated origins.

**Known limits:**
- Simulated opponents use editable tendencies and five broad strength groups. Each choice uses the current board, public action, legal options and the opponent's own cards. The model makes each decision individually across streets.
- Ranking hands by equity against a random hand undervalues suited connectors, so the types open hands like 76s less than real players do. Edit the percentages to taste.
- In a practice copy, opponents' unknown cards are narrowed only by their preflop actions. Their later recorded actions are not used, and the replay notes say so.
- A practice hand is saved when it ends, or when you choose "Stop and save." Leaving mid-hand asks first and then discards it. It can be re-dealt with "Play this spot again."
- In a practice copy, seats with unrecorded stacks play with the default stack (100 BB for cash), and the notes say so.
- Hand descriptions name the hand category but not kickers ("Pair of kings").
- No language-model opponent exists yet; only the interface for one.

**Opponent realism follow-up.** Fallback preflop play defends less against oversized opens while keeping the response to standard opens close to its baseline. Postflop decisions use position, board texture, pot odds from contestable chips, and the players still in the hand. Bet sizes track the blind and context, and ordinary bets can leave chips behind. Saved profile revisions keep the rules that produced them. The audit ran 360 seeded cash and tournament hands per version across the three profiles. All 720 hands completed legally and conserved chips. Opponent all-in actions went from 78 to 44 in those samples. Chrome replayed the same river overbet spot and confirmed the revised regular folded the marginal pair.

## Milestone 4 — Explain decisions and surface recurring leaks ✅ Complete (verified 2026-12-02)

Review real and simulated hands using only information available at each decision. Each review should identify the action, alternatives considered, comparison method, assumptions, and any missing inputs.

| Evidence | Feedback the trainer can give |
| --- | --- |
| Verifiable calculation | Show pot odds or a demonstrably lower-EV action under fully specified inputs, with the arithmetic and units. |
| Matching reference chart | Show position, depth, sizing, and recommended frequencies. Identify departures from that chart. |
| Opponent model | Explain how an alternative performs under the selected range or tendency and whether the conclusion changes under another plausible profile. |
| Incomplete evidence | Identify which missing stack, sizing, range, or payout prevents a verdict. Leave the decision available for later review. |

Extend the Milestone 2 drill dashboard into a progress view with separate filters for real cash hands, real tournaments, drills, and simulated hands. Compare observed action rates with applicable references by position, effective depth, and action faced. Display opportunity counts, chart coverage, and sample dates. Make potential overfolding actionable by linking a trend to its decisions and a retry drill. Manually selected hands describe the sample the player entered. Broader claims about the player’s overall game require representative history. Track mixed-strategy frequencies across attempts.

**Decision review by street.** Preflop feedback uses the matching named chart revision, including the selected chart for the first decision in chart-targeted play. It accounts for the table size, effective depth, positions, sizes, blinds and legality. Uncovered decisions show the coverage gap. Saved grades retain their original context. Replays can derive a review for earlier records without rewriting them. Postflop feedback shows exact visible hand and pot facts. For supported heads-up closing calls it enumerates runouts against the action-weighted opponent range from saved assumptions, showing conditional chip EV before rake.

**Preflop feedback colors.** Chrome verified that an 8.2 BB raise against an 8 BB chart size appears as a yellow sizing departure, and a fold the chart never takes appears as a red action departure. The colors carry through drill history, saved replays, and tournament review.

**Verified.** Chrome showed a saved 50/50 mix from the archived revision, left an uncovered opening size and missing cards unrated, and showed 24.2% required pot share for a capped flop call before a losing runout. A live 7-max tournament decision kept its chart revision in replay after reload. The isolated database reopened with its original saved grades.

### Observed-play stats from practice hands

Add a stats summary to **Observed play** based on the hero’s actual choices in saved practice hands. Show percentages with their underlying counts and let the player open the contributing hands. Support breakdowns by game type, position, effective stack, and date. Show real-hand samples and drill agreement as separate views.

| Stat | How to count it |
| --- | --- |
| VPIP | Share of eligible hands where the hero voluntarily put chips in preflop. Forced blinds and antes do not count. |
| PFR | Share of eligible hands where the hero made at least one preflop raise. |
| 3-bet | Share of legal 3-bet opportunities where the hero reraised the first preflop raise. |
| Fold to 3-bet | Share of times the hero folded after their own preflop open was 3-bet. |
| Flop c-bet | Share of eligible flop opportunities where the hero, as the last preflop aggressor, made the first flop bet. |

Use fresh deals with enough recorded preflop action for the whole-hand VPIP and PFR sample. In chart starts and practice copies, count only opportunities reached after the player takes control and show those as a separate targeted-practice sample. Exclude decisions with missing or invalid action history that prevents identifying the opportunity. Show the eligible denominator for every stat, including when it is zero.

**Implemented.** Observed play groups real, fresh, and targeted hands with filters for game, position, effective stack and date. Clicking a rate lists the counted and missed opportunities and opens replays at the decision. Whole-hand VPIP and PFR use hands with a recorded hero action and enough history to establish both results. Targeted VPIP and PFR describe the preflop actions after the handoff. The first chart comparison covers the big blind facing a lone button open and uses the current chart's fold frequencies for the hole-card classes in the sample. Unsupported sizes, unknown cards or depths, and unavailable chart raises stay outside the comparison. The original drill and practice feedback keeps its saved reference.

**Stats acceptance check.** In a fixture with four eligible fresh hands, two voluntary entries, one preflop raise, and one 3-bet in two legal opportunities, show VPIP 50% (2/4), PFR 25% (1/4), and 3-bet 50% (1/2). A copied open stays outside the fresh-hand counts, and the player can inspect the decisions behind each percentage.

**Verified in Chrome.** The four-hand sample showed all three expected counts, and a targeted response to a copied open counted only after the handoff. The big-blind sample compared two folds against 0.5 expected folds and identified a third decision with missing cards. The check opened a drill from that comparison, replayed a saved decision after reload, and confirmed the flop evidence hid the turn and river. Game, position, depth, and date filters all changed the eligible sample. Unit tests cover a mixed strategy, invalid or incomplete history, and identical action rates after winning and losing runouts.

### Practice results graph

Start with a cumulative **net result in big blinds** graph. Each completed practice hand with a known result adds the hero's chips won minus chips contributed, converted using that hand's big blind. Plot net BB against completed hands. Keep fresh deals and targeted practice separate, and let the player filter cash and tournaments. Show the sample size, exclude unfinished or unresolved hands, and link graph points to their replays. Use the street-by-street feedback to track decision quality.

Add an **all-in adjusted EV** overlay after the results graph. Start with heads-up all-ins where both hole-card pairs are known and betting closed before the final board card. Use the board at betting closure and enumerate the remaining runouts, including ties. For eligible hands, replace the actual pot award with the hero's expected share and subtract the hero's contribution after uncalled chips are returned. Use the observed result for other hands and show how many hands received an adjustment. Keep both lines in BB. Tournament payout EV belongs to the ICM milestone.

**Graph acceptance check.** With 50 BB contributed to a 100 BB pot and 70% equity when betting closes, the actual graph moves by +50 BB for a win or −50 BB for a loss. The adjusted graph moves by +20 BB in either case.

**Implemented.** Practice results shows both lines in BB, a count of completed and adjusted hands, filters for game and sample, and a replay link for every point. Actual results load first while a background worker enumerates eligible runouts. The adjusted result uses the pot after uncalled chips come back and preserves the showdown rules for split pots. The chart visits hands in deal order and uses the whole recorded practice hand for the net result.

The sample selector separates random and custom deals. The graph reports blind-seat frequency and total forced posts in BB. The default actual net includes all contributions. The optional after-posts view uses your stack immediately after posting blinds and antes as each hand's starting point for both series.

**Verified.** The 70% acceptance fixture yields +20 BB with either a +50 BB win or a −50 BB loss. Chrome plotted a saved winning and losing runout with the same adjustment, changed the game and sample filters, and opened and stepped through a replay after reload. The test database reopened with the same results.

The forced-post check verified that a tournament BB fold shows −2 BB in actual net and 0 BB after posting. Chrome checked both lines with random-only, custom-only and targeted samples, and confirmed that opening and reloading a hand still works.

**Done when** the player can open a possible overfolding trend, inspect every contributing decision, see why it was flagged, and practice comparable spots. Winning and losing the same recorded runout-independent decision yields the same strategic assessment.

**Trends.** The Trends page compares preflop action rates with the reference charts, for real cash hands, real tournament hands, simulated hands and drills, each kept separate.
- **The comparison:** each decision adds the chart's frequencies for the exact hand held, so mixed strategies and uneven deals are accounted for. Spots are grouped by game, table size, depth, hero position and action faced.
- **Flagging:** a trend is flagged when a spot has at least 10 decisions, and an action was taken at least 2 times more or less than expected, by at least 2 standard deviations. When every hand in the spot has a pure chart action, each extra action is a departure and the flag says so.
- **Flagged trends:** each shows why it was flagged, with the counts and percentages. It also shows the chart revisions, the sample dates, and every contributing decision, which opens at its replay step. The decisions that make up the gap are marked. A per-hand table tracks mixed strategies, and practice links drill the hands behind the gap.
- **References:** logged hands use the current chart revision. Drills use the revision drilled, including archived departures. Decisions without cards or without a matching chart are listed with the reason.

**Verified.** Twelve logged big-blind defences against a button open produced "Possible overfolding": 10 folds against 4 expected, with the six folded small pairs marked. A hand without cards was listed as not comparable. A marked decision opened at its replay step, and the practice link drilled only those pairs. The drill then counted in the separate Drills sample. Tests cover the statistics, a mixed strategy, small and chance-sized gaps, pure-chart departures, separate samples, missing cards, drill evidence that keeps its revision after a chart edit, and identical evidence from a won and a lost runout of the same decision.

**Known limits:** trends cover preflop charted spots only. Postflop leaks still rely on per-decision review. Opponents and sizes are combined within a spot. Logged and simulated hands are compared with the current chart revision rather than the revision current when they were played.

## Milestone 5 — Add payout-aware hyper practice

Offer short-stack shove/fold and call-off spots with editable stacks, blinds, and antes. Add money-bubble and final-table scenarios. For supported all-in comparisons, calculate chip EV and independent chip model (ICM) payout equity from remaining stacks, payouts, and explicit range/equity assumptions. Show fold, win, lose, and tie outcomes as applicable. Label the supported scope of each calculation.

**Done when** the player can keep cards, ranges, and stacks fixed, change payouts, and see how the payout-EV comparison changes while chip EV stays fixed. Missing payout or remaining-stack data leaves ICM review pending.

**First drill.** Play → Final-table ICM practice starts with seven players left and a big-blind call or fold facing a button shove. Customize the cards, shove range, seven stacks, blinds, antes and finishing prizes. Set seventh place to zero for a six-paid bubble. Winner takes all moves the current prize pool to first place so the same hand can be compared under both payout schedules. Chip EV and ICM payout EV use separate units and account for ties and any uncalled chips. Saved decisions retain their original assumptions and estimates.

**Small-blind shove drill.** With seven remaining and the action folded to the small blind, compare shoving against folding. Edit the big blind's calling frequencies and see the blocker-adjusted fold rate, the contribution of each response to chip EV and payout EV, and the stacks and payouts after each outcome. New spot deals 5–15 BB stacks after antes for the two blinds. Other table configurations remain available for future drills.

**New spot** deals new stack sizes and a playable hand under the current payouts, blind structure, and button range. Each deal gives at least one uninvolved player a short stack.

**Verified.** Chrome kept the call advantage at 0.80 BB after changing only the payouts. The example prizes favored folding by $11.36, while winner takes all favored calling by $3.97. Chrome also checked missing stacks and payouts, the zero prize on the bubble, and reopening both decisions from an isolated SQLite file. Rules tests cover a capped call, an odd chip on a split, and an eliminated player's final prize.

Chrome dealt successive new spots with a custom ante, bubble payouts, and a mixed shove range. It hid the previous answer and reopened the exact saved stacks and cards after reload.

For the small-blind QJo example, Chrome showed a 70.5% big-blind fold rate and a 1.49 BB shove advantage. The example prizes favored folding by $0.81, and winner takes all favored shoving by $7.34 with chip EV unchanged. Chrome checked missing payouts, the loss on the bubble, and saved attempts from both drills after reload. Rules tests also cover mixed calls with blockers, always-fold and always-call opponents, and a capped call with an odd chip on a tie.

**Payout-aware review in tournament play.** A call or fold facing a heads-up all-in can show chip EV and ICM payout EV separately once payouts are locked and nine or fewer players remain. The review covers calls that close the betting and contest a single pot. It uses the saved opponent assumptions and the whole field's stacks, holding stacks at other tables fixed. Chrome played a staged bubble decision, saved a call worth about +4.3 BB in chip EV and −$3.76 in expected prize money, and reopened the values in the replay and losing-hand export. Engine tests verified that changing only payouts flips the payout verdict, that future cards and the opponent's actual cards leave the estimate unchanged, and that capped calls and odd chips on ties settle correctly.

## Milestone 6 — Full tournament practice

Start with a full single-table tournament. Choose field size, starting stacks (including unequal stacks), payouts and a blind and ante schedule. Advance levels after a configurable number of completed hands. Rotate the button, carry stacks forward from each settled hand, handle eliminations and simultaneous finishes, and continue until the hero is eliminated or wins. Show the level, next blind increase, players remaining and the player's eventual finish and prize.

Use the same engine as regular play for betting, all-ins, side pots, ties and awards. Keep the tournament chip ledger in integer chips and retain each hand's blind level, starting stacks and links to its replay. Save the event with enough state to resume at the same decision or the next hand. Keep event finishes and prizes separate from single-hand practice results. Later, extend the event to multiple tables with opponents playing between hero hands, table balancing and consolidation into a final table.

**Done when** the player can start an unequal-stack hyper tournament, play through a blind increase and eliminations, close and resume the app mid-event, and replay the final hand. Verify that the chip total stays constant across the level change and that the finishing order and payouts match the selected structure.

**Single-table milestone implemented.** Play → Hyper tournament opens the seven-player preset, with support for two to seven players, editable chip stacks, custom prizes and completed-hand blind levels. Each hero decision is saved. Completed hands and the tournament settlement are written together, with replays retaining the level, chart references used and original chip amounts. Event results have their own history. Multiple tables remain a later extension.

**Random tournaments.** The Random stacks option redistributes the chosen starting chip total among the selected players and picks the opening button. It carries through the selected blind levels, payouts, and opponent setting. Each event keeps its original randomly dealt stacks with its saved state.

**Short-handed preflop charts.** Three- to five-player cash and tournament hands can use the six-max references for the seats nearest the button. Three-handed starts with BTN, four-handed with CO, and five-handed with HJ. Actual positions, stack depths, legal actions, and the chart revision travel with the review.

**Empty button and small blind seats.** When a bustout leaves the button or small blind seat empty, the remaining players keep the full table's position names, so decisions match the charts for that table size; simulated opponents use them too. The review explains what the empty seat changes: one fewer player after the cutoff, or no small blind in the pot. On a copy of the working data, 52 of 57 such decisions now have a chart, short-handed cash practice gained five, and coverage of all saved preflop decisions rose from 93.7% to 95.6%. Tests grade a four-handed cash raise against the six-max CO chart and a dead-button cutoff open against the 7-max chart.

Chrome verified a four-handed cutoff open at 24 BB and the button's 50/50 response against the six-max 25 BB charts. The references appeared in replay after reload. An older in-progress tournament loaded the six-max references for the next decision.

Chrome started two random events with different stack layouts and opening buttons, checked that a repeated start request kept the original deal, and resumed and replayed the saved event. A custom start kept the selected prizes, blind pacing, and opponent type.

**Verified.** Chrome started an unequal-stack seven-player event, reopened the SQLite file mid-hand and resumed at the same decision. It played through the blind increase and six eliminations, conserved 1,565 chips, awarded $9 and $5, and stepped through the final saved replay after reload. The rules tests also verify side pots, tied prizes and the heads-up big blind.

## Milestone 7 — Tournament bankroll and event review

Track a simulated opening bankroll, entry fees, prizes, profit, cash rate and return on investment (ROI). Count a saved tournament entry once and apply its payout once. An active entry reduces the available balance. Finished-event ROI is profit divided by completed-event entry fees. Let the player set a target in buy-ins and see what the bankroll covers at the selected entry price.

Add a slower, deep-stack single-table preset. Show a chip leaderboard, the average and the smallest active stack. After each event, surface decisions the chart gave zero frequency and postflop calls with negative modeled chip EV. Link to their exact replay steps. Copy the complete winning or losing hand histories in one action, including blind levels, net BB and the evidence recorded for each decision.

**Done when** paid and unpaid finishes, a free entry, and an in-progress entry reconcile after reload. Verify the same bankroll after retrying a start. Open a reviewed decision, copy winning and losing batches independently, and check that a supported decision with a losing runout is judged on the decision evidence.

**Implemented and verified.** Chrome reconciled three finishes and one active entry, checked the 100 BB preset and active stack standings, copied both batches, and replayed a flagged action after reload. The SQLite checks restored bankroll settings from a backup and counted a retried event once. Review tests checked that a supported losing decision stays out of the flagged list and that negative modeled calls sort by chip EV.

**Biggest losses.** The tournament reviewer lists losing replays by net chips lost and shows the BB loss at each hand’s blind level. Chrome opened the biggest loss after reload, showed its supported 50/50 decision and losing runout, and copied the full losing batch.

**Tournament stats over time.** Play → Tournament stats graphs ROI (per period and running), buy-ins and prizes, preflop chart agreement, postflop call-or-fold agreement with the recorded estimate, and placement (share of the field beaten, with cash rate), grouped by local day, week or month and filterable by buy-in. ROI, profit and placement use finished events; buy-ins and decision rates include events still running. Events watched without registering are left out, as in the bankroll, and prizes, profit and placement fall in the period the hero finished rather than the one the event started. Postflop agreement uses payout EV where the review recorded it, otherwise chip EV, and only closing heads-up calls and folds carry an estimate, so its samples are small. Engine tests cover the payout-over-chip priority, hero-only counting, tie placement, and local day, week and month grouping.

## Milestone 8 — Multi-table tournament practice ✅ Complete (verified 2026-12-02)

Start with a small freezeout field on multiple seven-seat tables. Simulate regular entries before the deal and late entries through a configurable blind level. Add each accepted entry's prize contribution to the displayed pool, with any fee tracked separately. Close registration at the end of that level, reject further entries, and lock the field size, prize pool and payout schedule. Let the hero register once during either window. Keep the admission schedule and cutoff reproducible across reloads.

Simulate hands at unattended tables between the player's hands with reproducible seeds and shared blind levels. Add late entrants with full starting stacks and a legal seat at a hand boundary. Preserve player identities, stacks, eliminations and finishing prizes. Keep the field leaderboard current, and record table and seat moves in a saved event log.

Use distinct procedures for breaking and balancing tables. Draw new seats when a table breaks, and for balancing move the player due to post the big blind to the appropriate open position, with small blind exclusions and any required play pauses. Model vacant seats, button and blind obligations, then consolidate to a single final table. Use the [Poker TDA seating, breaking and balancing rules](https://www.pokertda.com/view-poker-tda-rules/) as the reference. A quicker background model can follow once it preserves the same ledger and seating rules.

**Done when** regular entries fill three or more tables, late entries increase the prize pool and the first attempted entry after the cutoff leaves it fixed. Reload in late registration and confirm exactly the same remaining arrivals. Play through a table balance after a bustout, a hero move, a table break and final-table consolidation. Reload at a move and verify the same seat, next blinds, active players, total chips and payouts. Verify a blind-edge move, a tie and a concurrent elimination. Include multi-table finishes in the bankroll and export the hero's hands across every table played.

**First fixed-field event implemented.** Play → Tournaments offers 21 players at three seven-seat tables. At each settlement the other tables play seeded hands at the same level, and the event saves the field stacks, seats, results, and hero replay together. Players eliminated at different tables in the same round tie and split their prizes, while eliminations at one table rank by starting stack. Chrome verified all three tables, a change to off-table stacks, and resuming the same field and hero decision from SQLite. A seeded engine test reached the final table and paid $17 to first with all 10,500 chips and $42 in prizes accounted for.

**Table moves and blind rotation verified.** Tables that break draw new seats, and balancing moves the player due the big blind next to the shortest table in big-blind order, excluding its small-blind seat. Moves finish before the next round is dealt at any table. Vacant button and small-blind positions carry through the deal, saved replay and next blind rotation. Move history records the old and new table and seat. Chrome verified dealing a hand from a saved bustout fixture, moving the hero into a lone big blind, and reloading with the same seat, stack, blind and 105,000 chips in play. Rules tests verify later big-blind placement when the next blind is occupied, the transition to heads-up, and final-table consolidation.

**Playable registration verified.** The MTT preset can open with 20 regular opponents plus the hero if they enter up front. The hero can also watch simulated rounds and register once before the cutoff. Late players bring configured full stacks. They draw seats before cards are dealt and wait a hand if their seat is between the button and small blind. The fee stays out of the prize pool. The selected cutoff locks the field count, pool, and cent-exact payout schedule. Paid places follow the field at 15% of entries, rounded up, which sits between the 10–15% of live events and the roughly 20% of small recreational events. More late entries therefore pay more places. Events saved before this standard structure keep their weighted payouts. The fixed 21-player preset uses the same structure and pays four places.

**Larger fields.** Timed through the store on a fresh database, a fold and the next deal take about 0.2 s at 100 players, 0.3 s at 500 and 0.5 s at 1,000, and the saved event grows from about 80 to 160 KB. Playing out a 1,000-player field after the hero busts takes about 11 s on Turbo, 19 s on Regular and 40 s on Deepstack, all within the 5,000-round limit.

**Field setup and structure presets.** Any field from 2 to 1,000 players (raised from 100, with up to 500 late entries) starts with one starting stack for everyone, at several tables when it has more than seven players or late registration. Deepstack, Regular, Turbo and Hyper set 200, 100, 50 and 25 BB with 15, 10, 6 and 3 hands per level on one blind ladder. Late registration takes a range of late opponents, and the count is drawn reproducibly from it when the event starts. Single tables pay like sit-and-gos: winner takes all up to 5 entries, two places for 6–8 and three from 9. A randomized engine run of 40 setups, up to 100 players and 17 tables, kept every chip, balanced tables within one player and paid exactly the locked pool. The simulated bankroll charges only accepted hero entries. Chrome verified opening tables, both ways to enter, growth and reload during registration, identical final payouts after another hand, and an attempted first entry after closing that left the saved run unchanged. Seeded engine runs verified finalizing an early bustout and paying the full locked prize pool at the end.

**Field strength by buy-in.** Low-stakes losses showed that study charts drove most preflop decisions for every opponent type, so rookies played like regulars before the flop. Each profile now sets a study-chart share: 100% for regulars, 50% for unknowns and 0% for rookies, who play their own limp-and-call ranges. A fourth type, the maniac, covers loose-aggressive recreational players. **Mix for the buy-in** draws opponents from shares that grow toward regulars with the buy-in, set a little tougher than the mostly recreational fields that reviews describe at low stakes. Older profile revisions, saved events and random practice tables keep their behavior. Seeded $2 events measured VPIP of 22% for regulars, 26% for unknowns, 38% for rookies and 49% for maniacs. With a bot in the hero seat across 50 events each, before the maniac was added, regulars and unknowns cashed 28% and rookies 14% (19% is even).

**Acceptance run.** The in-app browser played a $2 Turbo event from a separate SQLite file. Twenty regular entries filled three tables, and late entries raised the pool from $36.00 to $50.40 with 28 entries and five paid places. A copy of the database made mid-registration, served by a second server, produced the same arrivals as the original after the same round. On that copy, an entry attempted after registration closed returned "Late registration is closed." and left the saved event unchanged. The hero registered late and was moved into the big blind when a fourth table opened. The hero then moved again when that table broke, and made the final table after a later break. Reloading at each move restored the same seat, next blind increase, players remaining, 140,000 chips and payouts. Three rounds with two eliminations ranked the busted players by starting stack. The hero finished seventh, the bankroll charged one $2 entry, and copied histories covered hands from tables 3 and 4. After a reload, the final hand replayed through showdown. No cross-table tie happened in this run, so ties and split prizes rely on the seeded engine tests.

**Playing out the field.** The run above left places 1–6 open, because the other tables stopped once the hero was out. **Play out the rest of the field** now plays the remaining field with seeded rounds, including any late registration still open, until one player holds every chip. Events without registration keep a round count so their blinds keep rising. On a copy of the saved database, it finished an earlier seven-player hyper, a fixed 21-player event and a 120-entry event with 37 players left. Each had places from 1 without gaps, paid exactly its pool, kept its chip total and showed the same results after reload. The 120-entry event ended at level 23 in under a second, with 25 cross-table ties. Two players tied for 11th split $6.45 and $5.94 as $6.20 and $6.19. Engine tests repeat a play-out from the same saved state and cover a fixed field, a single table, and a watcher who missed registration.

## Audit fixes — December 12, 2026 ✅ (verified 2026-12-12)

The audit in [audit/README.md](audit/README.md) found feedback that could reward a costly decision. Saved grades and chart revisions are kept as they were: when the corrected rules grade a saved decision differently, the replay and the copied hand history show a separately labeled **Recalculated** review under the saved one, and accuracy totals keep the saved grade.

- **River estimates use the bet size.** Opponent ranges now weight each postflop action by the chance of that action *and* its final amount after rounding, capping and all-in adjustment. A size the saved model never chooses shows the estimate as unavailable. Preflop and copied logged actions still match by type, because profile preflop sizes do not depend on the cards and logged sizes came from a real player. The audit spot now matches its independent calculation at every size (−5.3, +8.09 and +7.75 BB for the policy 2 Regular).
- **One effective-stack rule.** A raise past the chart's all-in is credited as the all-in only when no live player can call past it; otherwise the review says who covers it and what raise would match. A raise faced that the hero cannot fully match is the chart's effective-stack shove for reviews, simulated players and the chart lookup, with a note that the excess returns. A 15 or 200 BB shove against a 10 BB big blind uses the 10 BB shove chart.
- **Hand entry.** A rejected or unapplied amount (stacks, blinds, antes, custom buy-ins and stakes, edited action sizes) blocks Save and preset saves, focuses the field and counts as unsaved for navigation. Escape restores the saved value. New hands take the local calendar date.
- **Tournaments.** The fee is a percentage of the buy-in (default 10%), shown next to it with the prize-pool contribution, whether or not late registration is open. A paid event whose fee takes the whole buy-in, or a free event, needs a guaranteed pool. The chosen structure is saved as the hand format (Regular, Turbo, Deepstack, Hyper).
- **Opponent policy 3 (schema 25).** Every profile gets a new revision on policy 3; earlier revisions and the events pinned to them keep their policy. Policy 3 calls covering shoves on the chips it can contest, never folds a guaranteed split on the river (royal-flush or locked-quads boards), mixes four overlapping bet sizes for every strength so the size no longer reveals the hand, shoves with 10 BB or less in tournaments, tightens calls against a covering stack under payout pressure (strongest on the bubble, and when a much shorter stack is still in), and gives tournament players lasting traits (looser or tighter, more or less aggressive, stickier) shown in the replay as "calling station", "aggressive regular" and similar. Pressure and traits are saved on each hand so later reviews see what the player saw.

**Verified.** 334 automated tests, the type check and the production build pass. New tests cover the audit's three river sizes, a capped bet, hidden-card invariance, the 55 overshove, a capped overshove, an unknown stack behind, a side pot, the 10/15/200 BB shoves, recalculation display, fee and guarantee validation, watched and missed events, finish-period grouping, local dates, locked boards, a four-flush board, overlapping sizes, bubble pressure on a 12 BB stack facing a covering shove with a 2 BB stack elsewhere, short-stack shoves and traits. With policy 3, the audit's field sample measured VPIP 32.6% at $1 and 28.6% at $100 (32.2% and 28.2% before), and every river size in the audit spot came from the same 611 combos. In-app browser checks on an isolated SQLite file: entering 17.125 BB blocked Save with the message and focus on the field, canceling navigation kept the edit, 17.12 BB saved and reloaded; the 100 BB overshove replayed as not graded after reload, with the old saved grade and its recalculation shown together; the chart lookup matched a 15 BB shove at 10 BB effective; a $0.20 event showed a $0.02 fee and refused a 100% fee; a watched $2 Turbo event saved its format and fee and added no stats row.

**Known limits.** Payout pressure is a heuristic from the remaining prizes, not an ICM calculation, and the bots still see their own table's stacks plus the field's average and shortest stack only. Bot frequencies are not calibrated to CoinPoker samples. A recalculated tournament review reuses the saved payout facts, because the decision-time prize snapshot is not rebuilt in replays.

## Real-hand review and chart flashcards — December 12, 2026 ✅ (verified 2026-12-12)

Step 4 of the audit's order. The player mostly logs losing hands, so this keeps those examples out of leak detection and lets each one be reconsidered before its result is seen.

- **Picked or session.** Every logged hand records why it was logged. Picked for review is the default, including all existing hands. Trends list picked decisions one by one and never flag them. Session hands keep the cash and tournament trend samples. Observed play separates the two.
- **Library filters.** Source and game are separate filters, with a losses-only option, so logged tournament losses can be listed on their own.
- **Decision first.** A logged hand opens at its marked decision. Until it has been reconsidered, the rest of the hand, the result and the review stay hidden. The player's new choice is graded next to the recorded one, using the same references and only the information available at that decision, and saved with the hand revision (schema 26). Any hero decision can be reconsidered the same way.
- **Decision and result.** Each graded decision is paired with the result: a supported decision with a losing result, a departure that won anyway, or no verdict when nothing covers it. Logged heads-up closing calls are modeled with the seat's assigned opponent type, by action type only.
- **Practice copies.** Opponent cards are drawn from their ranges by default, narrowed by every recorded action type; the cards they showed can be kept instead. The choice is saved on the practice hand.
- **Charts.** Charts open read-only with an Edit step that warns about simulated opponents. Lookups and flashcards label matches exact, close or a large approximation (more than 2 BB and 20% from the actual depth), and show actual depth, chart depth, raise faced and ante together. Reviews flag the same large gaps.
- **Flashcards.** Study → Flashcards shows one hand at a time from a chart, with Space to reveal the mix and grid and arrow keys to move. Decks: all hands, hands that ever play, mixed hands. Charts can be pinned.

**Verified.** 347 automated tests, the type check and the production build pass. New tests cover a 50/50 mixed spot reconsidered after a losing showdown, identical grades whatever the later cards, refused illegal and out-of-turn choices, missing hero cards (no verdict), a logged river call modeled by seat type that changes with the type, sampled and shown opponent cards, picked hands that would otherwise be flagged, and saving, conflicting, reopening and listing second tries and pins. In the in-app browser, on a copy of the working data file (4,039 hands, migrated to schema 26 with all 8 logged hands picked): Logged + Tournament + Losses only listed the 4 logged tournament losses. The BB vs UTG hand opened at its river decision with the opponent's cards, the result and later reviews hidden. Choosing Fold saved a second try. The replay then showed the recorded call as supported by the estimate (+2.27 BB under the assumed Unknown model) with a losing result. After a reload the hand opened at the decision with the second try listed, and stepped to the end. Switching another hand to Part of a full session asked before discarding the unsaved change, saved, and moved it to the session tournament sample. A practice copy dealt the HJ J♦T♦ from its betting range instead of the recorded A♠J♥. An 80 BB 7-max lookup was labeled a large approximation of the 35 BB chart, and its flashcards revealed with Space and advanced with the arrow keys. The pin carried to the chart page, which stayed read-only until Edit chart.

**Known limits.** The library still shows each hand's net result, so a hand's outcome is visible there before it is reconsidered. A logged opponent is modeled by the type set on the seat, which is an assumption. Multiway and non-closing postflop decisions still have no verdict.

## Six-handed deep tournament charts — December 12, 2026 ✅ (verified 2026-12-12)

Six-handed tournaments had opening, open-defense and 3-bet charts only up to 25 BB, so a 50 BB six-handed decision was graded against the 25 BB chart as a large approximation, and bots opened 25 BB ranges.

- **Coverage.** 111 six-handed charts at 35, 50 and 100 BB, each copied from the seven-handed chart for the seat with the same players still to act (7-max LJ becomes 6-max UTG; 7-max UTG has no copy). The 35 BB calls against 3-bet shoves keep their equity-based ranges. Schema 27 inserts them as new charts and leaves any spot that already holds a player's chart alone.
- **Simulation.** New six-handed hands at those depths pin the new charts, so bots that follow the study charts play deep ranges. Hands already in progress keep their pinned revisions.

**Verified.** 348 automated tests, the type check and the production build pass. A new test checks the seat mapping, the frequencies against the seven-handed source, an exact lookup for a 6-max 50 BB UTG open, and that a player's own chart at a copied spot survives the migration. In the in-app browser, on a copy of the working data file migrated to schema 27, a 6-max 50 BB BB vs UTG open lookup was an exact match, and the chart opened read-only with its copy note.

**Known limits.** The copies are an approximation: the extra folded seat's card removal is ignored, and no six-handed source was used to check them.

## Interface and release checks

Use a dark felt table for play, a high-contrast chart grid with a persistent action legend, and plain-language review text beside the replay. Pair colors with labels or patterns. Keep facing action, position, effective depth, pot, and amount to call visible while deciding. Support keyboard actions and deliberate confirmation of entered bet sizes.

Table animations show deals, card flips, chip movement and payouts, and the dealer button moving between tournament hands. The shared speed setting defaults to Fast and includes Off. Verified in desktop Chrome with custom and random play, a seven-player hyper tournament, ICM practice, chart drills, and saved replays with split and unresolved pots.

Cards now deal one at a time. Live play shows the action in order, with a pause after each opponent action before the next. Chrome verified four individually paced folds in a cash hand, instant updates in Off mode, a new hyper hand, and resuming at the saved tournament decision after reload.

Before relying on the tracker for ongoing use, verify local backup/export and restore of hands, settings, chart revisions, and attempts. Walk through a cash hand, a partial hyper hand, a mixed-frequency drill, and a simulated full hand in the desktop browser. Confirm that reopening the app preserves each result.

**Release check ✅ (verified 2026-12-03).** The in-app browser ran the walkthrough on a copy of the working data file (2,074 hands, 32 tournaments, 904 chart revisions):

- **Cash hand.** Logged SB A♠ Q♦: folds to the SB, a 3 BB raise and a BB fold, with a marked decision point. It saved complete at +1 BB.
- **Partial hyper hand.** Started a 7-player Hyper with no late registration. After a call, the hand stopped at the hero's flop decision; reloading resumed there with 10 recorded actions.
- **Mixed-frequency drill.** Calling with AQs as BB vs BTN open (rev 2: call 50%, 3-bet to 11 BB 50%) was graded "Supported (mixed strategy)".
- **Simulated full hand.** Played BB against Rookies through the river and won 6.2 BB with two pair. It saved as a complete practice hand with its decision review.
- **Settings.** Saved a 20-buy-in bankroll target. The bankroll counted the new event as a second active entry.

`npm run backup` ran while the server was running, and the snapshot matched the live file row for row. The target was then changed to 30. The restore followed the README steps: stop the server, move the file and its WAL/SHM aside, copy the backup in, and restart.

The restored app showed both new hands at the top of the library and replayed them to their last steps. The drill row and the 20-buy-in target were restored, and all 904 chart revisions were present. The paused hyper event reopened at the same flop decision and played on to a three-of-a-kind win, keeping 17,500 chips in play. After another reload, its saved replay stepped from that decision to the showdown.
