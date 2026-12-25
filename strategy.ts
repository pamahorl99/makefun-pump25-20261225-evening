// Young broad-demand sniper for pump.fun bonding-curve replay.
// Idea: most launches die; the ones with many distinct early buyers, net inflow
// still arriving, a modest (not already parabolic) run-up and no creator dump
// have follow-through for a few dozen slots. Buy those small, take profit in
// two stages, cut fast, never marry a coin. Guardrail probes guarantee the
// 20-coin / 0.01 SOL round-trip minimum if the main filter is too picky.
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  minAge: number; maxAge: number; // slots since create
  stake: number; // lamports target per coin
  minReal: number; maxReal: number; // lamports real quote reserve window
  minBuyers: number; minTrades: number;
  minFlow: number; // net lamports in recent window
  flowWindow: number; minRecentBuyers: number;
  maxSellRatioBps: number; maxRunupBps: number; minRunupBps: number;
  maxDevBuy: number;
  tp1Bps: number; tp1PartBps: number; tpBps: number; slBps: number;
  trailArmBps: number; trailBps: number; maxHold: number;
  probeAfterSlots: number; probeTarget: number;
}
export const DEFAULT_PARAMS: Params = {
  minAge: 1, maxAge: 3,
  stake: 200_000_000,
  minReal: 1_500_000_000, maxReal: 60_000_000_000,
  minBuyers: 12, minTrades: 12,
  minFlow: 100_000_000, flowWindow: 25, minRecentBuyers: 4,
  maxSellRatioBps: 5000, maxRunupBps: 26000, minRunupBps: 10500,
  maxDevBuy: 3_000_000_000,
  tp1Bps: 7000, tp1PartBps: 3000, tpBps: 11000, slBps: 2200,
  trailArmBps: 4000, trailBps: 1200, maxHold: 140,
  probeAfterSlots: 9000, probeTarget: 28,
};

interface Tick { slot: number; net: bigint; buyer: string | null }
interface Coin {
  mint: string; created: number; creator: string;
  vq0: bigint; vt0: bigint;
  buyers: Set<string>; trades: number;
  bought: bigint; sold: bigint; devBuy: bigint; devSold: boolean;
  ticks: Tick[]; entered: boolean; probe: boolean;
  entrySlot: number; bestBps: number; tp1Done: boolean; sellSent: boolean;
  lastTradeSlot: number;
}

export function createStrategy(P: Params) {
  const coins = new Map<string, Coin>();
  let firstSlot = -1;
  let roundTrips = 0;
  const counted = new Set<string>();

  function flow(c: Coin, slot: number) {
    let net = 0n; const buyers = new Set<string>();
    for (const t of c.ticks) {
      if (slot - t.slot > P.flowWindow) continue;
      net += t.net; if (t.buyer) buyers.add(t.buyer);
    }
    return { net, buyers: buyers.size };
  }
  // Estimated sell proceeds (lamports) for the whole holding at current curve.
  function value(state: BotState, mint: string): bigint {
    const pos = state.positions.get(mint); const curve = state.curves.get(mint);
    if (!pos || !curve || curve.virtual_token_reserves === 0n) return 0n;
    const gross = (pos.token_amount * curve.virtual_quote_reserves) /
      (curve.virtual_token_reserves + pos.token_amount);
    return (gross * 9875n) / 10000n; // ~1.25% curve fees
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = state.slot;
      if (firstSlot < 0) firstSlot = slot;
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;

      for (const f of batch.fills) {
        if (f.side === 'sell' && f.status === 'filled' && !counted.has(f.mint)) {
          // count a mint once it has a filled sell (buy filled earlier)
          counted.add(f.mint); roundTrips++;
        }
      }
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          if (!coins.has(e.mint)) coins.set(e.mint, {
            mint: e.mint, created: e.slot, creator: e.creator,
            vq0: BigInt(e.virtual_quote_reserves), vt0: BigInt(e.virtual_token_reserves),
            buyers: new Set(), trades: 0, bought: 0n, sold: 0n, devBuy: 0n,
            devSold: false, ticks: [], entered: false, probe: false,
            entrySlot: -1, bestBps: 0, tp1Done: false, sellSent: false, lastTradeSlot: e.slot,
          });
        } else if (e.event === 'TradeEvent') {
          let c = coins.get(e.mint);
          if (!c) { // first seen via trade: age unknown, treat as old-ish
            c = { mint: e.mint, created: e.slot - 100000, creator: e.creator,
              vq0: BigInt(e.virtual_quote_reserves), vt0: BigInt(e.virtual_token_reserves),
              buyers: new Set(), trades: 0, bought: 0n, sold: 0n, devBuy: 0n,
              devSold: false, ticks: [], entered: false, probe: false,
              entrySlot: -1, bestBps: 0, tp1Done: false, sellSent: false, lastTradeSlot: e.slot };
            coins.set(e.mint, c);
          }
          const amt = BigInt(e.quote_amount);
          c.trades++; c.lastTradeSlot = e.slot;
          if (e.is_buy) {
            c.bought += amt; c.buyers.add(e.user);
            if (e.user === c.creator) c.devBuy += amt;
            c.ticks.push({ slot: e.slot, net: amt, buyer: e.user });
          } else {
            c.sold += amt;
            if (e.user === c.creator) c.devSold = true;
            c.ticks.push({ slot: e.slot, net: -amt, buyer: null });
          }
          if (c.ticks.length > 400) c.ticks.splice(0, c.ticks.length - 400);
        }
      }

      // ---- exits first
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        const c = coins.get(mint); if (!c || c.sellSent) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const val = value(state, mint);
        const cost = pos.cost_lamports;
        if (cost === 0n) continue;
        const pnlBps = Number(((val - cost) * 10000n) / cost);
        if (pnlBps > c.bestBps) c.bestBps = pnlBps;
        const held = c.entrySlot >= 0 ? slot - c.entrySlot : 0;
        const fl = flow(c, slot);
        let sellAll = false; let sellPart = 0n;
        if (c.probe) { if (held >= 6 || pnlBps >= 800 || pnlBps <= -1200) sellAll = true; }
        else if (pnlBps >= P.tpBps) sellAll = true;
        else if (!c.tp1Done && pnlBps >= P.tp1Bps) {
          sellPart = (pos.token_amount * BigInt(P.tp1PartBps)) / 10000n; c.tp1Done = true;
        }
        else if (pnlBps <= -(c.tp1Done ? 300 : P.slBps)) sellAll = true;
        else if (c.bestBps >= P.trailArmBps && pnlBps <= c.bestBps - P.trailBps) sellAll = true;
        else if (c.devSold && pnlBps < 2000) sellAll = true;
        else if (held >= P.maxHold) sellAll = true;
        else if (held >= 60 && fl.net < 0n && pnlBps < 500) sellAll = true;
        else if (slot - c.lastTradeSlot >= 90 && held >= 30) sellAll = true;
        if (sellAll) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 3000 });
          c.sellSent = true;
        } else if (sellPart > 0n) {
          orders.push({ side: 'sell', mint, token_amount: sellPart, max_slippage_bps: 2500 });
        }
      }

      // ---- entries: rank candidates by breadth * flow, best first
      const open = state.committedPositionCount();
      const slotsLeftForProbes = slot - firstSlot >= P.probeAfterSlots;
      const needProbes = slotsLeftForProbes && roundTrips + open < P.probeTarget;
      if (open < state.hello.caps.max_open_positions && orders.length < cap) {
        type Cand = { c: Coin; score: number; probe: boolean };
        const cands: Cand[] = [];
        for (const c of coins.values()) {
          if (c.entered || state.positions.has(c.mint)) continue;
          const age = slot - c.created;
          const curve = state.curves.get(c.mint);
          if (!curve || curve.complete) continue;
          const real = curve.real_quote_reserves;
          if (real < BigInt(P.minReal) || real > BigInt(P.maxReal)) continue;
          if (c.devSold || c.devBuy > BigInt(P.maxDevBuy)) continue;
          if (c.bought > 0n && c.sold * 10000n > c.bought * BigInt(P.maxSellRatioBps)) continue;
          const runup = c.vq0 > 0n && curve.virtual_token_reserves > 0n
            ? Number((curve.virtual_quote_reserves * c.vt0 * 10000n) / (curve.virtual_token_reserves * c.vq0)) : 10000;
          const fl = flow(c, slot);
          const main = age >= P.minAge && age <= P.maxAge &&
            c.buyers.size >= P.minBuyers && c.trades >= P.minTrades &&
            fl.net >= BigInt(P.minFlow) && fl.buyers >= P.minRecentBuyers &&
            runup >= P.minRunupBps && runup <= P.maxRunupBps;
          const probe = !main && needProbes && age >= 1 && age <= 600 &&
            c.buyers.size >= 4 && fl.net > 0n && runup <= 30000;
          if (!main && !probe) continue;
          const score = c.buyers.size * 1e9 + Number(fl.net) / 1e3 + (main ? 1e12 : 0);
          cands.push({ c, score, probe });
        }
        cands.sort((a, b) => b.score - a.score);
        let free = state.freeCashLamports();
        let slots = state.hello.caps.max_open_positions - open;
        for (const { c, probe } of cands) {
          if (slots <= 0 || orders.length >= cap) break;
          const maxBuy = state.maxBuyLamports(c.mint);
          const want = BigInt(probe ? 12_000_000 : P.stake);
          const amount = want < maxBuy ? want : maxBuy;
          if (amount < 10_000_000n) continue; // guardrail round-trip floor
          if (free < amount + state.txFeeLamports() * 2n) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: 1800 });
          c.entered = true; c.probe = probe; c.entrySlot = slot;
          free -= amount + state.txFeeLamports(); slots--;
        }
      }
      // prune dead coins occasionally to bound memory
      if (coins.size > 6000) {
        for (const [mint, c] of coins) {
          if (!c.entered && slot - c.created > 3000) coins.delete(mint);
          if (coins.size <= 4000) break;
        }
      }
      return orders;
    },
  };
}
