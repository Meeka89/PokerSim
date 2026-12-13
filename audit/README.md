# Poker Practice audit · December 12, 2026

Reviewed the working tree on `effective-stack-shoves` at `4bf9ac5`, including the existing uncommitted edits. Scope centers on tournament play, chart study, and logging real hands for review. The examples below use a fresh chart library and default bot revisions. No production records were read or modified.

**Fix the feedback before tuning the field.** Two reproducible errors can reward a costly decision. The third priority is protecting the accuracy of manually entered hands. Preserve original reviews and chart revisions during repairs. Label any recalculated review separately and keep it out of historical accuracy totals unless the player chooses to compare versions.

## High priority

### 1. Bet size can reverse a river call verdict

[Review weights](../src/engine/postflopReview.ts#L64) match only the action type. The [bot policy](../src/engine/opponents.ts#L305) picks different river sizes for different hand strengths. A review counts holdings that would never have made the observed bet. This affects simulated hands with saved model assumptions and can flow into chip EV, payout EV and accuracy.

Reproduction with seven 100 BB stacks, 0.5/1 blinds and a 1 BB big-blind ante. The Regular on the button opens to 2.5 BB, the small blind folds and the big blind calls with A♦5♦. Both check the A♠9♣6♦ flop and 4♠ turn. The big blind checks the 2♥ river. The pot is 6.5 BB.

| Button bets | App equity | App call EV | Possible betting combos | Equity given size | Call EV given size |
|---|---:|---:|---:|---:|---:|
| 2.1 BB | 77.8% | +6.23 BB | 250 | 92.1% | +7.75 BB |
| 3.9 BB | 77.8% | +7.23 BB | 311 | 83.9% | +8.09 BB |
| 5.3 BB | 77.8% | +8.01 BB | 53 | 0% | −5.30 BB |

The independent calculation enumerates every unblocked pair, weights the button's chart open and both checks, then groups river bets by their actual legal size. Call EV is chip EV versus folding before rake. These numbers describe this specific bot. They say nothing about which hands a human would bet for 5.3 BB.

**Fix and verify.** Compare the observed action and final chip amount after rounding, capping and all-in adjustments. Sum the probabilities of all choices producing that same action. If the saved model cannot explain it, show an unavailable estimate. Test all three rows, a capped bet where several sizes collapse into one, and changing the hidden cards without changing the review. Then give the bot overlapping size distributions to remove the obvious strength tell.

### 2. Effective stacks are inconsistent across raising, calling and chart lookup

- **Oversized raises get credit with deep callers behind.** In Chrome, log seven players with 100 BB except the cutoff at 10 BB. Fold to the cutoff, open to 2 BB and shove 100 BB on the button with 5♦5♠. Save and replay. The app says “Supported (100%)” using a 10 BB shove chart. The small blind can still call 99.5 BB. [Spot depth](../src/engine/decisions.ts#L97) considers the opener alone, then [raise matching](../src/engine/charts.ts#L320) credits any larger amount. This establishes a grading error, not the optimal play with fives.
- **Facing a covering shove can drop the chart and distort bot calls.** Give the big blind 10 BB including its ante. Fold to the button, shove and fold the small blind. A 10 BB shove matches a chart, but 15 BB and 200 BB shoves lose coverage. The BB owes 8 BB in all three. With KK the default Regular's fallback calls 15 and folds 200. [Shove matching](../src/engine/charts.ts#L407) requires equality. The [fallback](../src/engine/opponents.ts#L241) penalizes the full amount, even chips that must come back. The [lookup form](../src/client/ChartsPage.tsx#L83) also missed a 15 BB shove at 10 BB effective in a BTN versus CO lookup.

**Fix and verify.** Use a shared calculation for live commitments after antes, each opponent's maximum contribution and the amount hero can contest. Only count excess as equivalent when no live player can call it. If stacks behind are unknown, or the chart cannot represent the exposure, explain the limitation and leave the action ungraded. Separate the amount an opponent can call from what an overshove may signal about their range. Test both cases above, a genuinely capped shove, a short BB and a side pot. Apply the same rule to chart study, bots, reviews and regrading.

### 3. A rejected stack can still be saved as the old value

In Chrome, start a tournament hand, enter a label, type 17.125 into Seat 1's 25 BB stack and leave the field. The app shows the precision error but allows Save hand. Reloading shows 25 BB. [AmountInput](../src/client/HandEditor.tsx#L22) keeps an invalid draft locally while [save](../src/client/HandEditor.tsx#L659) submits the last valid record. Custom buy-ins use a similar local draft.

**Fix and verify.** Track pending and invalid inputs in the editor, protect them on navigation, and block hand or preset saves until the user corrects or explicitly discards them. Focus the first invalid field. Keep intentional partial hands and unknown stacks available. Test saving directly from the field, then reload a corrected 17.12 BB hand.

## Other confirmed problems

| Priority | Observation | Recommended change |
|---|---|---|
| High for micro stakes | The [default fee](../src/client/TournamentPage.tsx#L43) stays at $0.20 when the buy-in changes. A $0.20 event started in Chrome with a $0 pool and zero paid places. Turning off late registration removes the fee entirely. | Show fee and net contribution next to buy-in, independent of late entry. Reject a zero net contribution for ordinary paid events in both [validation](../src/engine/tournament.ts#L256) and the UI. Support guaranteed or externally funded pools separately. |
| Medium | After one $2 entry and watching another $2 event, Chrome showed $4 of buy-ins. A missed registration also counted in the engine. [Stats](../src/engine/tournamentStats.ts#L85) include all events, [bankroll](../src/engine/tournamentBankroll.ts#L22) skips waiting and missed. | Share an entered-event predicate. Finished-only ROI was unaffected in this example. Record finish times too. [Date grouping](../src/engine/tournamentStats.ts#L146) currently puts prizes in the start period even though the UI says finish period. |
| Medium | On the evening of Dec 12 in Chicago a new hand defaulted to Dec 13. [Hand creation](../src/engine/hand.ts#L52) slices a UTC timestamp. | Initialize the played date from the local calendar. Retain UTC for creation timestamps and leave historic user dates intact. |
| Medium | With 2♣3♣ on A♠K♠Q♠J♠T♠ facing a pot-size river bet heads-up, the Regular folds 94.83% according to the profile. The board guarantees a split. [Strength](../src/engine/strength.ts#L54) can rate a board-only hand weak. | Detect unbeatable boards and guaranteed shares before applying profile tendencies. Test royal flushes, locked quads with ace kicker and four-flush boards where a better hand is possible. |
| Low | Regular, Turbo and Deepstack are all stored as [other](../src/client/TournamentPage.tsx#L213), despite the hand editor supporting distinct formats. | Save the selected structure separately from custom settings. Preserve unknown historic formats. |

## How the simulated field changes with price

Run `node audit/tournament-checks.mjs` for the two grading probes. Add `--sample` to repeat the field comparison. Node 24+ and the installed project dependencies are sufficient.

| Buy-in | Opponent hands with a decision | Voluntarily put chips in | Raised preflop | Limped | First decision used chart |
|---|---:|---:|---:|---:|---:|
| $1 | 3,372 | 32.18% | 18.06% | 5.69% | 36.60% |
| $2 | 3,368 | 31.53% | 17.79% | 5.26% | 39.07% |
| $3 | 3,352 | 31.12% | 17.45% | 5.43% | 40.33% |
| $10 | 3,332 | 30.19% | 17.62% | 4.71% | 47.60% |
| $11 | 3,332 | 30.19% | 17.62% | 4.71% | 47.60% |
| $55 | 3,355 | 28.91% | 17.59% | 4.38% | 55.74% |
| $100 | 3,350 | 28.18% | 17.10% | 4.27% | 61.94% |

Each buy-in uses seeds 1–16 and the first 40 hands of each event. Regular structure, 21 starters, 100 BB, 5–15 late arrivals over four levels, default mixed opponents. Hero always checks or folds to isolate the bot comparison. Each opponent at hero's table who acted preflop counts once per hand. Limp includes completing before any raise. This excludes walks, background tables, most short-stack play and final tables. Samples share seeds and opponents. Small differences are descriptive only.

The [buy-in model](../src/engine/tournament.ts#L101) changes the chance of drawing four profiles. The [decision view](../src/engine/sim.ts#L75) has no buy-in, payout ladder, bubble distance or field stack distribution. The same Regular in the same local situation has the same strategy at $1 and $100. Increasing the buy-in mostly increased reliance on the study library in this sample. Editing that library can also change future opponents.

## CoinPoker priorities

1. **Model named event structures.** CoinPoker describes Classic events with eight-minute levels and a 90-minute rebuy window in its [tournament guide](https://coinpoker.com/tournaments/). The [Daily Dollar](https://coinpoker.com/tournaments/daily-dollar/) is a useful $1 example with a $1,000 standard daily guarantee. The app uses ten hands per Regular level, four levels of late entry by default, no re-entry, and a [generic payout curve](../src/engine/tournamentRegistration.ts#L95). Keep accelerated practice and add a simulated clock that pauses between sessions. Save the lobby's actual seats, stack, blind ladder, fee, entry rules, guarantee and payout schedule with a source and date. Verify these per event before labeling a preset accurate.
2. **Reproduce final-table depth.** [CoinPoker's blind adjustment rule](https://coinpoker.com/help/blind-rollback/) applies at the final table with at least 100 entries when average depth is outside 40–100 BB. The [current ladder](../src/engine/tournament.ts#L320) only advances. Test 99 and 100 entries, both thresholds, and a 200,000 average stack with a 10,000 BB returning to 5,000. Persist the adjustment once. Allow separate table speeds outside hand-for-hand play. Currently every table plays one hand per round and [cross-table busts can tie](../src/engine/tournament.ts#L445) throughout the event.
3. **Teach bots tournament pressure.** Give each bot visible field context and a persistent mix of tendencies. Test a 12 BB middle stack facing the covering stack with a 2 BB stack elsewhere, once far from the money and once on the bubble. Keep chip EV and payout EV separate. The existing [ICM review](../src/engine/tournamentIcm.ts) covers a subset of decisions and does not drive bot behavior. Vary sizing by position, depth and board with overlap between value bets and bluffs. Preserve revisions for old events.
4. **Calibrate only from representative samples.** I found no reliable public CoinPoker tournament frequencies by buy-in, stage and depth. Use complete permitted session records, including folds and wins. Compare opens by position, limps, 3-bets per opportunity, big-blind defense, short-stack calls, bet sizes and bust rates by level. Pool sparse groups, report denominators and check a separate set of tournaments before changing defaults. Keep selected losing hands out of calibration.

## UI changes for this workflow

- **Tournaments.** Put Resume, repeat last setup, buy-in breakdown and next blind depth on the first screen. Offer a realistic mode that hides bot type, chart use and coaching until the hand settles. Keep full evidence available in review. Rank losses by BB as well as chips and show the decision separately from the result.
- **Chart flashcards.** Open in read-only study mode with pinned tournament spots and the last stack and positions. Hide the answer for one hand class, reveal the grid and exact mix with Space, then advance by arrow key. Put actual depth, reference depth, raise size and ante together. Flag large approximations. The [matcher](../src/engine/charts.ts#L380) has no distance limit. Require an explicit Edit action before painting or changing bot references.
- **Real losses.** The [Tournament filter](../src/client/Library.tsx#L12) selects simulated events. Split origin from game type so Logged + Tournament works. Add a “selected for review” tag, optional result and a decision-first replay with the runout hidden. Separate these examples from representative session trends. Offer practice with the recorded showdown cards or a newly sampled opponent range. [Practice copies](../src/engine/sim.ts#L418) currently keep all recorded hole cards.

## Verification limits

All 308 tests across 31 files passed, including mixed strategies, missing cards, adverse runouts, betting rules and persistence. TypeScript and the Vite production build passed. npm was unavailable in this shell, so I ran the three package scripts' installed binaries with Node 24.22.3. Chrome used isolated SQLite files for dirty-editor cancellation, saved replay after reload, chart lookup, tournament resume and next hand, fee handling and watch-only statistics. The comparisons use fresh defaults. No personal database, real player histories, live CoinPoker client or solver was used.
