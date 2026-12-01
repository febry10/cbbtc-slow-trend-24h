# cbbtc-slow-trend-24h

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/febry10/cbbtc-slow-trend-24h/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/febry10/cbbtc-slow-trend-24h/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A slow trend-following bot for the [make.fun](https://make.fun/bounty/btc-race-24h-20261201-1800) bounty
**"Race a BTC trading bot live for 24 hours"**
(`btc-race-24h-20261201-1800`): it trades Coinbase Wrapped BTC (cbBTC)
against USDC on 1-minute on-chain bars from the Orca Whirlpool, starting
with $1,000 of paper money, long only.

## Strategy

Few, well-sized trades beat churn: a full-size round trip costs about
26 bps in fees, slippage and price impact, so the bot only trades when the
slow trend is with it.

- **Entry** — EMA(45) crosses above EMA(100), but only when the slow trend
  is not demonstrably falling: EMA(100) must not sit more than 25 bps below
  its own value 120 bars ago. While that history does not exist yet (the
  first two hours), the filter does not block — there is no evidence of a
  downtrend, only no data. This regime filter is what keeps the bot in cash
  through choppy, trendless stretches instead of paying the round-trip cost
  on noise crosses.
- **Size** — one position at a time, full equity on every entry.
- **Exit** (whole position, whichever comes first):
  - EMA(45) crosses back below EMA(100) — the trend is over;
  - take-profit at +2% over cost;
  - trailing stop 1.5% below the highest close since entry;
  - hard stop at −1.5% under cost.
  - An exit signal persists bar after bar until its sell fills, so a fill
    refused at the next open (slippage cap, missing bar) is retried.
- **Slippage cap** — every order caps slippage at 100 bps past the close it
  was decided on, so a sell into a liquidity gap is refused rather than
  filled for almost nothing.

Deterministic: EMAs run in float64 on `+ - * /` alone, seeded as the mean
of their first span of closes; no clock, no environment, no randomness.
The same bars give the same orders, run after run.

## Dev-window result (kit `grade-local`, process driver)

| Metric | Value |
|---|---|
| Net PnL | **+$36.02** |
| Return | +3.60% |
| Trades | 6 (3 round trips, all profitable) |
| Max drawdown | 0.88% |
| Sharpe (per bar) | 0.051 |
| Fees paid | $2.45 |
| Net PnL at 2× fees | +$33.55 |

For comparison, the dev leaderboard's #1 entry scored +$32.20 with 2 trades.
The bot makes nothing in the choppy second half of the dev window — it
stays in cash there, by design. A parameter sweep over nearby settings
(fast 30–60, slow 100–120, trail 100–200 bps, take-profit 2.0–3.0%) lands
on a broad plateau around +$32–$36, so the result is not a knife-edge fit
to one parameter set; sub-window checks (first/second half of the dev
window) show the edge comes from trending stretches and the filter
protects the flat ones.

## Layout

- `main.ts` — the bot (Node 22, TypeScript with erasable syntax only).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's
  `sdk/makefun-bars.ts` shim, as the rules allow.

## License

MIT — see `LICENSE`.
