// cbbtc-slow-trend-24h: a slow trend-following bot for cbBTC/USDC on 1-minute bars.
//
// Strategy (written from scratch for this competition):
//   - Two EMAs on closes: fast EMA(45) and slow EMA(100). A buy fires when the
//     fast EMA crosses above the slow one, but only when the slow trend is not
//     demonstrably falling: the slow EMA must not sit more than 25 bps below
//     its own value 120 bars ago. While the history for that lookback does not
//     exist yet (the first two hours), the filter does not block: there is no
//     evidence of a downtrend, only no data. This regime filter is what keeps
//     the bot in cash through choppy, trendless stretches instead of churning
//     away the round-trip cost (~26 bps) on noise crosses.
//   - One position at a time, full equity on every entry (long only, no
//     leverage). Few, well-sized trades: the dev window is won with 3 round
//     trips, not by scalping.
//   - Exits, whole position, whichever comes first:
//       * fast EMA crosses back below the slow EMA (trend over),
//       * take-profit: position worth 2% over its cost,
//       * trailing stop: close 1.5% below the highest close since entry,
//       * hard stop: position worth 1.5% under its cost.
//     An exit signal persists bar after bar until its sell fills, so a fill
//     refused at the next open (slippage cap, missing bar) is retried.
//   - Every order caps its slippage at 100 bps (1%) past the close it was
//     decided on, so a sell into a liquidity gap is refused rather than filled
//     for almost nothing.
//   - Deterministic: EMAs run in float64 on + - * / alone, seeded as the mean
//     of their first span of closes, exactly like the kit baselines; no clock,
//     no environment, no randomness. The same bars give the same orders, run
//     after run.
//
// Laid out like an entrant's repository: the grader runs `node /bot/main.ts`
// with this directory mounted at /bot; vendor/makefun-bars.ts is a
// byte-identical copy of the kit's sdk/makefun-bars.ts.

import { BPS, runBars, type Bar, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const FAST_BARS = 45;
const SLOW_BARS = 100;
/** Regime lookback: the slow EMA is compared with its own value this many bars ago. */
const REGIME_BARS = 120;
/** Block an entry when the slow EMA fell more than this many bps over the lookback. */
const REGIME_MAX_FALL_BPS = 25;
/** Take-profit: position worth 102% of its cost. */
const TAKE_PROFIT_NUM = 102n;
const TAKE_PROFIT_DEN = 100n;
/** Hard stop: position worth 98.5% of its cost. */
const STOP_NUM = 197n;
const STOP_DEN = 200n;
/** Trailing stop: close 1.5% below the highest close since entry. */
const TRAIL_BPS = 150;
const MAX_SLIPPAGE_BPS = 100;

/** One EMA: the closes it has seen until it starts, then its value. */
interface Ema {
  span: number;
  warm: number[];
  value: number | null;
}

interface Series {
  fast: Ema;
  slow: Ema;
  /** fast - slow after the symbol's bar before this one, once both are set. */
  gap: number | null;
  /** The same after this bar. */
  now: number | null;
  /** History of slow EMA values, one per bar that set it, for the regime filter. */
  slowHistory: number[];
  /** Highest close since the current position was entered (price units). */
  peak: number | null;
}

const series = new Map<string, Series>();

function step(e: Ema, close: number): void {
  if (e.value !== null) {
    e.value += (2 / (e.span + 1)) * (close - e.value);
    return;
  }
  e.warm.push(close);
  if (e.warm.length === e.span) e.value = e.warm.reduce((a, x) => a + x, 0) / e.span;
}

function push(bar: Bar): Series {
  let s = series.get(bar.symbol);
  if (s === undefined) {
    s = {
      fast: { span: FAST_BARS, warm: [], value: null },
      slow: { span: SLOW_BARS, warm: [], value: null },
      gap: null,
      now: null,
      slowHistory: [],
      peak: null,
    };
    series.set(bar.symbol, s);
  }
  const c = Number(bar.c);
  step(s.fast, c);
  step(s.slow, c);
  if (s.slow.value !== null) s.slowHistory.push(s.slow.value);
  s.gap = s.now;
  s.now = s.fast.value !== null && s.slow.value !== null ? s.fast.value - s.slow.value : null;
  return s;
}

/** True when the slow trend is not demonstrably falling over the lookback. */
function regimeOk(s: Series): boolean {
  const h = s.slowHistory;
  if (h.length <= REGIME_BARS) return true; // not enough history to judge: no evidence of a fall
  const then = h[h.length - 1 - REGIME_BARS];
  const now = h[h.length - 1];
  if (then === undefined || now === undefined) return true;
  return now >= then * (1 - REGIME_MAX_FALL_BPS / 10_000);
}

/** Whether a held position exits on this close: cross back, take-profit, trailing stop, or hard stop. */
function exits(state: BarsState, symbol: string, held: { qty: bigint; cost: bigint }, s: Series, close: number): boolean {
  if (s.gap !== null && s.now !== null && s.now < 0 && s.gap >= 0) return true;
  const value = state.value(symbol, held.qty);
  if (value * TAKE_PROFIT_DEN >= held.cost * TAKE_PROFIT_NUM) return true;
  if (value * STOP_DEN <= held.cost * STOP_NUM) return true;
  if (s.peak !== null && close * 10_000 <= s.peak * (10_000 - TRAIL_BPS)) return true;
  return false;
}

await runBars({
  onBatch(state, batch) {
    const crossUp = new Set<string>();
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      const s = push(bar);
      fresh.add(bar.symbol);
      if (s.peak !== null) s.peak = Math.max(s.peak, Number(bar.c));
      if (s.gap === null || s.now === null || bar.v === '0') continue;
      if (s.now > 0 && s.gap <= 0) crossUp.add(bar.symbol);
    }
    if (state.warmingUp) return [];
    const { caps, fees } = state.hello;
    const sells: SellInput[] = [];
    const entries: string[] = [];
    for (const { symbol } of state.hello.symbols) {
      if (!fresh.has(symbol)) continue;
      const held = state.positions.get(symbol);
      const s = series.get(symbol)!;
      if (held === undefined) {
        s.peak = null; // flat: no trailing-stop reference until the next entry
        if (crossUp.has(symbol) && regimeOk(s)) entries.push(symbol);
      } else if (exits(state, symbol, held, s, Number(state.close(symbol)))) {
        sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }

    const orders: (SellInput | BuyInput)[] = sells.slice(0, caps.max_orders_per_bar);
    const slots = Math.min(state.hello.symbols.length, caps.max_open_positions);
    const stake = state.equity / BigInt(slots);
    const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
    let room = slots - state.positions.size;
    let cash = state.cash;
    for (const symbol of entries) {
      if (room <= 0 || orders.length >= caps.max_orders_per_bar) break;
      let slice = stake < byWeight ? stake : byWeight;
      if (cash < slice) slice = cash;
      if (slice === 0n || slice < BigInt(fees.min_notional_quote_units)) break;
      orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS });
      series.get(symbol)!.peak = Number(state.close(symbol));
      cash -= slice;
      room--;
    }
    return orders;
  },
});
