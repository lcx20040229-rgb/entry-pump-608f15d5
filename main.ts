// Selective flow-surge paper bot for make.fun's pumpfun-replay/v2 harness.
// Deterministic: no network, no clock, no randomness; same batch stream
// always yields same orders (byte-identical action logs across runs).
//
// Post-mortem driven design: 2-slot fill latency makes momentum chasing
// negative; coins pumped by 1-2 bundled wallets are exit liquidity.
// Entries require broad organic buy flow; size stays small; a probe
// sleeve paced by a governor secures the >=20-coin round-trip guardrail.
// No pyramiding, no re-entry. Exits valued net of curve fees + impact.
// Final parameters chosen on the dev window over three variants
// (tighter probe, looser/larger main, smaller probe + earlier exits):
// all three lost more than this selective sizing; see README.

import {
  LAMPORTS_PER_SOL,
  runBot,
  type Batch,
  type BotState,
  type OrderInput,
} from './vendor/makefun-bot.ts';

const P = {
  windowSlots: 300,
  recentSlots: 100,
  mainMinBuyShare: 0.85,
  mainMinBuySol: 6,
  mainMinBuyers: 12,
  mainMinBuyCount: 14,
  mainMaxBuyerShare: 0.25,
  mainMinMomentum: 0.03,
  mainMaxMomentum: 0.18,
  mainMinNearHigh: 0.95,
  mainMinReserveSol: 4,
  mainMaxReserveSol: 25,
  mainMinAgeSlots: 60,
  mainMaxAgeSlots: 1500,
  mainSizeBpsOfReserve: 50,
  mainMinSizeSol: 0.025,
  mainMaxSizeSol: 0.10,
  mainSlippageBps: 300,
  probeSizeSol: 0.012,
  probeMinBuyShare: 0.75,
  probeMinBuySol: 2.5,
  probeMinBuyers: 6,
  probeMinReserveSol: 2.5,
  probeMaxMomentum: 0.2,
  probeMinMomentum: 0,
  probeSlippageBps: 500,
  probeMaxOpen: 2,
  breadthTarget: 26,
  expectedWindowSlots: 50_000,
  stopLoss: -0.05,
  takeProfit: 0.35,
  probeTakeProfit: 0.3,
  trailArm: 0.08,
  trailGiveback: 0.05,
  stagnationSlots: 300,
  probeStagnationSlots: 250,
  maxHoldSlots: 1800,
  probeMaxHoldSlots: 900,
  sellSlippageBps: 2000,
  feeBps: 125,
};

const SOL = Number(LAMPORTS_PER_SOL);

interface TradeRec { slot: number; isBuy: boolean; sol: number; user: string; price: number; }
interface CoinState { trades: TradeRec[]; createdSlot: number | null; }
interface HeldMeta { sleeve: 'main' | 'probe'; entrySlot: number; peakRatio: number; armed: boolean; }

const coins = new Map<string, CoinState>();
const attempted = new Set<string>();
const bought = new Set<string>();
const held = new Map<string, HeldMeta>();
const pendingMeta = new Map<string, HeldMeta>();
let firstSlot: number | null = null;

function coinState(mint: string): CoinState {
  let c = coins.get(mint);
  if (!c) { c = { trades: [], createdSlot: null }; coins.set(mint, c); }
  return c;
}

interface Flow {
  buySol: number; sellSol: number; buyCount: number; buyers: number;
  maxBuyerShare: number; recentBuySol: number; momentum: number; nearHigh: number;
}

function flowOf(c: CoinState, slot: number): Flow | null {
  const from = slot - P.windowSlots;
  const recentFrom = slot - P.recentSlots;
  let buySol = 0, sellSol = 0, buyCount = 0, recentBuySol = 0;
  const perBuyer = new Map<string, number>();
  let firstPrice = 0, lastPrice = 0, highPrice = 0, seen = 0;
  for (const t of c.trades) {
    if (t.slot < from) continue;
    seen++;
    if (firstPrice === 0) firstPrice = t.price;
    lastPrice = t.price;
    if (t.price > highPrice) highPrice = t.price;
    if (t.isBuy) {
      buySol += t.sol; buyCount++;
      perBuyer.set(t.user, (perBuyer.get(t.user) ?? 0) + t.sol);
      if (t.slot >= recentFrom) recentBuySol += t.sol;
    } else sellSol += t.sol;
  }
  if (!seen || !firstPrice || !lastPrice) return null;
  let maxBuyer = 0;
  for (const v of perBuyer.values()) if (v > maxBuyer) maxBuyer = v;
  return {
    buySol, sellSol, buyCount, buyers: perBuyer.size,
    maxBuyerShare: buySol > 0 ? maxBuyer / buySol : 1,
    recentBuySol, momentum: lastPrice / firstPrice - 1,
    nearHigh: highPrice > 0 ? lastPrice / highPrice : 0,
  };
}

function exitValueSol(state: BotState, mint: string): number | null {
  const pos = state.positions.get(mint);
  const curve = state.curves.get(mint);
  if (!pos || !curve) return null;
  const vq = Number(curve.virtual_quote_reserves) / SOL;
  const vt = Number(curve.virtual_token_reserves);
  const tokens = Number(pos.token_amount);
  if (vq <= 0 || vt <= 0 || tokens <= 0) return null;
  return (vq * tokens) / (vt + tokens) * (1 - P.feeBps / 10_000);
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    if (firstSlot === null) firstSlot = slot;
    const caps = state.hello.caps;
    const orders: OrderInput[] = [];
    const traded: string[] = [];
    const seenBatch = new Set<string>();
    for (const e of batch.events) {
      const c = coinState(e.mint);
      if (e.event === 'CreateEvent') c.createdSlot = e.slot;
      else if (e.event === 'TradeEvent') {
        const vt = Number(e.virtual_token_reserves);
        const vq = Number(e.virtual_quote_reserves);
        c.trades.push({ slot: e.slot, isBuy: e.is_buy, sol: Number(e.sol_amount) / SOL, user: e.user, price: vt > 0 ? vq / vt : 0 });
        const from = slot - P.windowSlots;
        let drop = 0;
        while (drop < c.trades.length && c.trades[drop].slot < from) drop++;
        if (drop > 1) c.trades.splice(0, drop - 1);
        if (!seenBatch.has(e.mint)) { seenBatch.add(e.mint); traded.push(e.mint); }
      }
    }
    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled') {
        bought.add(f.mint);
        const m = pendingMeta.get(f.mint);
        if (m) { m.entrySlot = f.slot; held.set(f.mint, m); pendingMeta.delete(f.mint); }
      } else if (f.side === 'buy') pendingMeta.delete(f.mint);
      else if (f.side === 'sell' && f.status === 'filled') held.delete(f.mint);
    }
    for (const mint of [...held.keys()]) if (!state.positions.has(mint)) held.delete(mint);

    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();
    const selling = new Set<string>();
    for (const [mint, meta] of held) {
      if (orders.length >= caps.max_orders_per_batch) break;
      const pos = state.positions.get(mint);
      if (!pos) continue;
      let sellPending = false;
      for (const p of state.pending.values()) if (p.order.side === 'sell' && p.order.mint === mint) sellPending = true;
      if (sellPending) continue;
      const value = exitValueSol(state, mint);
      if (value === null) continue;
      const cost = Number(pos.cost_lamports) / SOL;
      if (cost <= 0) continue;
      const ratio = value / cost;
      if (ratio > meta.peakRatio) meta.peakRatio = ratio;
      if (ratio - 1 >= P.trailArm) meta.armed = true;
      const age = slot - meta.entrySlot;
      const tp = meta.sleeve === 'probe' ? P.probeTakeProfit : P.takeProfit;
      const stag = meta.sleeve === 'probe' ? P.probeStagnationSlots : P.stagnationSlots;
      const maxHold = meta.sleeve === 'probe' ? P.probeMaxHoldSlots : P.maxHoldSlots;
      const shouldSell = ratio - 1 <= P.stopLoss || ratio - 1 >= tp ||
        (meta.armed && ratio <= meta.peakRatio * (1 - P.trailGiveback)) ||
        (!meta.armed && age >= stag) || age >= maxHold;
      if (!shouldSell) continue;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: P.sellSlippageBps });
      selling.add(mint); free -= tx;
    }

    let slotsFree = caps.max_open_positions - state.committedPositionCount() + selling.size;
    if (slotsFree <= 0 || orders.length >= caps.max_orders_per_batch) return orders;

    interface Cand { mint: string; sleeve: 'main' | 'probe'; sizeSol: number; score: number; }
    const mains: Cand[] = [], probes: Cand[] = [];
    const elapsed = Math.max(0, slot - (firstSlot ?? slot));
    const pace = Math.min(P.breadthTarget, (elapsed / P.expectedWindowSlots) * P.breadthTarget);
    const behindPace = bought.size + pendingMeta.size < pace;
    let probesOpen = 0;
    for (const m of held.values()) if (m.sleeve === 'probe') probesOpen++;
    for (const m of pendingMeta.values()) if (m.sleeve === 'probe') probesOpen++;

    for (const mint of traded) {
      if (attempted.has(mint) || state.positions.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const reserveSol = Number(curve.real_quote_reserves) / SOL;
      const c = coins.get(mint); if (!c) continue;
      const flow = flowOf(c, slot); if (!flow) continue;
      const total = flow.buySol + flow.sellSol; if (total <= 0) continue;
      const buyShare = flow.buySol / total;
      const age = c.createdSlot === null ? null : slot - c.createdSlot;
      const mainOk = buyShare >= P.mainMinBuyShare && flow.buySol >= P.mainMinBuySol &&
        flow.buyers >= P.mainMinBuyers && flow.buyCount >= P.mainMinBuyCount &&
        flow.maxBuyerShare <= P.mainMaxBuyerShare &&
        flow.momentum >= P.mainMinMomentum && flow.momentum <= P.mainMaxMomentum &&
        flow.nearHigh >= P.mainMinNearHigh && flow.recentBuySol >= 0.35 * flow.buySol &&
        reserveSol >= P.mainMinReserveSol && reserveSol <= P.mainMaxReserveSol &&
        age !== null && age >= P.mainMinAgeSlots && age <= P.mainMaxAgeSlots;
      if (mainOk) {
        const size = Math.min(P.mainMaxSizeSol, Math.max(P.mainMinSizeSol, reserveSol * P.mainSizeBpsOfReserve / 10_000));
        mains.push({ mint, sleeve: 'main', sizeSol: size, score: flow.buySol * buyShare * flow.buyers });
        continue;
      }
      if (!behindPace || probesOpen >= P.probeMaxOpen) continue;
      const frac = elapsed / P.expectedWindowSlots;
      const relax = frac >= 0.75 ? 2 : frac >= 0.5 ? 1 : 0;
      const probeOk = buyShare >= P.probeMinBuyShare - 0.1 * relax &&
        flow.buySol >= P.probeMinBuySol - 0.75 * relax &&
        flow.buyers >= P.probeMinBuyers - 2 * relax &&
        flow.momentum >= P.probeMinMomentum - 0.05 * relax &&
        flow.momentum <= P.probeMaxMomentum + 0.1 * relax &&
        reserveSol >= P.probeMinReserveSol - 0.5 * relax;
      if (probeOk) probes.push({ mint, sleeve: 'probe', sizeSol: P.probeSizeSol, score: flow.buySol * buyShare });
    }
    const byScore = (a: Cand, b: Cand) => b.score - a.score || (a.mint < b.mint ? -1 : 1);
    mains.sort(byScore); probes.sort(byScore);
    for (const cand of [...mains, ...probes]) {
      if (slotsFree <= 0 || orders.length >= caps.max_orders_per_batch) break;
      if (cand.sleeve === 'probe' && probesOpen >= P.probeMaxOpen) continue;
      const cap = state.maxBuyLamports(cand.mint);
      let size = BigInt(Math.round(cand.sizeSol * SOL));
      if (size > cap) size = cap;
      if (size < BigInt(Math.round(0.011 * SOL))) continue;
      if (free < size + tx) continue;
      orders.push({ side: 'buy', mint: cand.mint, quote_lamports: size, max_slippage_bps: cand.sleeve === 'main' ? P.mainSlippageBps : P.probeSlippageBps });
      attempted.add(cand.mint);
      pendingMeta.set(cand.mint, { sleeve: cand.sleeve, entrySlot: slot, peakRatio: 1, armed: false });
      if (cand.sleeve === 'probe') probesOpen++;
      free -= size + tx; slotsFree--;
    }
    return orders;
  },
});
