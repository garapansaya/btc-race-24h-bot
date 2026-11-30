// Dip-and-ignition rider for the make.fun btc-race-24h bounty.
//
// Long-only cbBTC bot on 1-minute bars. It stays in cash most of the time and
// only steps in on two high-conviction shapes, because a full-size round trip
// costs roughly 26-40 bps in fee + slippage + pool impact, so it must catch
// moves much bigger than that:
//
//   1. Dip buy: price fell more than 0.5% over the last 30 minutes but the
//      last 5 minutes stopped falling (the drop is stabilising). Sharp drops
//      in this market tend to bounce back part of the way.
//   2. Ignition ride: price jumped more than 0.22% over the last 5 minutes.
//      The window's big moves arrive as sudden vertical jumps; entering on
//      the first minutes of one catches the continuation.
//
// Exits are unified: sell half at +1.0% from entry, sell everything at
// +2.0%, on a 0.5% trailing stop from the best close since entry, on a
// 1.2% hard stop, or after 90 minutes, whichever comes first. The entry
// price is the price the buy actually filled at (the next bar's open, read
// from batch.fills), not the signal close: a buy decided on bar k fills at
// bar k+1's open, moved by slippage and pool impact, so anchoring exits at
// the signal close would measure gains from a price the bot never got.
// After an exit the bot waits 20 minutes before it may enter again, so one
// choppy stretch cannot trigger a string of losing re-entries.
//
// Sizing is impact-aware: never more than 60% of equity on a dip entry or
// 100% on an ignition entry, and never more than 0.16% of the pool's latest
// close depth, so a fill's own price impact stays bounded.
//
// The bot is fully deterministic: no clock, no environment, no randomness.
// Every decision is a pure function of the bars received so far.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const PRICE_SCALE = 1e5; // prices arrive at price_scale 5: raw / 1e5 = USDC
const MICRO = 1e6; // quote amounts are micro-USDC
const MAX_SLIPPAGE_BPS = 200;
const MIN_TRADE_USD = 100;

// Entry thresholds (fractions, not bps).
const DIP_WINDOW = 30; // minutes over which the dip is measured
const DIP_THRESHOLD = 0.005; // 30-min return below -0.5%
const STAB_WINDOW = 5; // minutes over which the drop must have stopped
const IGNITION_WINDOW = 5; // minutes over which the jump is measured
const IGNITION_THRESHOLD = 0.0022; // 5-min return above +0.22%
const DIP_FRACTION = 0.6; // share of equity risked on a dip entry
const IGNITION_FRACTION = 1.0; // share of equity risked on an ignition entry
const IMPACT_CAP = 0.0016; // size at most 0.16% of the pool depth

// Exit rules.
const TAKE_PROFIT_HALF = 0.01; // sell half the position at +1.0%
const TAKE_PROFIT_FULL = 0.02; // sell everything at +2.0%
const TRAIL = 0.005; // trailing stop: 0.5% below the best close since entry
const HARD_STOP = 0.012; // hard stop: 1.2% below the entry price
const MAX_HOLD_BARS = 90; // time stop, in minutes
const COOLDOWN_BARS = 20; // minutes to wait after an exit before re-entering
const WARMUP_BARS = 121; // closes needed before the first decision

const closes: number[] = [];
let entryPrice = 0; // price the current position actually filled at
let bestSinceEntry = 0; // highest close since entry
let entrySeq = 0; // seq of the batch that opened the position
let soldHalf = false; // whether the +1% half sale already fired
let pendingEntryFill = false; // a buy is out and its fill has not been seen yet
let coolUntilSeq = -1; // no entries before this seq

function closeAtBack(n: number): number {
  return closes[closes.length - 1 - n];
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    if (state.warmingUp) return [];
    const bar = state.latest.get(SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c) / PRICE_SCALE;
    closes.push(close);

    const pos = state.positions.get(SYMBOL);
    const qty = pos === undefined ? 0n : pos.qty;
    const hasPosition = qty > 0n;

    // Anchor the entry at the price the buy actually got. A buy decided on
    // bar k fills at bar k+1's open, so the fill lands in this batch, with
    // the position already showing in state. The bot sends no client_id, so
    // match the fill by the one outstanding buy: at most one buy is ever
    // pending, and only while a position was just opened. Until the fill
    // arrives the signal close stays as a provisional anchor.
    if (pendingEntryFill) {
      for (const fill of batch.fills) {
        if (fill.symbol !== SYMBOL || fill.side !== 'buy') continue;
        pendingEntryFill = false;
        if (fill.status === 'filled' && hasPosition) {
          entryPrice = Number(fill.price) / PRICE_SCALE;
          bestSinceEntry = entryPrice;
        }
        break;
      }
    }

    // Reconcile bookkeeping with the real account: if the position is gone
    // (a fill was rejected, or the window flattened it), forget the entry.
    if (!hasPosition) {
      entryPrice = 0;
      bestSinceEntry = 0;
      soldHalf = false;
      pendingEntryFill = false;
    } else if (entryPrice === 0) {
      // A position exists but we never recorded its entry (should not
      // happen); anchor the exit rules at the current close.
      entryPrice = close;
      bestSinceEntry = close;
      entrySeq = state.seq;
      pendingEntryFill = false;
    }

    if (closes.length < WARMUP_BARS) return [];

    if (!hasPosition) {
      if (state.seq < coolUntilSeq) return [];
      const r30 = close / closeAtBack(DIP_WINDOW) - 1;
      const r5 = close / closeAtBack(STAB_WINDOW) - 1;
      const dip = r30 < -DIP_THRESHOLD && r5 > 0;
      const ignition = r5 > IGNITION_THRESHOLD;
      if (!dip && !ignition) return [];

      const fraction = dip && !ignition ? DIP_FRACTION : IGNITION_FRACTION;
      const equityUsd = Number(state.equity) / MICRO;
      const cashUsd = Number(state.cash) / MICRO;
      const depth = state.depthAt(SYMBOL);
      const depthUsd = depth === null ? 0 : Number(depth[0]) / MICRO;
      const sizeUsd = Math.min(
        fraction * equityUsd,
        IMPACT_CAP * depthUsd,
        cashUsd,
      );
      if (sizeUsd < MIN_TRADE_USD) return [];
      const notional = BigInt(Math.floor(sizeUsd * MICRO));
      if (notional <= 0n) return [];
      // Provisional anchor at the signal close; re-anchored from the fill
      // price when the buy's fill arrives in the next batch.
      entryPrice = close;
      bestSinceEntry = close;
      entrySeq = state.seq;
      soldHalf = false;
      pendingEntryFill = true;
      return [
        {
          side: 'buy',
          symbol: SYMBOL,
          notional_quote_units: notional,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }

    // In a position: maintain the trailing stop and check the exits.
    if (close > bestSinceEntry) bestSinceEntry = close;
    const heldBars = state.seq - entrySeq;
    const gain = close / entryPrice - 1;

    if (gain >= TAKE_PROFIT_FULL) {
      coolUntilSeq = state.seq + COOLDOWN_BARS;
      return [
        {
          side: 'sell',
          symbol: SYMBOL,
          qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }
    if (close < bestSinceEntry * (1 - TRAIL)) {
      coolUntilSeq = state.seq + COOLDOWN_BARS;
      return [
        {
          side: 'sell',
          symbol: SYMBOL,
          qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }
    if (close < entryPrice * (1 - HARD_STOP)) {
      coolUntilSeq = state.seq + COOLDOWN_BARS;
      return [
        {
          side: 'sell',
          symbol: SYMBOL,
          qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }
    if (heldBars >= MAX_HOLD_BARS) {
      coolUntilSeq = state.seq + COOLDOWN_BARS;
      return [
        {
          side: 'sell',
          symbol: SYMBOL,
          qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }
    if (!soldHalf && gain >= TAKE_PROFIT_HALF) {
      soldHalf = true;
      const half = qty / 2n;
      if (half > 0n) {
        return [
          {
            side: 'sell',
            symbol: SYMBOL,
            qty: half,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          },
        ];
      }
    }
    return [];
  },
});
