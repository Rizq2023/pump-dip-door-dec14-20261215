// Pullback pump.fun replay bot: one entry per mint, laddered exits.
// Chasing fresh inflow bought the local top in every dev variant we
// measured, so this bot does the opposite: it waits for a curve that
// already proved demand (a real lift from first sight), pulled back
// hard from its peak, and shows buy flow returning into the dip.
// Bank half into the first bounce, leave through the door when the
// bounce stalls, time runs out, or the stop breaks. No re-entry:
// a mint touched once is never bought again.
import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';

const P = {
  sizeSol: 0.4,       // paper SOL per fresh entry
  minReal: 15,         // real SOL reserve floor: curve must have substance
  maxReal: 50,        // real SOL reserve ceiling: avoid late, crowded curves
  minBuys: 30,         // distinct buy events seen before we trust the flow
  velocity: 1.5,      // buy SOL inside the window required to enter
  windowSlots: 120,   // inflow look-back, in slots
  maxSellShare: 0.6, // sells may be at most this share of window buy flow
  minLift: 1.2,      // price must be above first-seen price by this factor
  maxLift: 8,       // but not already vertical when we first notice it
  maxAgeSlots: 6000,  // ignore mints we have watched too long without entry
  tp1: 1.18,          // first take-profit multiple of entry price
  tp2: 1.45,           // second take-profit: close everything
  stop: 0.82,         // hard stop multiple of entry price
  trail: 0.88,        // trailing exit: fraction of peak price after a run
  trailArm: 1.15,     // peak gain needed before the trail is armed
  timeStopSlots: 600, // leave a position this old whatever it is doing
  stallSlots: 180,    // leave if no fresh high for this long and not winning
  maxPositions: 6,
  maxOrders: 6,
  dipLo: 0.35,         // price/peak floor: deeper is a collapse, not a dip
  dipHi: 0.65,        // price/peak ceiling: shallower is still chasing
  peakLift: 3,      // peak/first-seen price: demand must be proven
};

type Flow = { slot: number; sol: number };
type Mint = {
  firstSlot: number;
  firstPrice: number;
  lastPrice: number;
  peakPrice: number;
  lastHighSlot: number;
  buys: number;
  buyFlow: Flow[];
  sellFlow: Flow[];
  entered: boolean;
  exited: boolean;
  entrySlot: number;
  entryPrice: number;
  tp1Done: boolean;
  sellPending: boolean;
};

const mints = new Map<string, Mint>();

function priceOf(vq: bigint, vt: bigint): number {
  if (vt <= 0n || vq <= 0n) return 0;
  // Scale both sides down so the ratio stays in comfortable float range,
  // then reject anything non-finite: a corrupt reserve pair must read as
  // "no price", never as an entry signal or a phantom gain.
  const p = Number(vq / 1000n) / Number(vt / 1000000n + 1n);
  return Number.isFinite(p) && p > 0 ? p : 0;
}

function sanePrice(p: number): boolean {
  // Prices feed divisions (lift, dip, gain); guard every denominator.
  return Number.isFinite(p) && p > 0;
}

function readBackGain(m: Mint): number {
  // Re-derive the gain from stored prices instead of trusting a cached
  // multiple, and treat a broken read-back as flat (no exit trigger).
  if (!sanePrice(m.entryPrice) || !sanePrice(m.lastPrice)) return 1;
  const g = m.lastPrice / m.entryPrice;
  return Number.isFinite(g) && g > 0 ? g : 1;
}

function windowSum(flow: Flow[], now: number): number {
  let total = 0;
  for (const f of flow) if (now - f.slot <= P.windowSlots) total += f.sol;
  return total;
}

function prune(m: Mint, now: number): void {
  while (m.buyFlow.length && now - m.buyFlow[0].slot > P.windowSlots) m.buyFlow.shift();
  while (m.sellFlow.length && now - m.sellFlow[0].slot > P.windowSlots) m.sellFlow.shift();
}

function ensure(mint: string, slot: number, price: number): Mint {
  let m = mints.get(mint);
  if (!m) {
    m = {
      firstSlot: slot, firstPrice: price, lastPrice: price, peakPrice: price,
      lastHighSlot: slot, buys: 0, buyFlow: [], sellFlow: [],
      entered: false, exited: false, entrySlot: 0, entryPrice: 0,
      tp1Done: false, sellPending: false,
    };
    mints.set(mint, m);
  }
  return m;
}

await runBot({
  onBatch(state, batch) {
    const now = batch.slot;
    // Fold this batch's trades into our own flow picture. The hello/batch
    // handshake is the shim's job; here we only decide orders for this slot.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        ensure(e.mint, e.slot, priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)));
      } else if (e.event === 'TradeEvent') {
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        const m = ensure(e.mint, e.slot, price);
        if (m.firstPrice <= 0) m.firstPrice = price;
        m.lastPrice = price;
        if (price > m.peakPrice) { m.peakPrice = price; m.lastHighSlot = e.slot; }
        const sol = Number(BigInt(e.quote_amount)) / 1e9;
        if (e.is_buy) { m.buys += 1; m.buyFlow.push({ slot: e.slot, sol }); }
        else m.sellFlow.push({ slot: e.slot, sol });
        prune(m, now);
      }
    }
    for (const f of batch.fills) {
      const m = mints.get(f.mint);
      if (m && f.side === 'sell') m.sellPending = false;
    }

    const orders: any[] = [];

    // Exits first: freeing a slot and banking profit outrank new entries.
    for (const [mint, holding] of state.positions) {
      const m = mints.get(mint);
      if (!m || m.sellPending || m.entryPrice <= 0) continue;
      const curve = state.curves.get(mint);
      if (curve) {
        const p = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (p > 0) {
          m.lastPrice = p;
          if (p > m.peakPrice) { m.peakPrice = p; m.lastHighSlot = now; }
        }
      }
      const gain = readBackGain(m);
      const peakGain = m.peakPrice / m.entryPrice;
      const age = now - m.entrySlot;
      const stalled = now - m.lastHighSlot >= P.stallSlots && gain < 1.15;
      let sellTokens = 0n;
      if (gain >= P.tp2 || gain <= P.stop || age >= P.timeStopSlots || stalled ||
          (peakGain >= P.trailArm && m.lastPrice <= m.peakPrice * P.trail)) {
        sellTokens = holding.token_amount;
        m.exited = true;
      } else if (gain >= P.tp1 && !m.tp1Done) {
        sellTokens = holding.token_amount / 2n;
        m.tp1Done = true;
      }
      if (sellTokens > 0n && orders.length < P.maxOrders) {
        orders.push({ side: 'sell', mint, token_amount: sellTokens, max_slippage_bps: 2000 });
        m.sellPending = true;
      }
    }

    // Entries: rank candidates by window buy velocity, mint name as the
    // deterministic tie-break, then fill the free position slots.
    const committed = state.committedPositionCount();
    if (committed < P.maxPositions) {
      const candidates: { mint: string; vel: number; m: Mint }[] = [];
      for (const [mint, m] of mints) {
        if (m.entered || m.exited || m.buys < P.minBuys) continue;
        if (now - m.firstSlot > P.maxAgeSlots) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const real = Number(curve.real_quote_reserves) / 1e9;
        if (real < P.minReal || real > P.maxReal) continue;
        if (!sanePrice(m.firstPrice) || !sanePrice(m.peakPrice) || !sanePrice(m.lastPrice)) continue;
        const lift = m.lastPrice / m.firstPrice;
        if (lift < P.minLift || lift > P.maxLift) continue;
        if (m.peakPrice / m.firstPrice < P.peakLift) continue;
        const dip = m.lastPrice / m.peakPrice;
        if (dip < P.dipLo || dip > P.dipHi) continue;
        const vel = windowSum(m.buyFlow, now);
        if (vel < P.velocity) continue;
        if (windowSum(m.sellFlow, now) > vel * P.maxSellShare) continue;
        candidates.push({ mint, vel, m });
      }
      candidates.sort((a, b) => (b.vel - a.vel) || (a.mint < b.mint ? -1 : 1));
      let slotsFree = P.maxPositions - committed;
      for (const c of candidates) {
        if (slotsFree <= 0 || orders.length >= P.maxOrders) break;
        const cap = state.maxBuyLamports(c.mint);
        let spend = BigInt(Math.round(P.sizeSol * 1e9));
        const capSpend = (cap * 95n) / 100n;
        if (spend > capSpend) spend = capSpend;
        if (spend < LAMPORTS_PER_SOL / 20n) continue;
        if (spend > state.freeCashLamports() - LAMPORTS_PER_SOL / 10n) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: spend, max_slippage_bps: 1000 });
        c.m.entered = true;
        c.m.entrySlot = now;
        c.m.entryPrice = c.m.lastPrice;
        c.m.peakPrice = c.m.lastPrice;
        c.m.lastHighSlot = now;
        slotsFree -= 1;
      }
    }
    return orders;
  },
});
