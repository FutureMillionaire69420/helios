# Decu bot v3: changes

## A. Execution latency is measured stage by stage

- Every copy records these stages:
  - Decu's block and clock
  - when the bot saw it
  - decode, decision and build/sign
  - send (live)
  - landing, plus the block it landed in
- The websocket now passes the block number of Decu's trade.
- Paper records the simulated 1.0 s wait separately and estimates the landing block.
- Each trade alert has a `Latency:` line. The research panel and the `study` command show median and p95.
- `node bench.mjs` benchmarks the bot's own work: about 6 ms to build and sign.

## B. New wording

"Late by" is now **execution latency**, and "paid above Decu" is now **entry premium**. This applies to alerts, notes and the brain's patterns.

## C. Entry-premium filter

- **Live:** skips buys more than **60%** above Decu's price (`MAX_PAY_ABOVE_DECU_PCT`, default 60).
  - Local builder: enforced on-chain.
  - PumpPortal path: checked before signing, using a quote fetched at the same time as the transaction, so it adds no wait.
- **Paper:** buys everything (`PAPER_MAX_PAY_PCT`, default 0). Every alert says **TAKE** or **SKIP**, and summaries show the filtered total.

## D. Research and learning

- Every Decu buy the bot did **not** take is studied anyway and alerted as **SKIPPED**. This covers buys skipped by the filter, by pause, by the style being off, as too late, or because the buy failed.
- Totals for bought trades and for all Decu buys are kept apart.
- `/api/research` reports win rate, profit factor, max drawdown, entry premium, latency percentiles, skip reasons and the latest buys.
- New brain pattern: "blocks after Decu".
- The advisor is **walk-forward**: it chooses on the oldest 70% of trades and judges on the newest 30%. It says "SUPPORTED" only with 50+ trades and a gain on both parts. It never changes a setting.

## E. Exit comparison

The advisor compares these exits with a 1 s sell delay, using only past information:
- your current rules
- sell at 3, 5 or 10 s
- trailing stop 10% or 20%
- half at the +gain gate

Your current exit rules are unchanged.

## Also

- `DAILY_LOSS_LIMIT_SOL` (default 0 = off): no new buys for the rest of the day after closed trades lose that much.
- iPhone dashboard:
  - research panel and latest Decu buys (bought or skipped)
  - **EMERGENCY STOP** (no new buys)
  - **Sell everything**, which asks twice before selling
  - the spending line shows "(no cap)" and today's P&L
- `RESEARCH.md` has the latency vs. entry-premium study.
- Tests: 90/90 pass. New tests cover:
  - latency timing
  - studies of skipped buys
  - walk-forward accepting and rejecting changes
  - exit strategies with a sell delay
  - research numbers
  - the loss limit
  - the paper vs. live filter

## v3.1 (your choices after the review)

- **30% entry-premium filter, fail-closed.** No Decu price or no current price means no buy, in all three build paths (paper, local builder, PumpPortal). Paper uses the same filter, and skipped buys are still studied (no phone alert unless `SKIPPED_ALERTS=true`).
- **At most 2 coins open at once** (`MAX_OPEN_POSITIONS=2`): held coins plus buys in progress.
- **Daily spending cap of $600** (`DAILY_CAP_USD`), converted with Decu's own trade price, so no extra API call. Paper and live. No daily loss limit.
- **Decu's sell must be confirmed** before the bot sells (`FAST_PATH_SELLS=false`). Buys keep the fast path.
- **Stop-loss reliability:**
  - prices checked every 0.5 s, each check gives up after 1.5 s
  - 3 failed checks → alert; 6 failed checks → sell anyway
  - sells allow 35% slippage
  - a failed sell is retried 3 times at once, then **CAN'T SELL** is alerted and the bot keeps trying
- **Stop-loss alerts:** STOP TRIGGERED → SELL SENT (live) → POSITION CLOSED, comparing the trigger with the real fill.
- **Circuit breakers** (new buys only): 3 failed buys in a row → 10-minute pause. Helius websocket down for 30 s → no new buys until it is back.
- **Dashboard:** open coins out of the maximum, spending against the $ cap, and why buys are blocked.
- **Tests:** 97/97 pass (new: max positions, $ cap, breaker gate, confirmed-only sells, price-failure sell, sell retries and CAN'T SELL, close alerts).

## v3.2 (speed, 15% filter, fees at the maximum, tests c and d, holder rule)

**Speed (every item measured in the bot):**
1. **SOL price in the background.** It is refreshed every 15 s and never looked up during a buy. This took about 170 ms per buy before, and once took 4.2 s.
2. **Confirmations are pushed.** The websocket says "confirmed" the moment it happens. Polling every 0.3 s stays on as the backup; it was 0.8 s before.
3. **Detection in exact blocks.** Each alert says "seen N blocks after his". The old seconds number was rounded by his whole-second clock.
4. **One entry premium:** the bot's price per token vs Decu's (price vs price). Fees show separately on the same line ("fees X SOL, Y% of the trade"). Old records keep the old (cost) basis.
5. **Filters side by side:** every alert shows `Filters: 10% … · 15% (trading) … · 25% …`. The dashboard compares them on the same trades.
6. **Fees at the top of the market** (`FEE_MODE=max`):
   - priority fee = the Helius estimate at VeryHigh
   - tip = Jito's 99th percentile of landed tips
   - refreshed every 10 s in the background
   - capped at 0.003 + 0.005 SOL per side (up to ~16% round trip on 0.1 SOL)
   - the safety check allows exactly the fee put in the transaction, never above the caps
7. **Prices pushed for exits.** Every change of a held coin's bonding curve arrives over the websocket and is checked at once, including the stop-loss. Polling every 0.5 s stays as the backup.
8. **Stop-loss alternatives in paper:**
   - test **c**: -20% counted on your money
   - test **d**: sell when the holders' money (dev excluded) falls behind the market cap

   The real stop always sells.
9. **Fair exit comparison:** every exit is compared with your rules on the same trades, chosen on older trades and checked on newer ones.
10. **Incomplete results are not zeros.** A trade without data for a test is left out and counted as such.
11. **Timing bug fixed:** a second build attempt starts with clean timings. An earlier attempt's stamps once made a buy look 111 s slow.

**Also:**
- **Holder money rule**, on every alert (SAFE / RISKY) and as a brain pattern. It counts the dollar value of the coins held by every wallet except the dev:
  - $1,000 at a $10k market cap
  - $2,500 at $20k
  - $4,000 at $30k

  The dev is the coin's creator, taken from Decu's own trade event. Set with `HOLDER_RULES`. Report only.
- **Skipped buys:** a phone alert only when the buy was inside 25% (`SKIPPED_ALERTS=report`).
- **Local build:** derived addresses are remembered. Building a buy for a new coin dropped from ~6 ms to ~3.5 ms, and to ~0.2 ms for a repeat.
- **`NTFY_TOKEN`:** an ntfy access token lifts the free daily alert limit.
- **Bot power ON / OFF** (dashboard). OFF stops every Helius and Solscan use:
  - Decu's websocket, the backup poll and the Solscan watcher
  - the push stream
  - the SOL price, fee and balance refreshes
  - price checks of held coins

  The dashboard stays up. The choice survives restarts. `BOT_POWER=on/off` on the server wins once when changed. In LIVE, OFF asks first while coins are held.
- **Backup poll:** while the websocket is healthy, it no longer asks Helius every 5 s (the answer was ignored). That's about 17,000 fewer Helius calls a day.
- **Faster buy path** (from seeing Decu's buy to "ready to send"):
  - The save file is written **once** before the send instead of five times. That one write holds the signed transaction, as before. The other steps save and log a moment later, while the bot waits on the network. Measured with a 690 KB state: 23 ms → 8 ms.
  - Paper builds like the live builder: the expected tokens come from Decu's own trade, with no network call (about 60 ms less in paper).
  - **Live:** the connection to Helius Sender is kept open with a free ping every 3 s, so a buy never waits for a new connection (about 50–150 ms).
  - On Render, the Salt Lake City Sender is used (closest to Oregon). The API key is never sent over plain http.
  - Decu's full transaction for a buy already acted on is fetched 0.5 s later. It can't exist sooner, so the earlier attempts only used credits and the connection.
  - The holder check runs only after the buy, in the background. It reads that coin's holders only, never their whole wallets.
- **Spreadsheet:** new columns for detect blocks, premium basis, fees, holder rule, and tests c and d.
- **Tests:** 120/120 pass. New tests cover:
  - the push stream (reconnect and a stalled socket included)
  - the holder rule
  - tests c and d
  - the filter labels
  - a push-driven stop
  - max fees in paper P&L
  - exact blocks
  - fee caps
  - the non-blocking SOL price
  - pushed confirmation
  - the holder money (curve and dev excluded)
  - the dev taken from Decu's trade event

## v3.3 (local sell builder, lower fees, Solscan credits)

**Local sell builder, integrated with the local buy builder:**
- **One sell desk for the whole run, never rebuilt per trade.** A coin is armed the moment it is bought, from the same trade context the buy used. Its sell accounts are worked out once and its token balance is watched. The coin is disarmed only when fully sold. After a restart, held coins are re-armed from the saved position.
- **Built inside the bot.** Every sell (stop-loss, the +15% gate, Decu's sell, sell-all) is pump.fun `sell` with the 14 IDL accounts plus pump.fun's extra accounts, exactly as pump.fun's own SDK 4.1.0 builds it. A cashback coin adds the user's volume account; every sell adds bonding-curve-v2 and a buyback fee recipient.
  - Minimum SOL out: the live curve price less `SELL_SLIPPAGE_PCT`.
  - The sell math matches Decu's real sell to the lamport.
- **No round trip before the safety simulation.** The price comes pushed (or one read), the token balance comes pushed, and the SOL balance is cached. The build takes about 0.13 ms and signing 0.16 ms.
- **Before:** a token-balance lookup, a fresh balance lookup and a PumpPortal round trip, about 0.3-0.7 s before the simulation.
- **Same safety check as every trade.** If it refuses the local sell, the same sell is tried without the account close, then PumpPortal. PumpPortal also sells coins that left the curve (PumpSwap) or aren't quoted in SOL.
- **Token account closed when the sell empties it** (`CLOSE_TOKEN_ACCOUNT`): the ~0.002 SOL rent comes back on every coin, about 2% of a 0.1 SOL trade.
- **Paper assembles the same sell on every paper exit** (never signed or sent), so the desk is proven before live money depends on it. The dashboard shows armed coins, builds, closes and fallbacks.

**Local buy fix:**
- pump.fun added a 4th argument to `buy_exact_sol_in` (`partial_fill`, IDL after Oct 11). The local buy now sends it (false = all or nothing). A program without the argument ignores the extra byte.

**Fees:**
- Capped at 0.001 priority + 0.002 tip = **0.003 SOL per side**, down from 0.008. The paper data showed max fees took a third to over half of the profit, while being faster didn't buy cheaper.
- Fee estimates are refreshed every 30 s instead of 10 s.

**Solscan credits** (the plan was burning ~1.6M CU a day, 16,195 requests of 100 CU, mostly the watcher polling every 5 s):
- The watcher polls every 10 min while Helius is healthy and nothing is held, every 30 s while coins are held, and every 15 s while the Helius websocket is down. It doesn't poll at all when the bot is off.
- A hard daily budget (`SOLSCAN_MAX_PER_DAY` 2500) is counted across restarts.
- The SOL price comes from Jupiter / DexScreener first; Solscan is last.
- Expected: about 500-600 requests a day (~60k CU, about 96% less).

**Helius credits:**
- Holder lookups only for bought coins and skipped ones inside 25%.
- The SOL price no longer uses Helius first.
- Blockhash refresh every 3 s instead of 2 s (live).
- Fee estimates every 30 s instead of 10 s.

**Found and fixed in the final review (before any live money):**
- **The safety check now reads a closed token account correctly.** The simulation returns a closed account as 0 lamports with no data, not as "missing" (checked in Solana's RPC source). Token-2022 coins, which are most new pump.fun coins, come back this way. The check used to call that an invalid account, so every full sell would have failed its first simulation and needed a second one.
- **A pushed token balance is not trusted across a websocket reconnect.** The server only pushes changes, so a change made while the socket was down would be missed. Until the next push the bot reads the chain instead. The same rule now applies to pushed prices: the exit rules poll until the next price push after a reconnect.
- **After a failed sell, the next try reads the balance from the chain.**
- **A failed buy disarms its sell and closes its token-account watch,** so subscriptions don't pile up.
- **Re-arming a held coin (a second ladder buy) keeps the newest price.** An older price from the trade event never replaces a newer pushed one.
- **Arming the sell is off the buy's critical path.** It runs while the buy's safety simulation waits on the network, still well before the buy lands.
- **The "enough SOL for the sell fees" check applies to both sell builders.** A short cached balance is read again before a sell is refused.
- **Faster address math.** The on-curve test used for every new coin's addresses is 4.8× faster: one exponentiation instead of two, with a shift-based reduction. It gives identical answers on 200,022 test inputs and matches pump.fun's published addresses. Building a buy for a new coin dropped from 4.2 ms to 1.0 ms (p95 from 8.2 ms to 1.8 ms).
- **A stray empty Solscan counter file is no longer written** when Solscan is off (it is also gitignored).

**Tests: 138/138.** New in the review:
- the closed account as the RPC really returns it
- the stale pushed balance after a reconnect
- the subscription re-acknowledgment time
- LIVE buy → sell desk (armed and watched before the buy is sent; sells with no lookups after landing)
- a failed buy disarming
- the SOL re-read for sell fees
- pump.fun's published addresses

Earlier v3.3 tests:
- sell accounts vs pump.fun's IDL
- sell math vs Decu's real sell
- the sell transaction
- the safety check accepting a sell that closes the account
- the buy's partial_fill
- the curve decoder
- the sell desk
- a LIVE end-to-end stop-loss sell (local, no PumpPortal, pushed balance, account closed, disarmed)
- the fallback chain
- the Solscan budget and schedule

## v3.4 (PumpPortal feed: a second way to see Decu's trades)

**PumpPortal live trade feed** (`PUMPPORTAL_API_KEY`):
- One socket to PumpPortal, subscribed to Decu's wallet only, so every buy and sell of his is pushed alongside the Helius websocket.
- If PumpPortal is first, the bot copies his bonding-curve buy right away. Helius' copy of the same trade is ignored, so a trade is never bought twice.
- His sells are still acted on only once confirmed, and PumpSwap buys still wait for the confirmed transaction, as before. The 15% filter and every safety check apply unchanged.
- If PumpPortal starts a buy before Helius has delivered his trade details, one chain read gets the coin's creator, flags, price and token program, so the bot still builds the buy itself (no PumpPortal round trip, no 0.5% fee).
- **Feed race on the dashboard:** for each trade both feeds saw, which was first and the median lead in ms. That is real data on whether PumpPortal beats Helius.
- OFF closes the feed; ON opens it again. Reconnects are slow (2 s doubling to 60 s) because PumpPortal bans clients that open many connections. The key is never logged or saved in a file, and it is hidden in every event.
- Cost: PumpPortal bills 0.01 SOL per 10,000 trades it streams, to the wallet linked to the key. That's only Decu's trades, a fraction of a cent a day. Keep at least 0.02 SOL in that wallet.

**PumpPortal builder check:**
- PumpPortal charges 0.5% on every trade its builder makes (its fee page). The bot builds its own buys and sells and uses PumpPortal only as a fallback, mainly to sell coins that graduated to PumpSwap.
- Once per run while ON, a few seconds after one of Decu's buys, the bot asks PumpPortal's builder for a sample 0.01 SOL buy of that coin. It is never signed or sent.
- The bot records every instruction (programs, SOL transfers with recipient and amount) and whether the safety check accepts it. The result is on the dashboard and in the log.
- If PumpPortal charges its fee as a separate SOL transfer, the safety check refuses it, so PumpPortal can't be the fallback in LIVE. The pre-live `check` command fails the same way, and its error now names the recipient and amount.

**Sell desk fix:** Decu's trade event doesn't say whether a coin is a cashback coin, and a cashback coin's sell needs one more account. A live sell now reads the curve first when that flag isn't known yet; usually the first price push already tells. Older curve accounts without the flag bytes count as not cashback.

**Safety check:** the instruction rules are now a separate function shared by the full check and the builder check, with no change to what they accept.

**Tests: 146/146.** New:
- the feed (subscription, parsing, slow reconnects, the key never logged)
- PumpPortal-first buys (paper and LIVE with one chain read and a local build)
- no double buy
- his sells waiting for confirmation
- PumpSwap and other wallets not fast-copied
- OFF closing the feed
- the builder check
- a cashback coin sold with its extra account

## v3.4.1 (Solscan as a priority source)
- SOL price: Solscan first (every 2 min), then Jupiter / DexScreener / Helius if it fails or the day's budget is nearly used.
- Watcher while ON: every 5 s while coins are held or the Helius websocket is down, every 60 s otherwise. It is never used while OFF.
- Hard cap stays at 2,500 requests a day. When what's left only covers the day's price checks plus one look every 2 min, it slows to that pace so it never goes blind before 00:00 UTC.

## v3.5 (analytics charts on the dashboard and the phone)
- New **Analytics** section on the dashboard. It has 10 headline numbers and 15 charts, each with tap-for-value tooltips and a "Numbers" table:
  - running profit, profit per trade, profit per day, drawdown
  - result and win rate by entry premium
  - blocks after Decu, and result by blocks
  - profit by exit, hold time vs result
  - price path after the buy (average and middle half)
  - best second to sell, holder rule, where the profit goes, fees per trade
- Charts are drawn in the page, with no outside requests.
- **Bought trades only:** skipped buys ("what if" studies) and missed-trade reports are left out.
- **Realized results:** a closed-trade ledger records every position the bot closes (cost, profit, exit reason, hold time). Until it has trades, the money charts use each study's FCAT x the buy size, and say so.
- **No data credits:** everything is built from records the bot already keeps.
- **Phone:**
  - A daily digest of the 6 key charts goes out as ntfy pictures (QuickChart images), sent only when there are new trades. A dashboard button sends it now.
  - The ntfy budget is counted per day across restarts. Chart messages are capped at 12 a day and stop early near the ntfy limit, so trade alerts always get through.
  - Skipped-buy alerts are off by default (`SKIPPED_ALERTS=false`).
- **Tests: 150/150.**

## v3.5.1 (a chart for every bought coin)
- After each bought trade's alert, a second ntfy notification carries that coin's own chart, deconstructed:
  - the profit % line second by second
  - 3CAT / 5CAT / 10CAT / best second marked and named on the time axis, along with Decu's sell and the bot's exit
  - the stop-loss (red), the gain gate and break-even as labelled lines
  - a header with every number: FCAT, entry premium, delay, 3/5/10CAT, best, worst, PCAT, BAND in SOL, and win rates
- Its text reads the chart like a trader:
  - the shape (spiked and faded, climbed late, never made money)
  - the exits ranked best to worst in % and SOL
  - PCAT vs what you paid
  - whether the stop-loss or gain gate was hit, and when
  - BAND results
  - the win rate and average of each exit over all bought trades
  - how setups with the same entry premium did
- Bought trades only. These charts have their own cap (`NTFY_TRADE_CHARTS_PER_DAY` 60) under the same ntfy reserve, and `COIN_CHARTS=false` turns them off.
- Checked by drawing the chart with the same chart library QuickChart uses (Chart.js 2.9.4).
- Tests 151/151.

## v3.6: the thinking brain

- **Ranks Bronze → Grandmaster** replace Rookie → Master.
  - Each rank needs a minimum number of bought trades, proven skill and profit on a $1000 paper bankroll.
  - Skill means win rate, predictions that beat guessing, and profit factor.
  - Failing your rank for 10 bought trades in a row drops one rank.
- **Paper decisions.**
  - The brain tunes the entry-premium cap (5–25%), the stop-loss (10–30%) and the gain gate (10–30%).
  - It changes only on walk-forward evidence: chosen on older trades, proven on newer unseen ones.
  - It moves one step at a time and judges each change after 20 trades. It undoes a change that did worse, and remembers not to try it again.
  - It can skip a paper buy it clearly expects to lose, but only once its predictions beat guessing.
  - `BRAIN_AUTOTUNE=false` and `BRAIN_VETO=false` turn these off.
- **Live:** the brain only suggests changes ("Brain suggests" alert). It never changes a live setting.
- **Brain note** after every bought trade (ntfy, 🧠, capped at `NTFY_BRAIN_PER_DAY` 60). It shows:
  - the rank and what the next rank needs
  - the brain's thinking
  - the **$10 mirror**: $10 bought at your real entry and sold the moment Decu sold, next to Decu's perfect $10
  - the **delay cost**, the network fees, and FCAT / PCAT / stop-gate at $10
  - a chart
- **Memory** is kept in `brain-memory-<mode>.json` next to the study journal. It holds ranks, decisions, tuning history and the versions the bot ran on.
- **Optional daily GitHub backup** to a `brain-backup-<mode>` branch (never main), set with `GITHUB_BACKUP_TOKEN`. An empty disk is restored from it at start.
- **Dashboard:** rank, brain rules, $10 mirror totals and the latest decisions.

## v3.6.1

- Goal: $1000 profit (`BRAIN_GOAL_USD`). Every brain note shows the progress; alerts fire at 25/50/75/100%.
- Brain notes and the dashboard list the patterns the memory bank trusts.

## v3.7: the paper-test pack

All of these are replayed on the bot's own recorded trades, side by side with what it really does. None of them skips a paper trade. The brain sends "Brain suggests" only when a version chosen on older trades also wins on newer ones it never saw (50+ trades).

- **Buy the dip:** wait for the price to fall 5 / 10 / 15% below Decu's price, giving up after 30 or 60 s or at his sell. Compared with buying now; both sell when he sells.
  - The study keeps reading the price every 2 s until 60 s after his buy (`DIP_WINDOW_SEC`), at most 8 trades at once.
  - These readings are saved as a "tail" line in the journal and merged back into the trade at load.
- **Break-even stop:** once a trade is up +10% / +20%, the stop moves to break-even on your money. It is also in the advisor's exit comparison.
- **First buy only:** Decu's first buys of a coin vs his later buys.
- **Market cap ceiling:** skip above $10k / 20k / 30k / 50k / 100k. Uses Decu's market cap at his own buy, taken from his trade's curve numbers; older trades use the coin's market cap.
- **Quick-flip guard:** a side test only. After he sells within 10 s, it scores what pausing his buys would have done.
- **Crowd counter / speed test by on-chain order:**
  - Counts the trades by others that landed on the curve between Decu's buy and yours: your place in line. In live this is exact; in paper it's estimated from the landing block. It takes one `getSignaturesForAddress` call per study, 3 s later (`CROWD_COUNT=false` turns it off).
  - Paper also records how much SOL others put in.
  - "crowd before you" is a new pattern. The speed report shows what each trade ahead of you costs and what being 100 ms faster (e.g. LaserStream) is worth a month.
- **New patterns:** "crowd before you" and "Decu buy #" (first / later).
- **Obsidian-ready findings:**
  - `second-brain-<mode>/machine/findings.md` has front matter and a table per test.
  - It can be downloaded from the dashboard ("Download brain findings") and is served at `/api/brain/findings.md`.

## v3.7.1: price checks that failed after every buy

- **The problem:** right after almost every buy, the price requests failed for about 10 seconds. The bot then sold "blind" (no price) in paper, and the phone filled with "Price checks failing" and "Trade FAILED (sell)" alerts.
- **Price from the live websocket first:** the study and the price watch now take a held coin's price from the curve the websocket pushes, so most price checks need no data request.
- **Fallback:** a request that fails now uses a push from the last 5 s (`PUSH_FALLBACK_MS`) instead of counting as "no price". Paper sells use it too.
- **Shared reads:** reads of the same coin's curve at the same moment share one request.
- **Fewer alerts:**
  - "Price checks failing" comes at most once per coin every 5 minutes (`PRICE_FAIL_ALERT_EVERY_SEC`).
  - Paper sells retried for want of a price are logged, not pushed to the phone; the one "CAN'T SELL" alert covers them.
  - Live failures still alert every time.
- **RPC health:** every Helius call is counted. Any minute with refused (HTTP 429), timed-out or failed requests is logged as one line, with the busiest methods. It's also shown in `/api/status`.

## v3.7.2: the real cause of "no price" — coins on PumpSwap

- **Found on the chain:** the coins with failing price checks ($PRESIDENT, $DCY, $carti, $HOOT…) had already finished their bonding curve and moved to PumpSwap. Decu's buy of $PRESIDENT went through PumpSwap (`pAMMBay…`), not the curve.
  - A finished curve never changes, so it can't give a price, and the websocket has nothing to push for it.
  - Every price then came from Jupiter's free quote API, about 3 requests a second while studying and holding, and Jupiter kept refusing or coming back empty. Those failures weren't Helius calls, so the RPC health log stayed silent.
- **The fix: PumpSwap pools are read straight from the chain through Helius.**
  - The bot finds pump.fun's own pool for the coin (it only accepts the pool if it holds this coin and SOL), then reads both vault balances in one request, so both come from the same block.
  - A coin known to have graduated isn't read on its curve again: one request per price.
  - Tested on the live chain: $PRESIDENT, $DCY and $carti priced on every try in about 60 ms; before, they returned nothing.
- **Websocket prices for PumpSwap coins:** both pool vaults are watched. A price is pushed only when both balances come from the same block and nothing changed for 120 ms (`POOL_PUSH_SETTLE_MS`), so a half-updated pair can never fake a crash and trip the stop-loss.
- **Pool prices stay out of the curve sell builder.** PumpSwap sells still go through PumpPortal, as before.
- **Jupiter only as the last resort,** for coins outside pump.fun's pools. Its failures are now counted in the per-minute health line: "prices: curve N, PumpSwap N, Jupiter N (N failed)".
- **Crowd counter:** for a PumpSwap coin, it counts the trades in its pool.
- `PUMPSWAP_FEE_PCT` (default: the curve's 1.25%, on the cautious side) sets the fee used in paper PumpSwap prices.

## v3.8: the second brain in Obsidian

- **Notes:** the bot writes its thinking as an Obsidian vault (plain markdown with front matter and [[links]]) on the Render disk, in `second-brain-<mode>/`:
  - `Home.md`: rank, goal, rules, days and the patterns it trusts.
  - One note per bought trade, `machine/trades/`: what it predicted and why, what happened, the $10 mirror, place in line and the patterns it matched (linked).
  - One note per day, `machine/daily/`: its numbers as front matter, so Obsidian can sort and query them, plus its trades and decisions.
  - One note per trusted pattern, `machine/patterns/`, with the trades that matched it.
  - `machine/decisions.md` (every decision) and `machine/findings.md` (the paper tests).
  - `human/` is yours: the bot never writes there, except its README the first time.
- **Rebuilt from the bot's own records:** at start, the newest 300 bought trades (`VAULT_BACKFILL`). Only notes whose content changed are written.
- **Download:** the dashboard has a "Download whole brain (Obsidian vault)" button (`/api/brain/vault.zip`).
- **GitHub sync (optional):** set `GITHUB_VAULT_TOKEN` and `GITHUB_VAULT_REPO` (owner/name of a PRIVATE repository just for the brain).
  - The changed notes go up as one commit every `VAULT_SYNC_MIN` (5) minutes; an empty repository is started automatically.
  - Obsidian's Git plugin pulls them.
  - The token is never logged, and `POST /api/brain/vault/sync` pushes now.

## v3.9: charts and a full analysis in every trade's brain note, and the profit missed on the delays

- **Every new bought trade's Obsidian note** gets five charts, saved as pictures in the vault (`machine/charts/`, so they show offline, in the zip and through the GitHub sync):
  1. The price path, every second, with 3/5/10CAT, the best second, the exit, Decu's sell, the stop and the gate.
  2. What the delay cost: $10 bought at Decu's price vs at your entry vs at every later second, all with the same exit.
  3. The $10 mirror: Decu's perfect $10 → the delay → yours → fees → result.
  4. Every exit strategy on this trade, best to worst, next to Decu's own price and the best second.
  5. This trade vs your last 30 trades and the winners among them.
- **The write-up in each note:**
  - Verdict, with its rank among all trades and the profit missed on the delay.
  - The delay step by step: detection, bot timing, place in line, premium, what each later second would have made, fees.
  - A table of every exit, the comparison with your history, and setups like this one (same premium band, market cap and Decu size).
  - Risk while held, and a table of every second.
- **Each day's note:** you vs Decu's price per trade (and what the delay took), plus the running total at $10 (Decu's price, you before fees, you after fees).
- **New note "Delays and missed profit"** (`machine/analysis/`), linked from Home:
  - The total profit the delays cost (SOL and $), and a running total with vs without the delay.
  - Missed per day, and averages by blocks after Decu, execution latency, place in line and entry premium.
  - Entry premium vs result for every trade.
  - Its charts redraw at most every `ANALYSIS_CHARTS_EVERY_MIN` (15) minutes.
- Charts are drawn by QuickChart (POST, only % / SOL / $ numbers are sent). A chart that can't be drawn keeps its last picture or links online. `NOTE_CHARTS=false` turns charts off.
- Older trades get the written analysis without charts.
- "Missed on the delay" = Decu's entry price result − yours with the same exit (the $10 mirror on newer trades, PCAT − FCAT on older ones; values beyond ±1000% are data errors and left out).

## v4.0: the new dashboard, the road to the Rolex

- **New look:** black, two-tone steel and gold, white highlights (GMT-Master "Zombie" colours).
  - On a phone the tabs sit at the bottom; on a computer they are a sidebar.
  - Three finishes in Bot → This device: Two-tone, Steel, Gold.
  - Gains are blue and losses red (checked for colour blindness); every chart has a tooltip and a "Numbers" table.
- **Home: the Rolex meter.** An original drawing of a GMT-style watch (no logo or brand name on it):
  - The gold ring inside the bezel fills with **live** profit toward `ROLEX_GOAL_USD` ($20,000). The silver ring is paper practice and never counts.
  - The GMT hand points at your progress and the date window shows the percent. The other hands keep the real time.
  - Next to it: live profit, milestones ($1K, $5K, $10K, $15K, $20K), still to go, pace a day (last 7 days), arrival date, and the practice meter.
- **Home: open coins.** Each held coin shows:
  - its live result and a gauge from the stop-loss to the gain gate;
  - cost, value now and best result, with pump.fun and Solscan links;
  - a **Sell now** button that sells all of that coin through the normal exit path, sell retries included. Live asks twice.
- **Home: the rest.** The trading style switch, the emergency stop, Decu's latest buys and the latest activity.
- **Trades:** every studied Decu buy, bought or skipped.
  - Filters: date (today, 7 days, 30 days, all, or a day picked in the calendar), won/lost, bought/skipped, a coin search, market cap, entry premium, delay, Decu's buy size, buyers ahead, the holder rule, his first buy only, and how it sold.
  - Totals, the running profit, a CSV of the rows in view, and each trade in full (per-second chart, notes and what the brain thought).
- **What-if tester:** what rules would have made on every studied buy, next to what the bot did. Nothing here changes how the bot trades.
  - Buy rules: premium cap, market cap min and max, Decu's buy size, delay, buyers ahead, Decu's recent activity, holder SAFE, first buy only, hours of the day.
  - Exit rules: take profit, stop loss, sell after N seconds.
  - The verdict compares the older 70% of trades with the newer 30%, and a table shows what each rule takes out.
  - "Find the best value" picks a value on the older trades and shows how it did on the newer ones.
- **Calendar:** profit per day for live (real) or paper (practice).
  - Blue days made money and red days lost; tap a day to see its trades.
  - Streaks, best and worst day, the running profit, and profit by weekday and by hour.
  - **What it takes to reach the Rolex:** time to the goal at each trade size, and the size needed for 3, 6 or 12 months.
- **Brain and Bot tabs:** the same information as before, as cards.
  - Brain: rank, rules, $10 mirror, tests, patterns, decisions, market caps, place in line, Obsidian downloads.
  - Bot: controls, wallets, settings, speed and fees, connections, pending trades, activity, downloads, analytics.
- **Wallets:** Solflare, Phantom, Backpack and any wallet that follows the Wallet Standard.
  - On a phone, "Open in Solflare" or "Open in Phantom" opens the dashboard inside the wallet app.
  - Connecting only reads the wallet's public address, to show it, check it against the bot's wallet and read its balance. The dashboard never asks a wallet to sign.
- **Sign in:** "Remember on this device".
- **Server:**
  - **Rolex ledger:** `rolex-goal.json` next to the engine state (Render: `/var/data/rolex-goal.json`). Paper and live share it, and it is filled at start from the closed-trade record. Settings: `ROLEX_GOAL_USD` (20000), `ROLEX_GOAL_NAME`, `GOAL_FILE`.
  - **New endpoints:**
    - `GET /api/trades`: compact rows, gzip, `?after=ms` for the newest only.
    - `GET /api/trade?mint=&time=`: one trade in full.
    - `GET /api/goal`: add `?entries=1` for the calendar.
    - `POST /api/sell/<mint>`: sell one coin.
    - `GET /api/wallet/balance?address=`: one read, cached 30 s.
  - `/api/status` adds the held coins with their live value, the settings, the leader, the SOL price, the timezone and the signer's public address.
  - The security policy now allows `data:` images (wallet icons); scripts stay same-origin only.
  - A missing page file now answers 404 instead of leaving the request open.
- **Tests:** `dashcalc.test.mjs`, `goal.test.mjs` and `dashboard.test.mjs` (199 tests in all).

## v4.1: ready to trade?, Decu's arbitrage bursts, clean tests

No trade setting changed.

- **Readiness (`/ready`), separate from `/health`.**
  - `/ready` answers 200 when the bot can trade safely and 503 when it can't, with only the names of the failing checks. It needs no token, so an outside uptime monitor can watch it.
  - Blocking checks: bot power, Decu's trades feed, every open coin priced within 30 s (`READY_PRICE_STALE_SEC`), new buys allowed (circuit breakers, stale data), disk writable, and the wallet balance (live).
  - Warnings only: Helius refusals or timeouts in the last minute, phone alerts failing, buying paused.
  - `/api/ready` (token) gives every check with its detail; `/api/status` carries it too.
  - Dashboard: "Not ready to trade" on Home, and the full checklist under Bot → Connections.
  - Phone: "Bot NOT READY to trade" after 2 minutes (`READY_ALERT_SEC`), then "Bot ready to trade again" when it recovers.
  - `/health` is unchanged and stays Render's health check: a restart can't fix stale data, and it can interrupt a sell.
- **Decu's arbitrage bursts no longer flood Helius.**
  - His wallet also runs arbitrage through his router: one transaction swapping across PumpSwap, Raydium CLMM and USDC, ending where it started.
  - On 2026-10-28 02:53 UTC about 100 came in 43 s. Downloading them all at once drew 243 Helius calls in a minute; 60 were refused, the bot's own fee checks among them.
  - A transaction that swaps on two or more venues is now downloaded 2 at a time (`ARB_DOWNLOADS`). None is skipped, and his one-venue trades never wait behind them.
  - Replaying that burst against a limit of 10 calls a second:
    - before: 424 calls, 101 refused;
    - now: 285 calls, 0 refused, and the queue still clears in 44 s.
  - Bot → Connections counts them.
- **Prices right after a coin graduates.**
  - A "no pool yet" answer for a coin's new PumpSwap pool used to be kept for 60 s. A coin that had just left its bonding curve could go unpriced for a minute, which caused the blind no-price sell of $Robotaxi.
  - Now the pool is looked up again after 1 s, then 2, 4… up to 60 s.
- **Jupiter price failures say why.** The rpc health line names the reason (rate limit, timeout, no route) and up to 3 of the coins.
- **Phone alert delivery is tracked** (last delivered, failures in a row) and shown in readiness.
- **Tests.**
  - `npm test` runs every test file in its own empty temporary folder (`test-guard.mjs`), deleted afterwards. Nothing is written into the project folder any more, and a `.env` there can't change what the tests see.
  - A test file that finishes but keeps running fails after 5 s, naming what is still open, instead of hanging the run. Each test also has a 2-minute limit (`--test-timeout`).
  - The guard found one leak: the bot's `stop()` left the 15 s studies, their price follow-ups and the notes writer running.
    - All three now stop with the bot.
    - `engine.test.mjs` finishes in about 1 s instead of 18 s, and the whole suite in about 14 s.
  - 203 tests, including one of Decu's real arbitrage transactions as a fixture (`fixtures/leader-arb-logs.json`).
- **`package-lock.json`** (no dependencies): a reproducible install.
- **Docs.**
  - `GO-LIVE.md` is rewritten for v4. It covers:
    - the real defaults: a $600 daily cap, the loss limit off, automatic exits;
    - the gates, and fees by trade size;
    - how to read paper results;
    - the canary and restart tests;
    - emergencies, recovery and monitoring;
    - a dated sign-off table.
  - `setup --live` and `START-HERE.md` no longer say "no daily spending cap": `DAILY_CAP_USD` (600) has applied all along.

## v4.1.1

- **No "NOT READY" page while the bot is OFF on purpose.**
  - Turned OFF with no coin held, the bot already sends "Bot OFF" at every start, so the readiness alert no longer pages for it. `/ready` still answers 503.
  - OFF with a coin held is still paged: that coin's stop-loss is blind.
- `READY_CHECK_MS` (15000): how often readiness is checked.

## v4.1.2

- **v4.1.1 still paged** once the bot had been OFF for 30 s.
  - The stopped feed also tripped the stale-data rule, so "New buys allowed" counted as a second problem.
  - Now, while OFF, only "Bot power" counts. The test runs with the stale-data rule on, as on the server.

## v4.2: paper matches live, the landing-speed test, tests on GitHub

- **Paper matches live** (Render, 2026-10-29). Live settings are unchanged.
  - `BRAIN_AUTOTUNE=false`: paper uses your rules (15% / −20% / +15%), not the brain's (25% / −25%).
  - `BRAIN_VETO=false`: the brain no longer skips paper buys; live never does.
  - `PAPER_UNLIMITED=false`: a paper wallet with no money can't buy, like a real one.
  - `PAPER_BALANCE_SOL=3` (about $300): the money planned for the live wallet.
  - `PAPER_LAND_MS=1000`: paper trades fill 1.0 s after the bot acts, instead of 0.5 s.
- **`PAPER_BALANCE_SOL` on the server wins once when it is changed,** like `BOT_POWER`. The paper wallet is set to it; after that, paper trades move it. Before, it applied only to a brand-new state.
- **`node copybot.mjs landtest`: how long a real transaction from your wallet takes to land.**
  - It sends transactions that do nothing, each paying the priority fee and tip a buy pays right now, through Helius Sender.
  - It reports blocks and milliseconds to land, against paper's `PAPER_LAND_MS`.
  - No coin is bought or sold. It shows the cost first, sends only with `--yes`, at most 20 at a time, and refuses if the wallet can't cover the maximum.
  - It signs nothing with any account besides the wallet, the compute budget, the system program and a Jito tip account.
- **Dashboard:** a **pump.fun** button for the bot wallet (Bot → Wallets) opens its pump.fun profile.
- **Tests run on GitHub at every push:** npm test and the smoke run, Node 22, 10-minute limit.
- **GO-LIVE.md:**
  - the new paper settings, and what paper still can't copy;
  - the landing-speed test;
  - how to use your pump.fun wallet, and what that means;
  - gate 1 of the sign-off.

## v4.3: DIP vs FCAT duel (paper only)

- Two new paper traders run side by side on every Decu buy, on the same prices, each with its own settings, 3 SOL paper balance, ledger, results and brain. The main paper bot is unchanged; live never builds any of it.
  - **FCAT** buys as soon as Decu buys. **DIP** waits up to 60 s for the price to come back to Decu's own price (or lower), else skips.
  - Both: pay at most +20% over Decu's price; market cap $1k-$22k at his buy; Decu's buy at least $75; spotted within 5 s or 5 blocks AND at most 2 other buyers already on-chain ahead; the relaxed holder rule.
  - Both sell the moment profit reaches +18% in the first 15 s after their own buy, +24.5% after that, and the moment Decu sells (his sell decoded straight from the websocket logs). DIP also sells at 20% under Decu's price. No time-based exits; a sell of his the feeds miss is caught by a once-a-minute balance check.
  - Buyers ahead are counted from the chain ~3 s later, only up to the block the bot decided in (no look-ahead); until then a trade is provisional and is voided if the count fails.
- **Holder snapshots on every Decu buy** (when spotted and 60 s later): holders, money held by everyone except the dev and the curve, dev share, top-1/top-10 share, holders over $10/$100/$1k, median holding. PumpSwap coins too.
- **Relaxed holder rule experiment:** your baseline SAFE/RISKY is kept on every coin; the relaxed rule is a separate label (baseline × k, k calibrated on past coins only toward +70% more accepted, never under $500 at $10k). Missing data is counted apart. HOLDER_RELAX=off undoes it.
- **Brains:** look back (replays), then test a one-setting change forward on Decu buys they have never seen; adopt only when the 90% interval of the extra SOL per buy is above zero after 30+ shared buys; check the old settings after each change and revert if they win. Protected: trade size, paper only, selling at his sell, FCAT's no-stop, DIP's stop, filters only stricter than yours.
- **Dashboard:** new DIP/FCAT tab (split scoreboard, split calendar, head to head, holdings, latest Decu buys with both decisions, both brains, the holder experiment). What-if: dip triggers (back to his price / 10% off the high / 10% under his price) and holders in depth.
- **Obsidian:** `machine/DIP vs FCAT/` in the second-brain vault (each brain, days, comparison, holder rule, dip triggers, holders), pushed with the vault's GitHub sync when it is set up.
- **PUMP_API_KEY:** optional key for the official pump.fun Developer API (read-only, server-side only).

## v4.3.1: Obsidian sync that is really automatic

- **The first sync to a GitHub repository uploads the whole vault once,** and the bot remembers it per repository. Before, only notes that changed were sent, so everything written before GitHub was set up never reached Obsidian.
- **Notes go up as text inside one request.** Chart pictures go 30 per push, inside GitHub's upload limits, so a big first upload finishes over the next pushes instead of failing.
- **OBSIDIAN.md:** the setup in three parts: GitHub, Render, Obsidian on your iPhone.

## v4.4: FCAT trades, and the duel brains learn in both directions

- **FCAT pays up to +50% over Decu's price** (was +20%). By the time any copy lands, about 1 s after his buy, the price is a median 32% above his (50 buys, 2026-10-30/31), so at +20% FCAT never bought. Saved paper state picks this up once on start (settings rev 2), logged as a new FCAT version.
- **The duel brains look back at every recorded Decu buy,** not only those today's filters let through, so they can see what a looser filter would have bought as well as what a stricter one avoids.
- **Filters may move either way** within wider bounds: pay up to +80%, market cap $500 to $100k, Decu's buy ≥ $20, up to 6 buyers ahead, up to 10 s or 10 blocks, take-profits 8–100%. Each change is still adopted only after it wins on 30+ Decu buys it had never seen, with a revert check after.
- **Wider search:** more values per setting, the best two single changes tried together, and up to 4 tests running at once (was 2).
- **Still protected:** paper only, the trade size, selling at Decu's sell, FCAT with no stop, DIP with one, and the holder rule's $500 floor. The main bot and every live setting are untouched.

## v4.4.1: the bot's guides in Obsidian

- The vault now has a **Bot** folder, rewritten on every start from the running version and synced like every note:
  - `Changes (newest at the bottom)`
  - `Going live`
  - `Obsidian setup`

## v4.4.2: Obsidian sync no longer stalls

- The bot's two note writers (the brain and the DIP vs FCAT duel) push to the same GitHub branch. When one moved the branch while the other was uploading, GitHub refused the update (HTTP 422, not a fast-forward), and the big first upload kept losing that race.
- The commit is now rebuilt on the newest version and retried, up to 3 times, without uploading anything again.

## v4.5: the brains write it all down

- **A note for every DIP and FCAT trade, as its brain saw it** (`machine/DIP vs FCAT/<trader>/trades/`):
  - why it bought: each filter's value, the price paid vs Decu, holders, buyers ahead;
  - what happened: best, worst, the exit;
  - what the other trader, the no-filter version and each running experiment did on the same Decu buy;
  - what it takes from it.
- **A daily brain log** (`machine/DIP vs FCAT/Brain log/`): every decision of the DIP and FCAT brains that day, what they're testing, their best ideas looking back, and what they believe.
- The duel's notes are written every 5 minutes (was 10).
- **Home → Brain notes:** a card with when the notes last reached Obsidian, and a **Download brain notes (.zip)** button.
- **OBSIDIAN.md:** why Obsidian matters, the new folders, and what to do when new notes don't show up on the phone.

## v4.6: fewer Helius credits, and a credit meter

- **Main bot price checks:** a check answered by the free pushed price still runs every 0.5 s. One that has to ask Helius runs that fast only in the first 20 s after a buy or within 8 points of the stop-loss; otherwise every 2 s (`PRICE_FAST_SEC`, `PRICE_CALM_MS`).
- **DIP vs FCAT price watching:** a coin whose pushed price is trusted is re-read only after 30 s of silence, at most every 30 s (was every second after 10 s). Without a push it's read every second for 20 s after a Decu buy or a fill, then every 3 s.
- **Helius credit meter:** every answered call is counted (DAS reads 10 credits, others 1) by month and day, in `helius-usage.json` next to the state.
  - Bot → Connections shows the month's use, today and the month's pace.
  - One phone alert at 80% of `HELIUS_MONTHLY_CREDITS` (1,000,000, the free plan).
- Nothing turned off: holder snapshots, buyers-ahead counting and the Solscan watcher are unchanged.

## v4.7: credit usage card, and your pump.fun profile (read-only)

- **Credit usage (Bot tab):** two rings, Helius this month and Solscan today, with the pace for the month and when each resets. Below them, a bar per day of Helius credits, with a dashed line for the daily amount that keeps you under the plan. Green, then amber at 80% or when the month's pace is over the plan, then red at 90%.
- **Your pump.fun profile (Bot tab):** paste your pump.fun profile link once. The card shows that wallet's recent buys and sells, its SOL in and out over 24 hours and 7 days, and a total per coin, with links to each coin on pump.fun and each transaction on Solscan.
  - **Read-only.** A pump.fun profile is a public Solana wallet; the server reads its swaps from Solscan. No key, no signing, no buying or selling (a test checks the module contains no trading code).
  - **Cost:** one Solscan request a minute while the Bot tab is open (cached), plus one per new coin name. Nothing while Power is OFF.
  - **Why Solscan and not pump.fun's own API:** pump.fun has no documented public data API for wallet trades. Its website's internal API is unofficial and can change or block servers without notice.

## v4.8: Ultron voice calls (Twilio), off until set up

- **Bot tab → Ultron voice calls:** a "Test call my phone" button. The bot asks Twilio to ring OWNER_PHONE and play a short robot-voice message (voice/ultron-test.mp3, served at /voice/ultron-test.mp3 so Twilio can fetch it).
- **Off until every setting is in Render → Environment:** TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN (or TWILIO_API_KEY + TWILIO_API_SECRET), TWILIO_FROM_NUMBER, OWNER_PHONE. The card lists what's missing.
- **Limits:** only the owner's number, at most one call every 2 minutes and 10 a day. The secret never appears in status, logs or the dashboard; phone numbers show only their last 4 digits. It can't trade.
- **Voice:** piper "en-us-ryan-high" (CC BY-NC-SA 4.0), pitched down and processed; kept in the private deploy repo only.

## v4.9: the bot's own morning push, and honest scores

- **Morning push (Bot tab):** every day at 07:43 New York time the bot sends your phone one summary: its health (version, uptime, ready or not, Decu's feed, Helius credits), the paper results of the last 24 hours (trades, wins, FCAT, the $10 mirror before and after fees, the brain's rank and bankroll) and the SOL price with its change since yesterday's push.
  - The bot builds it itself: no AI, no connectors, nothing it can change. It replaces the Claude "Daily bot briefing" scheduled task.
  - `MORNING_PUSH=false` turns it off; `MORNING_PUSH_AT` moves it (local time in `TIMEZONE`). Once a day at most; a restart more than 3 hours late skips that day. **Send it now** on the card sends a copy at once.
- **The brain's score, compared with guessing:** "Score 887/1270 (70%)" used to count a guess as right when only its direction was right (−0.2% predicted, −21.3% actual was "RIGHT"). Now every score also says what always guessing the usual result scores, whether the brain beats that by more than luck (about two standard errors), and the average size of its misses against simply guessing the average. Per trade: "direction RIGHT, off by 21.1 pts".
- **"Since vX" line:** now shows the trade count on both versions and says "too few trades to compare" under 30 trades each, "within normal luck" when the gap is inside about two standard errors, and only otherwise "better/worse by more than luck, if this version changed trading at all". (v4.8 changed no trading code, yet its 19 trades read 4 points worse than v4.7: that was luck.)

## v4.10: what the Obsidian notes showed, fixed (paper only)

- **DIP and FCAT stop sitting out (A1).** Both traders' filters had rejected nearly every recent Decu buy ("Decu's buy at least $300" alone rejected 583 of the last 600), so neither had traded since Nov 3, and DIP's brain had no idea worth testing.
  - A trader idle for 24 hours or more now **explores**: its brain loosens the one filter that alone rejected the most recent buys by one step (DIP: Decu's buy at least $300 → $150), as a paper challenger next to it.
  - Same rule as every brain test: it is adopted only if it makes more on 30+ Decu buys it has never seen, and the old settings keep running to check it. At most one explorer per trader, at most one a day. Trade size, paper mode and the protected limits are untouched.
  - The brain note now says why nothing is being tested (e.g. "none of my 30 look-back ideas clears +0.5% per buy"), instead of always "I need 20+ recorded Decu buys".
- **Holder rule: a stricter label you can judge (A2).** Your baseline accepted 1,594 of 1,594 coins. On pump.fun, the money held outside the curve grows with the market cap, and under $10k every coin passes, so it can't reject anything.
  - The Holder rule experiment note now measures a stricter version: your steps scaled in proportion below $10k too, times k, with k set so it would reject about 30% of recent coins (`HOLDER_TIGHT_REJECT_PCT`). It shows what the coins it keeps and the coins it rejects went on to do, for FCAT and DIP with no filters.
  - Measured only: no trader uses it. Your baseline and the relaxed label are unchanged.
- **Speed report without the absurd numbers (A3).** A few bad fills used to drag the "5+ trades ahead" group's average entry premium to +1,741%, and with it the "100 ms faster is worth $2,513 a month" line.
  - The groups now use medians. The per-trade-ahead cost is a line through the median at each place in line. Premiums beyond ±300% are counted and left out as bad price data.
- **The brain stops re-suggesting a change it already undid (A4).** It undid "premium cap 20% + stop −25%" on Nov 3 (−0.0991 SOL on 303 trades, after undoing cap 25% on Nov 2), then suggested it, or its cap half alone, again on Nov 4, 5 and 6.
  - A change that did worse is now blocked, whole or in part, until 200 more *bought* trades arrive after it was undone (it used to count from when it was made).
  - With auto-tune off, a suggestion is sent once, not every 10 trades.
- **SUPPORTED shows the real totals (A5).** Each paper test in `findings.md` now shows what the bot makes now on those trades and what it would make with the best version. A "SUPPORTED" test that still loses says so: "SUPPORTED: loses less, still −X SOL in total". The phone suggestion says the same.
- **Latest rejections are the newest ones (A6).** The DIP and FCAT brain notes listed the oldest 25 of the last 600 rejected buys under "Latest rejections". That's why they looked stuck on Nov 5 at 15:08.
- **The delay is worded by its direction (A7).**
  - Notes, phone alerts, the dashboard and the mirror chart said "the delay cost +$1.95" on a day when the delay helped. Now it's "the delay cost you $0.40" or "the delay helped +$1.95".
  - The `delay_cost_usd` front matter now holds the cost, so its sign matches its name: positive means it cost you, negative means it helped. Every note is rewritten with it on the next start.

## v4.11: sight back, $25 trades, new signals and tests (paper only)

- **The bot stops going blind on Helius credits.** It ran out of free-plan credits on Nov 10 and has been blind since, while the meter showed about 304k of 1M. The meter didn't count websocket data, which Helius has billed since May.
  - The meter now counts websocket data (2 credits per 0.1 MB, 1 per connection) and follows your billing day (`HELIUS_CYCLE_DAY`, default the 1st).
  - On "max usage reached" the bot pauses Helius calls for 2 minutes, doubling up to 30, instead of about 190 refused calls a minute. You get one phone alert when it starts and one when Helius answers again. The morning push says so too.
  - Test-trader positions (analytics, unfiltered, challengers) are closed at the current price after 10 minutes (`DUEL_WATCH_MIN`), so their coins stop being watched. DIP's and FCAT's own trades are watched to the end. Before, those positions could keep a coin watched for 6 hours.
- **$25 a trade (`BUY_USD`).** Set to 25, each paper copy is $25, converted with Decu's own trade price (no extra lookup). `BUY_SOL` is the fallback. Fees stay on `FEE_MODE=max`: the top of the market, up to the caps.
- **New signals on every Decu buy, measured only.** The new note `DIP vs FCAT/Signals.md` splits what copying every buy did by:
  - the largest holder other than Decu (4% or more vs less) and Decu's own share;
  - Decu's buy size;
  - the coin's X link (community, single tweet, account, other, none);
  - a paid DexScreener profile (`DEX_PAID_CHECK`, at most 40 checks a minute);
  - the hour of day (4-hour UTC blocks);
  - how many coins launched on pump.fun in the 10 minutes before. This one is off until `PUMP_LAUNCH_FEED=true`, because PumpPortal may bill those messages.

  None of these changes a trade.
- **New paper tests in `findings.md`:**
  - Loss-streak pause (3 or 5 losses in a row → skip 60 or 120 min). A side test like the quick-flip guard; it never skips a trade.
  - Decu's buy size (skip his buys of 2.5 / 3 / 4 / 6 SOL or more).
  - Hour of day (skip one 4-hour block).
  - Every buy-the-dip version gets an "uptick" twin, which waits for the first price above the one before it after the dip.

  All are walk-forward: chosen on older trades, proven on newer ones.

## v4.12: max fees, and SignalWire calls

- **`FEE_MODE=max` now pays the highest fee allowed, every time.** That's the full caps, `PRIORITY_FEE_MAX_SOL` + `TIP_MAX_SOL`: 0.003 + 0.01 SOL a side on the paper bot, about 8% of a $25 trade round trip.
  - It no longer looks the market up, which saves a Helius call every 30 s.
  - The old behaviour (the top of the market, up to the caps) is now `FEE_MODE=market`.
- **Ultron voice calls through SignalWire**, a cheaper Twilio-compatible service.
  - Set `SIGNALWIRE_SPACE`, `SIGNALWIRE_PROJECT_ID`, `SIGNALWIRE_API_TOKEN` (a project token with the Voice scope) and `SIGNALWIRE_FROM_NUMBER`, plus `OWNER_PHONE`.
  - The call plays the same robot-voice message through a small public call script at `/voice/<name>.xml`.
  - Twilio still works when no SignalWire Project ID is set.
  - The SignalWire token is scrubbed from logs like every other key.
- **Fix: the out-of-credits pause no longer stretches itself.** On the first start, 15 calls already on their way were refused at once and each one doubled the pause, from 2 minutes to 30 in a millisecond. Now a refusal during a pause doesn't extend it, and after a pause only one call checks while the rest wait.

## v4.13: talk to Ultron (read-only)

- **Ultron now holds a phone conversation about the bot.** He's a Claude agent (`claude-opus-5-5` by default, `ULTRON_MODEL`; effort `low` for shorter pauses, `ULTRON_EFFORT`). You talk, the phone service turns your speech into text, Ultron answers, and the service reads the answer aloud.
  - **Read-only:** his only tools read an overview, the coins held, recent trades, results over N hours, the brain's findings and recent events. None of them can buy, sell, change a setting or touch the wallet, and a test checks that.
  - **When he calls:** when you press **Ultron, call me now** on the dashboard, and after a closed trade of at least +100% (setting; at most 3 a day; none while phone alerts are off). The normal call limits still apply: one every 2 minutes, 10 a day.
  - **Calling him:** paste the address shown on the dashboard into SignalWire → your number → Inbound calls (LaML webhooks). He answers only `OWNER_PHONE`; any other caller is rejected. No PIN.
  - **Voice:** a built-in text-to-speech voice, picked on the dashboard (default Matthew). The test call still plays the recorded message.
  - **Set up:** add `ANTHROPIC_API_KEY` in Render → Environment. Until then, the card says what's missing.
  - The call scripts at `/voice/agent/...` work only with a secret key in the address. Each conversation is tied to one call, and calls end after 40 turns, 20 minutes, or two silences. Slow answers say "Processing" and keep the line open.
  - Claude's server-side fallback is on (`fallbacks: "default"`), so a declined answer is retried on another model. The API key is scrubbed from logs.

## v4.13.1: Ultron runs on Sonnet

- Ultron's default model is now `claude-sonnet-5-5`, about half the cost of Opus, with faster replies on the phone. Set `ULTRON_MODEL=claude-opus-5-5` in Render → Environment to switch back.

## v4.14: a detailed call log for Ultron

- **Every step of every call is logged**, in order, under one call id:
  - placing the call: the reason, how long the phone service took, its call id and status;
  - the phone service's progress reports: initiated, ringing, answered, completed, busy or no-answer, with the duration and SIP code. Calls now ask for these reports; if the service ever refused them, the call goes ahead without them;
  - what Ultron heard (with the recognizer's confidence), and silences;
  - each Claude request and response: the model that answered, time taken, request id, stop reason, tokens (including cache), estimated cost, a summary of Ultron's reasoning, his text and the tools he called;
  - each tool: what it read, how long it took, and the full result;
  - exactly what Ultron said and did on the line (speak and listen, hold, hang up, reject), plus the call script with the secret parts hidden;
  - every web request from the phone service, with how fast the bot answered;
  - problems: Claude errors (status, type, message, retry-after), requests for ended calls, requests without the secret key (with the address, at most once a minute), and big-win calls that were skipped and why;
  - a summary at the end: why it ended, duration, turns, requests, tool calls, holds, tokens and cost.
- **Where to read it:**
  - Dashboard → Bot → Talk to Ultron → **Call log**: one button per call, then every step. **Download the full log** saves the whole file.
  - Render → Logs: the lines that start with `[ultron]`.
  - The file `ultron-calls.jsonl` next to the engine state (`/var/data` on Render). It survives restarts and rolls over to `.1` at 5 MB.
- **Kept out of the log:** keys and tokens (scrubbed), Ultron's secret address, the full phone numbers (masked to the last 4 digits), the phone-service account id and number locations.
- A failed or refused answer is now dropped from the conversation, so the next question starts clean. After a server-side fallback, the turn is passed back the way the API requires.
- Settings: `ULTRON_LOG_FILE`, `ULTRON_LOG_STDOUT=false` (keep the lines out of Render's log), `ULTRON_THINKING_LOG=false` (don't ask for the reasoning summary).

## v4.14.1: every phone number masked in the call log

- **Fix:** SignalWire's progress reports also name who hung up (`HangupBy`), and the call log wrote that number in full. Now every phone number is masked to its last 4 digits, whatever field it comes in, and any `+` number anywhere in a log line is masked too.
- At start the bot scrubs the log file (and its `.1`) again with the current rules, so the line written before this fix is cleaned on the next deploy. Lines already sent to Render's log can't be changed from here.

## v4.15: Ultron's free mode (no AI needed)

- **Without `ANTHROPIC_API_KEY`, Ultron now runs in free mode instead of being off.** He uses no AI, so the only cost is the phone call (about a cent a minute on SignalWire).
  - He calls (on request or on a big win) and answers your calls the same way. He opens with the bot's status: power, mode, profit today, coins held, ready to trade. A big-win call starts with the win.
  - Ask by voice or keypad: **profit** (1), **coins** (2), **trades** (3), **brain** (4), **health** (5), **goodbye** (9). "This week" and "this month" give longer profit windows. Anything else gets the menu.
  - The answers come from the same read-only data as the AI mode, so he still can't change anything.
  - Each free-mode answer is in the call log too (what was asked, the intent, the words spoken). The summary shows mode "free" and a cost of $0.
- Add `ANTHROPIC_API_KEY` later and he switches to a real conversation, with no other change.
- Spoken amounts drop trailing zeros ("0.42 SOL", not "0.420 SOL").

## v4.15.1: Ultron knows voicemail, rings longer

- **Voicemail:** if the words heard are a voicemail greeting ("leave a message", "at the tone", "not available"...), Ultron leaves a short message ("This is Ultron. Call me back...") and hangs up. The log says `voicemail`. Before, a greeting ending in "...you may hang up" was taken as a goodbye. No AI is asked about a voicemail.
- **Rings longer:** calls now ask the phone service to ring for 60 s (`ULTRON_RING_SEC`, 15 to 120). Your phone company can still send a call to voicemail sooner.
- After he speaks, Ultron now waits 10 s for an answer instead of 7.

## v4.16: Ultron's new script: good morning, sir

- **Greeting by the time of day** in the bot's time zone: "Good morning, sir. Ultron here." (afternoon from 12:00, evening from 17:00).
- **"Sir" throughout:** every line in free mode was rewritten ("Profit today is...", "We are holding 1 coin, sir.", "Anything else, sir?", "Until next time, sir."). The AI mode is told to address you as sir too.
- **A little slower:** the Polly voices speak at 88% of normal speed (`ULTRON_RATE`, 60 to 120). The basic robot voices pause for a second between sentences.
- The menu is clearer: "You can ask about profit, coins, trades, the brain, or health, sir. Or press 1 through 5."

## v4.17: Ultron speaks like a butler AI

- Original lines in a polished, dry-witted butler style, varied from call to call so he does not repeat himself. Examples: "Ultron, at your service.", "Will there be anything else, sir?", "Very good, sir. I will keep an eye on things." No film dialogue is copied.
- Profit answers end with a short remark: "A respectable showing, sir." on a gain, "Not our finest hour, sir." on a loss.
- The AI mode is told to speak the same way, in its own words.

## v4.18: a deeper, more robotic butler voice

- The default voice is now **Brian** (British). Your choice on the dashboard still wins.
- Polly voices now speak a little lower (`ULTRON_PITCH`, default -8%) with a longer vocal tract (`ULTRON_TRACT`, default +12%; 0 turns it off), for a bigger, more synthetic sound. The speed stays at 88%.

## v4.19: Ultron's tasks in one list

- Free mode is now a list of tasks in `ultron.mjs` (`TASKS`). Each task has its menu name, keypad key, the words that ask for it, and its answer. The menu, keypad and word matching are built from the list, so a new task is one entry plus a test. What Ultron says did not change.
- "Repeat" or "list" now replays the menu.

## v4.20: six new tasks for Ultron

- **Briefing (6):** trades copied in the last 24 hours and how many won, profit today, health, Helius credits, SOL price, brain rank.
- **SOL price (7):** the price now and the move since yesterday's briefing.
- **Decu (8):** his last buy (coin, size, when, and whether we copied it or why we skipped it) and his last sale.
- **Rolex goal** (by voice): the goal and how far the profit has come.
- **Credits** (by voice): Helius credits used this month, the pace, when the plan resets, or that it is out of credits.
- **Best and worst** (by voice): the best and worst trade of the last 24 hours, and the winning or losing streak.
- The menu now offers keys 1 through 8 and names the voice-only tasks. Each new task has a matching read-only tool for the AI mode. All of them only read the bot.

## v4.21: Ultron takes orders (with a spoken password)

- **Orders by phone**, each one confirmed first ("To confirm, sir: I will pause new buys. Shall I proceed? Say yes, or press 1."):
  - trading: pause buying, resume buying, manual sells, emergency stop, sell one coin (by name, or "the second coin"), sell everything, power off or on;
  - other: mute or unmute phone alerts, big-win calls on or off, change voice, send the briefing to your phone, "call me back in 10 minutes".
  - Say "orders" to hear the list. Questions ("what did we sell?") are never taken as orders.
- **Spoken password:** set `ULTRON_PASSPHRASE` in Render → Environment. Trading orders stay locked on each call until you say it (close mishearings count); then he unlocks for the rest of the call, on calls he places and calls to him. 3 wrong tries lock orders for that call. Reading never needs it. The password is never written to the call log, never sent to the AI and never kept in the code.
- **Without a password,** trading orders work only on calls Ultron places to you (caller ID on calls to him can be faked). `ULTRON_INBOUND_ACTIONS=true` changes that.
- **Paper only:** trading orders are refused in live mode unless `ULTRON_LIVE_ACTIONS=true`. Ultron can never switch the bot to live, move money or change trade sizes and rules.
- Each order runs the same control as the dashboard button and shows on the dashboard as an event; every step (asked, locked, unlocked, confirmed, cancelled, done) is in the call log.
- In the AI mode, the AI can only propose an order (`request_action`): the same confirmation runs it.

## v4.22: a welcome on the password, no keypad talk

- **Saying the password** now gets "Welcome back, sir. Full access granted. Every system is yours.", then "How may I help, sir?" (or the order you just gave). Every task and order is then open for the rest of the call.
- **No more keypad numbers read aloud.** The menu ("help") lists what you can ask by name only; the keypad still works if pressed. Confirmations end "Shall I proceed, sir?" (yes or no).
- **Shorter openings:** the greeting gives the status and asks "How may I help, sir?" instead of reading the whole menu. An unclear request gets "Say help, sir, for the list."
- Fix: no "Anything else, sir?" right after a question (it used to follow "Shall I proceed, sir?").

## v4.23: the unlock phrase

- When the password is spoken, Ultron says "Zombie GMT Master Two.", pauses 2 seconds, then "Welcome back, sir. Full access granted. Every system is yours. How may I help, sir?" The phrase is `ULTRON_UNLOCK_PHRASE` (empty = welcome only). The greeting on answering is unchanged.
- "Ultron, ..." in front of a request is treated as his name: "Ultron, pause buying" is an order, "Ultron, what did we sell?" stays a question.
- `[pause]` in any line is a 2-second silence.

## v4.23.1: small talk, and "hold on"

- Fix: "hold on" was heard as a coins question ("hold" matched "holding"). Coins now need "coins", "positions", "holding" or "held".
- **"Hold on" / "one second" / "give me a minute"** gets "Take your time, sir. I am here.", and Ultron waits through up to 5 silences before hanging up (2 otherwise).
- **Small talk:** "hello" or just "Ultron" ("Hello, sir. How may I help?"), "who is this", a lone "yes" or "okay", and "thanks" get a proper reply instead of "I did not understand".

## v4.24: a clearer, quicker voice, and much more conversation

- **Voice:** a little faster (96% of normal, `ULTRON_RATE`) and clearer: a short beat after each sentence and comma, Polly's dynamic range compression so every word carries, and a lighter big-voice effect (`ULTRON_TRACT` +8%, was +12%).
- **Conversation** (free mode, `CHAT` in `ultron.mjs`, one entry per kind of remark, replies varied): how he is, "I'm good", "are you there", "I'm back", praise, a scolding, jokes (his own), the time and the date (your time zone), motivation, advice ("I report, sir. I do not give financial advice."), who made him, his name, "never mind", "I'm bored". **"Good night"** ends the call with a good-night line.
- Questions starting "should I" or "do you think" are never taken as orders ("should I sell everything?").
- Coins without a known name are "an unnamed coin", not a piece of their address.
- Health answers in plain English: "Helius is out of credits, so we cannot see Decu's trades", "new buys are blocked", instead of the technical log line.

## v4.25: 100 more conversation lines

- Ultron's conversation grows from 44 lines to 145, across 37 topics, all his own: more replies for every existing topic, and new ones: tired or a bad day, stress, a loss ("we lost again"), a win ("let's go"), are you alive, do you sleep, do you like me, are you smart, a compliment, a fun fact, singing (he declines), food, coffee, the weather, the weekend, the Rolex dream, a secret (the password stays secret), what he is doing, what's new, "I made you", his favorite.
- Small talk only triggers on its own phrases, so real questions still go to their task ("how much have we lost?" is a profit question; "what's up with Decu?" goes to Decu).

## v4.26: voice styles and samples

- **Five voice styles, at normal speed** (or close to it), each with the clarity filter and a beat after sentences: **1 Dark robot** (deep, clear, British; the default), **2 Clear butler** (lighter, crisp), **3 Deep American**, **4 Heavy machine** (the lowest, most robotic), **5 Classic robot** (the old phone robot).
- **Voice samples:** the dashboard button "Call me with voice samples", or "voice samples" in any call. Ultron reads the same lines in each style, then asks which you prefer: say one to five (or a name: dark, butler, deep, heavy, classic), or "again". His reply already uses the new voice.
- Voice orders take a style: "switch to voice three", "use the heavy voice". The dashboard's voice picker lists the styles.
- "Mhm", "uh huh", "hmm" count as an acknowledgement, not a misunderstanding.

## v4.26.1: eight voice styles

- Three more styles for the samples: **6 Commander** (the darkest British), **7 Sentinel** (younger American, sharp), **8 Overlord** (deep Australian, metallic). Say one to eight to pick.

## v4.26.2: faster, clearer voice styles

- The 8 styles are now fast (112%) and faster (118%) versions of the four the owner liked: Dark robot, Clear butler, Deep American, Sentinel. Faster styles get shorter beats between sentences, and a slightly lighter big-voice effect, so the speed is real and every word still lands. The default is Dark robot, fast.

## v4.26.3: the final voice list: Ultron, then six Jarvis-style butler voices

- **The default is the clear butler voice** (old sample 4: British, faster). Everyone starts on it once; a voice picked after that is kept.
- **Voice samples now play seven voices:**
  1. **Ultron** (old sample 6): deep American, faster, with the big-voice effect.
  2. **Jarvis: clear butler, faster** (old sample 4, the default).
  3. **Jarvis: pure butler.** No pitch drop and no effects, so nothing metallic or dark.
  4. **Jarvis: calm and measured.**
  5. **Jarvis: crisp and quick.**
  6. **Jarvis: natural British** (Polly Brian Neural).
  7. **Jarvis: refined British** (Polly Arthur Neural).
- The Jarvis voices say a butler's line ("At your service. All systems are running smoothly..."). They are original butler voices in that spirit, not a copy of any actor's voice.
- The two neural voices (6 and 7) are Amazon's natural-speech voices. They take speed only, no pitch or effects, and SignalWire bills them at a premium rate. They come last, so if SignalWire doesn't offer one, the first five still play.
- Pick by number (one to seven) or by name: deep, jarvis or butler, pure, calm, crisp, natural, arthur.

## v4.27: an expressive Jarvis voice

- **The Jarvis-style voices (2 to 7) speak with expression** (`expressive.mjs`). Ultron's voice (1) stays a flat machine on purpose.
- **He hears your mood** from your words on every turn: stressed or upset, angry, excited, happy or neutral. The phone gives the bot your words, not your tone of voice. The call log notes the mood whenever it isn't neutral.
- **He answers in kind:**
  - Bad news (a loss, a failure, a block, an emergency) is **stern**: a beat before it, then slower, lower and firm.
  - Good news (profit, a win, all systems clear) is **upbeat**: quicker, brighter and louder. If you're excited or happy too, he's **brighter** still.
  - If you sound stressed, he's **warm**: softer, gentler and slower. That comes before the news, so compassion first.
  - If you sound angry, he's **calm**: slow and steady.
- **Every sentence is shaped:**
  - numbers, money and the key words are stressed;
  - a question lifts on its last word, and an exclamation gets extra energy;
  - there's a short beat after commas and a pause between sentences that fits the mood.
- The two natural (neural) voices take speed, volume and pauses only, because Amazon ignores pitch and emphasis for them.

## v4.27.1: Jarvis 4 is the bot's voice

- **Sample 4, Jarvis calm and measured, is the default voice** (the owner's pick). Everyone's saved voice moves to it once; a voice picked after that is kept.

## v4.28: Ultron's dialogue library (4,018 lines) and guest greetings

- **A dialogue library of 4,018 unique lines**, all original, in 35 categories under `dialogue/`. It covers:
  - greetings, good morning and evening, small talk and conversation starters;
  - humor, sarcasm, playful roasts, encouragement and motivation;
  - philosophy, science, the future of AI, strategy and problem-solving;
  - assistant replies, task completion, follow-up questions and clarification;
  - surprises and discoveries, success, mistakes and recovery, apologies and acknowledgments, frustration;
  - entertainment, gaming (with GTA and Vice City flavour), cybersecurity and brainstorming;
  - short acknowledgments, long-form answers and stories, topic transitions and goodbyes;
  - unusual questions, improvisation and spontaneous thoughts;
  - **308 signature lines**.
- **How he picks a line:**
  - by category, with weights;
  - matched to mood: warm when you are upset, calm when you are angry, upbeat when you are happy;
  - never repeated within a call, and not reused for the next 400 lines across calls;
  - sometimes with a follow-up question;
  - a category is read from disk only when first needed.
- **When the library is used:**
  - Remarks that used to get "I did not understand" now go to a matching category: "roast me", "what if...", "impress me", "tell me about yourself", "guess what".
  - Feelings come first: "I am so stressed today" gets compassion, not a profit report.
  - The old small-talk topics, greetings, acknowledgments, thanks and goodbyes draw from the library half the time, so he rarely sounds scripted.
  - With an AI key, the AI is given the same personality brief instead.
- **New packs** go in `dialogue/packs/` as JSON files, with no code change. A pack can add lines to a category or a whole new one (a humor pack, a tactical pack...).
- **Validation:** `node dialogue.mjs`, and a test, check every file. The checks:
  - at least 4,000 unique lines across all 35 categories;
  - no duplicates or near-duplicates, and no empty lines;
  - nothing the voice would read aloud as symbols, and nothing too long to speak;
  - valid triggers and moods;
  - no opening phrase overused within a category.
- **Guest greetings:** "Hey Ultron, I'm with <name>" or "<name> is here" gets that guest's own greeting, in both modes. Guests live in `dialogue/guests.json`, which is private and not mirrored.

## v4.29: Ultron v5: memory and reminders, his library in AI mode, a daily budget

- **Memory and reminders** (`memory.mjs`). Ultron remembers notes, and they survive restarts.
  - Say "remember that…", "remind me in 20 minutes to…", "remind me tomorrow at 9 to…", "what do you remember?", "forget the note about…" or "forget everything" (he asks you to confirm first).
  - Times are read in your time zone: "in half an hour", "tonight", "at 5 pm", "tomorrow evening".
  - A due reminder is pushed to your phone. If the push fails, he says it first on your next call.
  - "Remind me to sell everything" is saved as a reminder, never treated as an order.
  - Works in both modes: free mode understands these phrases itself, and the AI gets `remember`, `recall` and `forget` tools.
- **His 4,018 lines in AI mode.** A new `ultron_line` tool gives the AI a fresh joke, roast, quote, motivation line, fun fact or signature line from his library, never repeated in a call.
- **New knowledge.**
  - `duel_summary`: the DIP vs FCAT paper duel, with each trader's trades, wins, profit and who leads.
  - `paper_tests`: the brain's paper tests, and which ones held up on trades they had never seen.
  - Both also work in free mode: "how is the duel going?", "what have you tested?".
- **Mood-aware AI.** The AI is told when you sound stressed, angry, excited or happy, and due reminders reach it as notes to say first.
- **A daily AI budget** (`ULTRON_DAILY_USD`, default $1). Once today's spend reaches it, or the 300-request limit, Ultron says so once and answers from his own lines until midnight UTC. The dashboard shows today's spend, your notes and waiting reminders.
- **Better hearing.** Every listen step tells the phone's speech recognition to expect his names (Ultron, Jarvis), Decu, the bot's words, and your guests' names.
- Tool results that are plain sentences reach the AI as plain text instead of quoted text.


## v4.30: Solscan budget raised to 5,500 requests a day

- **Daily Solscan budget: 2,500 → 5,500 requests** (`SOLSCAN_MAX_PER_DAY`, new default `SOLSCAN_DEFAULT_PER_DAY` in `solscan.mjs`).
  - At 100 CU a request, that is 550K CU a day. A full 31-day month at the cap is 17.05M CU, inside the 20M CU plan with about 3M spare.
  - Checked against the Solscan account on 2026-12-23: 4.19M CU used and 15.81M left in the period ending 2027-01-06. The last 24 h used 2,229 requests (222,720 CU), 100% success, so the old cap was nearly always hit.
  - The schedule is unchanged: every 5 s while a coin is held or Helius is down, every 60 s otherwise. With the larger budget, the "budget low" slow-down starts much later in the day.
- A test checks the default, that a month at the default fits the plan, and that request 5,501 of the day is refused.
