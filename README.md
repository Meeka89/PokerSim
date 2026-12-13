# Poker Practice

A local No-Limit Hold'em practice trainer for one player on one PC. See [roadmap.md](roadmap.md) for goals and milestone status.

## Requirements

- Node.js 24 or newer. The server uses Node's built-in `node:sqlite` and runs TypeScript directly, so there are no native add-ons to compile.

## Launch

First time only:

```powershell
npm install
```

Start the app:

```powershell
npm start
```

Or double-click `start.cmd`. Then open <http://localhost:5317> in a desktop browser. This also works over remote desktop, because the server runs on the PC.

`npm start` builds the client and starts the server. After the first build, `npm run serve` starts the server without rebuilding. Stop it with Ctrl+C.

For development, `npm run dev` runs the server with auto-restart plus the Vite dev server at <http://localhost:5318>.

The server listens on 127.0.0.1 only. To use a different port, set `POKER_PORT`.

## Finding your way around

The header has three sections. **Play** holds the cash table, **Tournaments**, **ICM practice**, and **Results**. **Study** holds **Charts**, **Drills**, and **Trends**. **Records** holds the **Hands** library, **Observed play**, **Opponents**, and **Presets**. The open section's pages show as tabs under the header. The **Hands** library filters by logged, practice, and tournament hands and shows 50 at a time. Open a hand by its name; its replay has **Copy hand**. **Trends** opens the first flagged spot and lists the decisions behind each gap; the matching decisions, the per-hand table, and the list of all compared spots are folded. **Observed play** keeps stack depth and date filters under **Stack depth and dates**.

## Where data lives

Logged hands and one-off practice hands are recorded in hundredths of a big blind. Tournament event hands keep whole chips and the blind level for each hand. Hands, tournaments, presets, reference charts, opponent profiles, and drill history are in one SQLite file:

```
data/pokerpractice.sqlite
```

Set `POKER_DATA_FILE` to keep the file somewhere else. Every save adds a row to the hand's or chart's revision history. Deleting an editable hand or chart only hides it, so its revisions stay in the file. Schema changes run as numbered migrations on startup. The same backup covers tournament runs, completed replays, and the simulated bankroll settings added in schema 17.

## Table animations

Use **Animation speed** above the table to adjust the deal, card flips, chip movement, and dealer button. Cards arrive one at a time, and live play shows each opponent action in order before your turn. It defaults to **Fast**. Choose **Slow** to follow each action, **Turbo** for shorter pauses, or **Off** to jump straight to the current decision. The browser remembers your speed across play, replays, and drills.

## Tournament practice and bankroll

Open **Play → Tournaments** to start or resume an event. Set **Players at the start** from 2 to 1,000 and one **Starting stack** for everyone. Every hand you play also deals one hand at each other table, so a 1,000-player field takes about half a second per hand. Choose a **Structure** preset to set the starting stack and level length on a shared blind ladder that starts at 50/100 with a big-blind ante:

| Structure | Starting stack | Depth at 50/100 | Hands per level |
|---|---|---|---|
| Deepstack | 20,000 | 200 BB | 15 |
| Regular | 10,000 | 100 BB | 10 |
| Turbo | 5,000 | 50 BB | 6 |
| Hyper | 2,500 | 25 BB | 3 |

You can still edit the stack, the blind schedule, the buy-in, and the opponents after choosing a preset. The last level continues until the event ends.

**Mix for the buy-in** draws each opponent from shares that depend on the buy-in, and the setup form shows them. Recreational players, mostly passive rookies plus a few maniacs, fill most seats at the smallest buy-ins. Regulars grow on a log scale with the stakes. The shares are estimates. Reviews describe low-stakes online fields, such as CoinPoker's, as mostly recreational, so these are set a little tougher than that:

| Buy-in | Rookies | Maniacs | Unknowns | Regulars |
|---|---|---|---|---|
| $1 | 40% | 8% | 32% | 20% |
| $2 | 37% | 7% | 33% | 23% |
| $10 | 31% | 6% | 33% | 30% |
| $100 | 22% | 4% | 34% | 40% |
| $1,000 | 13% | 2% | 30% | 55% |
| $10,000 or more | 4% | 1% | 25% | 70% |

Late entrants are drawn from the same shares. Events saved before this option keep their even draw of regulars, unknowns and rookies.

Fields of more than seven players start at several seven-seat tables, and so does any event with late registration, since late entries can grow the field. One hand plays at each other table when your hand settles, using the same blind level. The leaderboard shows each active player's table, seat, and stack. When a table breaks, its players draw new seats. Between rounds, the player due the big blind next at a fuller table moves to the first available seat in big-blind order at a shorter table, skipping the small blind. A bustout can leave the small blind or button vacant. The move notice shows your new seat and tells you if you post the big blind that hand. Reloading keeps the same seat, stack, and decision. Expand **Moves before hand** in the tournament history to see each seat change.

With **Allow late registration**, the opening field registers before the first hand. Choose **Register before the first hand** to join it, or **Watch first and register late** to simulate rounds and decide when to enter. You pay the buy-in once when you register. Set the **Fewest late entries** and **Most late entries** (up to 500), the fee included in each buy-in, and a cutoff before the final blind level. The number of late opponents is drawn from that range when the event starts and stays hidden until they arrive, so each event fills differently. Late entrants get the full starting stack and can take their seats at a hand boundary. If a new seat is between the button and small blind, the player waits one deal. [Poker TDA seating rules](https://www.pokertda.com/view-poker-tda-rules/)

The prize pool grows by the buy-in less the fee for every entry. As in real multi-table events, the number of paid places follows the field: 15% of the entries, rounded up, so late entries add paid places as well as prize money. Single tables pay like sit-and-gos: winner takes all up to five entries, two places for 6–8, and at least three from 9. Shares fall steeply at the top and flatten toward the minimum cash, with each place's share proportional to 1 / (place + 0.5). Twenty entries pay three places at about 49/30/21%, 21 entries pay four, and 70 entries pay eleven with about 27% to first and about two buy-ins for the minimum cash. The setup form previews the payouts for the opening field and for the fewest and most late entries. The entry count, places paid, pool, and payouts lock at the end of the selected level. If you bust before the cutoff, simulate the remaining registration rounds to confirm your place and prize. Reloading keeps the same registration progress. Turn off late registration for a fixed field, which pays the same standard structure for its size. Players eliminated at different tables in the same round tie and split their prizes.

After you are eliminated, or if you missed registration, **Play out the rest of the field** finishes the event without you. The other tables keep playing seeded rounds with rising blinds, through any remaining late registration, until one player holds every chip. Every place and prize is then settled and saved. This works for single-table events and for events saved before the button existed. If an event has too few blind levels to finish within 5,000 rounds, it stops with a message and nothing is saved.

The tournaments page opens with a one-line bankroll summary. Set an **Opening bankroll** and an optional **Target buy-ins** under **Bankroll details and settings**. The available simulated balance subtracts the buy-ins for saved events and adds prizes as those events finish. Finished-event ROI divides finished-event profit by those events' buy-ins. The selected buy-in shows how many entries the available balance covers.

**Play → Tournament stats** graphs your tournaments by **Day**, **Week** or **Month**, for all buy-ins or one. **Return on investment** shows each period's ROI on the events that finished in it, and the running ROI. **Buy-ins and prizes** shows what you paid and won per period. **Preflop accuracy** is the share of your chart-graded preflop decisions the chart supports, either side of a mix included. **Postflop accuracy** covers calls and folds where calling would close the action heads-up: a call agrees when the recorded estimate says calling is worth at least folding, using payout EV when the review has it and chip EV otherwise. Few decisions qualify, so each point shows its sample. **Placement** shows how much of the field you finished ahead of (1st is 100%, last is 0%, ties take the middle of their places) and your cash rate. Hover or tab to a period for its numbers; **By day/week/month** and **Events** list them as tables.

The **New tournament** form shows the structure, field size, buy-in, and opponents, with a one-line summary of the seating, late registration, and payouts. The name, starting stack, late registration, payout preview, and blind schedule sit under **Customize**. Unfinished events are listed under **In progress**; **Past tournaments** shows the latest eight, with **Show all** for the rest.

Tick **Random stacks** before **Start tournament** to deal unequal stacks from the total starting chip pool and picks an opening button. It uses the selected field size, blind schedule, payouts, and opponent setting. With **Mix for the buy-in**, opponent types are dealt for the event. Saved random tournaments resume with the same stacks, cards, and progress.

With three to five players, cash and tournament hands can use the six-max preflop charts for the seats nearest the button. The first player to act is BTN three-handed, CO four-handed, and HJ five-handed in a standard deal. The review names the six-max reference when it uses one. When the button or small blind seat is empty, the other players keep the full table's position names, so the charts for that table size apply: a dead button at six players uses the 7-max CO chart for the cutoff. The review says what the empty seat changes, since the charts assume both blinds and the button are filled.

Your decision and the tournament state are saved after each action. **Deal next hand** carries forward the exact chip stacks, removes busted players, and moves to the next level when due. Single-table events use a moving button at multiway tables. The big blind advances when play becomes heads-up. Simultaneous eliminations at one table are ranked by the stacks at the start of the hand. Equal ranks split the affected prizes, with any extra cent assigned in seat order. [Poker TDA heads-up rule](https://www.pokertda.com/view-poker-tda-rules/)

A status line above the table shows the level and blinds, the next increase, players left, the average stack, your seat, and late registration. **Event details** holds the chips in play, the smallest stack, table and entry counts, and the payouts. The chip leaderboard and the list of tournament hands are collapsed while you play; the leaderboard's heading shows your rank. These update after each settled hand. The event ends when you bust or win. In **Tournament review**, **Biggest losses by chips** lists losing hands in order and links each one to its replay. The list shows the loss in chips and BB at that hand’s level. The review also links to chart departures and postflop calls with negative modeled chip EV. **Copy winning hands** and **Copy losing hands** copy the selected completed hand histories with their recorded reviews for pasting into ChatGPT.

Open **MTT registration preview** from **Tournaments** to step through regular registration and late entries. Set the field counts, buy-in, fee, and final late-registration level. Each entry adds the buy-in less the fee to the prize pool. At the end of the final late level, entries close and the pool locks. Reloading the preview in the same tab keeps the current phase and remaining arrivals.

## Final-table ICM practice

During tournament play, supported heads-up all-in decisions show chip EV in BB and ICM payout EV in dollars in the decision review. This applies when the call closes the betting in a single pot, payouts are locked, and nine or fewer players remain. The estimate uses the opponent model and the field stacks at that decision. The review is saved with the replay and included in the copied hand history.

Open **Play → ICM practice** with seven players remaining. Use **Decision spot** to face a button shove in the big blind or to shove or fold from the small blind after everyone folds. **Your decision** comes first. Edit the stacks, blinds, ante, cards, and opponent range under **Spot setup**, and the prizes under **Payouts**. In the small-blind spot, the review shows how often the big blind folds and how each response contributes to the value of shoving.

The review compares chip EV in BB and expected prize money in dollars. **Winner takes all** keeps the same prize pool and puts it all in first place. Enter a zero prize for any unpaid place. The most recent 50 decisions can be reopened with the original spot, assumptions, and review.

Choose **New spot** to deal seven new stacks and a hand from a pool of pairs, aces, and selected high-card hands and suited connectors. The current payouts, blinds, ante, and opponent range carry over. Random small-blind shove spots give the active players 5–15 BB after antes.

The hand engine calculates the stacks after each outcome, including the split on a tie. The big blind's call frequency is computed from all unblocked two-card combinations and their entered weights. Showdown odds use 200,000 reproducible simulated deals when a showdown is possible. Payout equity uses the [Independent Chip Model](https://swlb1.aeaweb.org/conference/2010/retrieve.php?pdfid=36#page=29).

## Simulated opponents

Regular, Unknown, Rookie, and Maniac use editable tendencies. The maniac is a loose-aggressive recreational player: it opens 40–70% of hands by position, 3-bets wide, stacks off light, and keeps betting without a hand. In spots without a matching preflop chart, the current profiles account for the price of an open or reraise and the situation in the blinds. Postflop they adjust to the price of a call, board texture, position, and how many players are still in the pot. For context, see [large preflop raises](https://blog.gtowizard.com/how-to-respond-to-large-preflop-raises-in-poker/) and [multiway continuation bets](https://blog.gtowizard.com/playing-in-position-against-two-callers/).

Each profile sets how often it follows a matching study chart before the flop. Regulars follow the charts every time, unknowns half the time, and rookies and maniacs never. Rookies limp, call raises wider and fold less often. Maniacs raise and re-raise far too often. Across 12 seeded $2 events, opponents at the hero's table played about 22% of hands as regulars, 26% as unknowns, 38% as rookies (10% limped) and 49% as maniacs (35% raised). Study charts cover heads-up play and tournament tables of up to seven players. Elsewhere, every type uses its own ranges.

Schema 19 adds these shares as a new revision of each existing profile, and schema 20 adds the maniac. Earlier revisions, including those pinned by in-progress tournaments and recorded practice, keep following the charts every time.

Schema 18 adds the contextual rules as a new revision of existing profiles and keeps their edited percentages. Recorded reviews and in-progress tournaments can still load the original profile revision.

Schema 25 adds opponent policy 3 the same way. It calls a covering shove based on the chips it can actually contest, never folds a guaranteed split on the river, mixes several overlapping bet sizes for every hand strength, and shoves 10 BB or less in tournaments. In tournaments it also tightens calls against a covering stack under payout pressure, and each player gets lasting traits (looser or tighter, more or less aggressive, stickier). The payout pressure is a heuristic based on the remaining prizes, not an ICM calculation. Tournaments started before the upgrade keep the revisions they pinned.

## Decision review by street

Step through a saved hand to see each hero decision. A raise past the effective stack counts as the chart's all-in only when no one left can call more: shoving 15 BB when everyone left has 10 BB is the same play as the chart's 10 BB shove. A 100 BB shove over a 10 BB open with deep blinds behind is left ungraded, and the review explains why. Facing a shove that covers you, the chart for the effective-stack shove applies. When corrected rules grade a saved decision differently, the replay shows a labeled recalculation under the saved grade, and totals keep the saved grade. Preflop percentages come from an applicable chart, with its revision, supported actions and size mix. Uncovered spots show why the chart could not match. Tournament charts use chip EV. For an older hand without an applicable saved reference, the replay labels a matching reference from the current library.

Postflop review shows the made hand, board texture, position, pot, stack-to-pot ratio, and the price of a call. For a heads-up call that closes betting into a single pot, available saved opponent assumptions let the app weight the possible holdings by earlier actions and enumerate the remaining boards. The resulting equity and call EV are conditional estimates in chips before rake. Exact strategy frequencies also depend on the ranges, betting tree and equity objective used for a solution. [GTO Wizard custom solutions](https://help.gtowizard.com/how-to-build-custom-solutions/)

## Reviewing your real hands

Each logged hand records **Why logged** in the hand editor. **Picked for review** is the default, and every hand logged before the choice existed counts as picked. Picked hands are usually losses you chose to study, so a sample of them overstates mistakes. Trends list their decisions one by one under **Hands picked for review**, and never flag a leak from them. Observed play shows them as a separate sample. Choose **Part of a full session** for hands from a session you logged completely, wins and folds included. Those count in the session cash and tournament trends.

The hand library filters by source (logged, practice, simulated tournaments) and game separately, so **Logged** + **Tournament** + **Losses only** lists the tournament losses you logged. A hand with a marked decision opens at that decision. The first time a logged hand opens there, the rest of the hand, its result and its review stay hidden until you choose again. Your new choice is saved and graded next to the recorded action, with the same references and only what you knew at that point. **Choose again with the rest hidden** repeats this at any hero decision, in any hand. Second tries are kept with the hand revision they were made on, and the replay lists them.

At the end of a replay, **Decision and result** separates each graded decision from how the hand went. A call or chart action the evidence supports reads as a supported decision with a losing result, not as a mistake. A departure that won still reads as a departure. Decisions no chart or call estimate covers say so.

A heads-up call that closes the betting in a logged hand is modeled with the opponent type you set on that seat, using the current revision of that type. A real player chose those bet sizes, so only the action types narrow the range. Change the seat's type to see whether the verdict holds.

**Practice from here** draws new opponent cards from each opponent's range by default, narrowed by every recorded action type, so you don't replay against cards you already know. **Keep the cards they showed** keeps recorded opponent cards. The practice hand records which you used.

## Study charts

Open **Charts** and pick **Game**, **Players** and **Stack** under **Coverage** to browse six-max 100 BB cash or 5, 10, 15, 20, and 25 BB tournament charts. The 5 BB first-in charts use shove or fold. At 10 and 15 BB, the charts cover openings, responses to small raises and open shoves, and calls against reshoves. At 20 BB, they also cover standard 3-bets and 4-bet shoves. Cash ranges assume meaningful postflop rake and no flop, no drop. Tournament ranges use equal starting stacks, chip EV, a 0.5 BB small blind, and a 1 BB big-blind ante. Depth is measured before posting the ante. The lookup and decision review use the closest compatible chart by stack depth. For a spot with 10, 15 and 25 BB charts, 11.5 BB uses the 10 BB chart, 13.5 BB uses 15 BB, and 24 BB uses 25 BB. The actual stacks set betting and call amounts. The charts include simplified frequencies and link to the study sources.

Switch charts from an open chart without going back: change **Hero position**, **Situation** (first in, facing an open, a 3-bet, a limp, limpers, a raise over limpers, an open and callers, or an open and a 3-bet), the **Opener**, **3-bettor** or **Limper** on single-raiser lines, **Limpers** or **Callers** (1 or 2+), **Raise faced** (a raise or an all-in, where both are charted), or the table: **Game**, **Players** and **Stack**. The stack list shows only the depths charted for that game and table size, and a seat that doesn't exist at the new table size moves to the seat the same distance from the big blind. Each list shows only what the other choices cover, and every change opens the closest chart that keeps the rest of the selection. **Sizes** appears when the spot has charts for more than one raise size. **Back to charts** restores the coverage selection and spot lookup in the current browser tab, including after a reload.

Select **Tournament 7-max** in **Coverage** for the 5, 10, 15, 20 and 25 BB sets. LJ is second to act. All 21 opener–defender pairings cover small opens, direct shoves and 3-bet shoves. The 20 and 25 BB sets add small 3-bet responses. The 10–25 BB sets also include BB checks and raises versus an SB limp and the SB response to those raises. These equal-stack chip EV study approximations use a 0.5 BB small blind and 1 BB big-blind ante. [Seven-handed opening study](https://tracker.exploit-it.com/en/strategy/7-max/20-bb/utg-open) · [PokerCoaching push/fold](https://pokercoaching.com/push-fold-charts/) · [GTO Wizard blind-versus-blind](https://blog.gtowizard.com/playing-limped-pots-as-the-bb-in-mtts/)

The **50 and 100 BB** groups add 50 charts each. Both have all six first-in spots, all 21 opener–defender pairings through the opener’s response to a 3-bet, and two blind-versus-blind limp charts. The button opens to 2.3 BB at 50 BB and 2.5 BB at 100 BB. The SB mixes limps and a 3.5 BB open. The app uses one modeled 3-bet and 4-bet size per pairing. The deep mixed ranges are study approximations calibrated to published chip EV benchmarks. [50 BB seven-handed study](https://tracker.exploit-it.com/en/strategy/7-max/50-bb/btn-open) · [100 BB seven-handed study](https://tracker.exploit-it.com/en/strategy/7-max/100-bb/btn-open) · [PokerData big-blind-ante comparison](https://pokerdata.io/answers/mtt-opening-ranges-by-stack-depth)

The **35 BB** group has the same first-in, open defense, 3-bet and limp coverage, plus six calls-versus-shove charts. The button opens to 2.1 BB. The BB can call, 3-bet to 8.25 BB, or shove to 34 BB after posting the ante. The frequencies approximate 35 BB using the published 30 and 40 BB seven-handed ranges. [30 BB benchmark](https://tracker.exploit-it.com/en/strategy/7-max/30-bb/bb-vs-btn-open) · [40 BB benchmark](https://tracker.exploit-it.com/en/strategy/7-max/40-bb/bb-vs-btn-open)

**Tournament 6-max** has the same first-in, open defense and 3-bet lines at **35, 50 and 100 BB**: 111 charts copied from the seven-handed groups. A six-handed table is the seven-handed table without its first seat, so each seat uses the 7-max chart for the seat with the same players still to act. 6-max UTG plays the 7-max LJ ranges, HJ through BB keep their own, and nothing copies 7-max UTG. The copies ignore the card removal of the extra folded seat, and each chart's note says it is a copy. Schema 27 adds them and skips any spot that already holds one of your charts.

**Limped and multiway pots** have their own charts: facing limpers, a raise over limpers, an open with callers, and an open and a 3-bet before you act. One chart per seat covers any opponent positions, at 1 or 2+ limpers or callers. Tournament sets cover 6- and 7-handed tables at every charted stack (5, 10, 15, 20, 25, 35, 50, 60 and 100 BB), and six-max cash covers 100 BB. Stacks up to 35 BB also chart facing an all-in raise; at 5 BB, lines with no raise short of all-in have only the all-in version. Raise sizes match from 0.6 to 1.75 times the chart size, so a 3 or 5 BB raise over a limper uses the 3.5 BB chart. Each coverage group lists these by seat under **Limped and multiway pots**, and an open chart's **Situation** switches between them directly. They are study approximations: the positions of the limpers and raiser still matter.

When an all-in call closes action against a modeled shove, the call chart compares the price with showdown equity, counting ties and excluding incompatible hole-card combos. The calculation uses the posted blinds and ante and leaves folded cards unknown. Regenerate those 7-max calls with `node scripts/generate-seven-max-tournament-calls.ts path/to/preflop-equity.json`. Add `--35bb` for the 35 BB group. Preflop equity, preflop-equity.json by George Li, georgelipoker.com, downloaded November 29, 2026. [Equity data](https://georgelipoker.com/data) · [CC BY 4.0 license](https://creativecommons.org/licenses/by/4.0/)

Select a **2-max** coverage group for heads-up charts. At 100 BB cash, the button uses raise or fold, the BB can defend against 2.5 BB, and the button has a response to a 10 BB 3-bet. These mixed ranges are low-stakes study estimates for the app's 0.4 BB small blind and no ante. The source cash solves use their own rake assumptions. [RangeConverter](https://rangeconverter.com/downloads/Heads-Up-100bb-Pokerstars-Poker-Charts-No-Limit-Texas-Holdem-Cash) · [SolvePoker](https://solvepoker.app/nlhe-preflop-charts)

At 5–10 BB tournament, each whole-BB depth has a BTN/SB shove chart and a BB call chart. These charts solve a two-player chip EV game restricted to shove/fold against call/fold. The solve weights each matchup by the number of disjoint card combinations and includes half the tie probability in showdown equity. At equal gross stack depth `S`, each player can put `S − 1` BB of live chips into the pot and the BB adds 1 BB dead ante. The frequencies are rounded to whole percentages. The equity inputs come from George Li, georgelipoker.com, under CC BY 4.0. [Equity data](https://georgelipoker.com/data) · [License](https://creativecommons.org/licenses/by/4.0/) · [HoldemResources push/fold scope](https://www.holdemresources.net/hune)

At 15, 20, and 25 BB tournament, the button mixes folds, limps, 2 BB opens, and shoves. The BB can check or raise against limps, defend against min-raises, and call or fold against shoves. The button gets a chart for each covered isolation raise and 3-bet size. The small raises are 3, 3.5, and 4 BB over a limp and 5, 5.5, and 6 BB over a min-raise. These are simplified chip EV study ranges adapted from heads-up solves with different antes. The all-in call charts compare blocker-weighted equity against the library's specific shove ranges and use the app's 1 BB big-blind ante for pot odds. [GTO Wizard isolation study](https://blog.gtowizard.com/isolating_limpers_in_short_stack_hu/) · [PokerData tree and ante](https://pokerdata.io/ranges/heads-up-push-fold-ranges) · [George Li equity data](https://georgelipoker.com/data)

To regenerate those all-in calls after editing the source ranges, download [George Li's preflop equity JSON](https://georgelipoker.com/data/preflop-equity.json) and run `node scripts/generate-heads-up-tournament-calls.ts path/to/preflop-equity.json`.

**Play → Custom table** lets you choose a covered depth for heads-up, 6-max, or 7-max tournament play. **Use preflop charts** is on by default and also applies to matching two-player random deals. The opponent samples the chart with the hand seed and uses its selected profile for other depths, unmatched lines, and postflop. Saved replays identify the chart revision at the action where it was used.

Saved charts open read-only. Choose **Edit chart** to paint or change one. Simulated opponents that follow the study charts use the current revision in new hands, and saved hands and events keep the revision they used. The lookup labels each match as **Exact**, **Close** or a **Large approximation**: more than 2 BB and more than 20% away from your stack depth. It shows your depth, the chart's depth, the raise faced and the ante together.

Open **Study → Flashcards**, or **Study as flashcards** from a chart or a lookup, to study one chart a hand at a time. Press Space to reveal the chart's mix and grid, and use the arrow keys to move between cards. Decks cover all 169 hands, only hands the chart ever plays, or only mixed hands. Pin a chart to keep it in the flashcards list. Flashcards are read-only and save nothing except pins and the last spot studied. Schema 26 adds the second tries and the pins.

Open **Charts → Postflop charts** for board-specific examples of continuation betting, blind defense, multiway play, turn barrels and probes, and river value bets, bluffs and calls. These tables are study references. Practice feedback grades with the existing chart or opponent model it cites.

## Practice results

Open **Play → Results**. Separate fresh deals from targeted practice and filter cash or tournaments. The graph accumulates net big blinds over completed hands with a known result, in deal order. Select a graph point to open its replay. The hand slider also lets you inspect points and open a replay with the keyboard.

Use **Practice sample** to compare random and custom deals separately. The graph shows how often you sat in a blind and how much you posted. **Actual net** includes those costs. **After forced posts** starts each hand from your stack after posting blinds and antes, and uses that same starting point for both lines.

The optional all-in-adjusted chip EV line enumerates the remaining boards for heads-up all-ins that close before the river. It uses the two hole-card pairs and the board at betting closure, counts ties, and accounts for returned chips. Other hands contribute their actual result to both lines. Targeted results cover the whole practice hand, including the actions before you took control.

## Backup

```powershell
npm run backup
```

This writes a consistent snapshot to `backups/pokerpractice-<timestamp>.sqlite` using SQLite's `VACUUM INTO`. It is safe while the app is running. To write somewhere else, such as a USB drive or cloud folder:

```powershell
npm run backup -- D:\PokerBackups\poker.sqlite
```

Make a backup before upgrading the app.

## Restore

1. Stop the server (Ctrl+C).
2. Move the current `data\pokerpractice.sqlite` aside. If `pokerpractice.sqlite-wal` and `pokerpractice.sqlite-shm` exist, move them aside too.
3. Copy the backup file to `data\pokerpractice.sqlite`.
4. Start the app again.

## Tests

```powershell
npm test
```

```powershell
npm run typecheck
```

The suite includes betting-rule regressions, API round trips, and restoring a live SQLite backup with its hand revisions and presets. Tests use temporary databases. Run `npm run build` to verify the production client bundle.

## Layout

- `src/engine/`: the single rules engine (turn order, legal actions, streets, pots, side pots, stacks) and exact money parsing. It is shared by the client and server.
- `server/`: the SQLite store, migrations, JSON API, and backup script.
- `src/client/`: the React UI (hand library, guided hand entry, replay, chart library and editor, observed play, drills, simulated play, and opponent types).
- `src/engine/evaluator.ts`, `showdown.ts`: hand evaluation and pot awards (side pots, split pots, net results).
- `src/engine/trends.ts`: preflop leak trends (action rates against the charts for the hands held, with the flagging thresholds).
- `src/engine/strength.ts`, `preflopOrder.ts`, `opponents.ts`, `sim.ts`: the preflop ranking and postflop strength levels, the regular/unknown/rookie opponent types and their decision interface, and the seeded simulator for fresh deals, chart spots, and practice copies of logged decisions.
- `src/engine/range.ts`, `charts.ts`, `starterCharts.ts`, `decisions.ts`, `drill.ts`: hand classes and range notation, chart keys and grading, the starter ranges, classifying logged preflop decisions, and building drill spots.
