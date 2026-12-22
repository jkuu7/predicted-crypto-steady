// Northstar Crypto Steady — live crypto paper-trading bot for predicted.gg,
// built for make.fun's predicted-crypto-race-01 (24h Witnessed Ghost League).
//
// Scoring is annualized MPPM(gamma = 10) over two 12-hour UTC splits, paid
// places only above the cash-par floor. Gamma = 10 punishes variance about
// five times harder than a Sharpe objective, so this bot does not chase the
// loudest coin. It holds a barbell:
//
//   * a low-volatility ballast sleeve (EURC, a euro stablecoin, and PAXG,
//     tokenized gold) whose 12-hour sigma is a fraction of BTC's, so it can
//     carry real weight for almost no MPPM variance penalty, and
//   * a momentum sleeve (BTC/ETH/SOL/LINK) sized by a volatility-normalized
//     6-hour trend score: an asset only earns its full base weight while its
//     trend is actually up, and is cut to zero when the trend rolls over.
//
// Asymmetric exits do the rest: a per-asset trailing stop banks gains that
// start to retrace, an equity stop caps a bad split, and a trailing equity
// lock flattens the book once a good split gives back part of its peak —
// converting path luck into a banked positive split instead of returning it.
//
// Every race order is tagged client_order_id = "mf1.<commit8>.<n>" with n
// derived from the venue's own order list, so restarts never reuse an id.
// Quotes come from Kraken's public OHLC feed (the venue serves no market
// data); orders are limit orders priced a few bp through the last print.
//
// Usage (key only via environment, never committed):
//   CT_API_KEY=... RACE_COMMIT8=<8 hex> node node/bot.mjs manage
//   CT_API_KEY=... RACE_COMMIT8=<8 hex> DRY_RUN=1 node node/bot.mjs manage

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

// Base weights as fractions of equity. Sum = 0.85 maximum gross; the trend
// factor below scales each line between 0 and its base weight.
export const UNIVERSE = [
  { symbol: 'BTC-USD', kraken: 'XBTUSD', base: 0.22, tick: 0.1 },
  { symbol: 'ETH-USD', kraken: 'ETHUSD', base: 0.11, tick: 0.01 },
  { symbol: 'SOL-USD', kraken: 'SOLUSD', base: 0.05, tick: 0.01 },
  { symbol: 'LINK-USD', kraken: 'LINKUSD', base: 0.03, tick: 0.00001 },
  { symbol: 'PAXG-USD', kraken: 'PAXGUSD', base: 0.24, tick: 0.01 },
  { symbol: 'EURC-USD', kraken: 'EURCUSD', base: 0.20, tick: 0.00001 },
];

export const STOP_RETURN = -0.009;      // flatten + halt split at -0.9%
export const TRAIL_ARM_RETURN = 0.0065; // trailing lock arms above +0.65%
export const TRAIL_GIVEBACK = 0.0028;   // flatten if peak retraces 0.28%
export const REBALANCE_BAND = 0.015;    // ignore target drift under 1.5% of equity
export const SLICE_NOTIONAL = 1200;     // max notional per order (venue caps
                                        // an order at 10% of last-minute volume)
export const LIMIT_BUFFER = 0.0012;     // limit priced 12bp through last print
export const COOLDOWN_MS = 2 * 60 * 60 * 1000; // per-asset exit cooldown

function requiredEnv(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

// Which 12-hour UTC split a timestamp falls in, e.g. "2026-12-22-am".
export function splitId(date = new Date()) {
  const day = date.toISOString().slice(0, 10);
  return `${day}-${date.getUTCHours() < 12 ? 'am' : 'pm'}`;
}

// Volatility-normalized trend factor in [0, 1]: full weight when the 6-hour
// move is at least +0.5 sigma of a 6-hour move, zero at -0.5 sigma, linear
// between. Ballast assets get the same rule — their sigma is just smaller,
// so a genuine EUR or gold drift earns full weight quickly.
export function trendFactor(mom6, vol1h) {
  const sigma6 = Math.max(vol1h * Math.sqrt(6), 1e-6);
  const z = mom6 / sigma6;
  return Math.min(1, Math.max(0, 0.5 + z));
}

export function targetWeights(quotes) {
  const targets = {};
  for (const asset of UNIVERSE) {
    const q = quotes[asset.symbol];
    targets[asset.symbol] = q ? asset.base * trendFactor(q.mom6, q.vol1h) : 0;
  }
  return targets;
}

// Kraken public hourly OHLC: last close, 6h momentum, 1h realized vol.
export async function fetchQuote(asset) {
  const url = `https://api.kraken.com/0/public/OHLC?pair=${asset.kraken}&interval=60`;
  const res = await fetch(url, { headers: { 'user-agent': 'northstar-crypto-steady' } });
  if (!res.ok) throw new Error(`kraken HTTP ${res.status} for ${asset.symbol}`);
  const doc = await res.json();
  if (doc.error?.length) throw new Error(`kraken ${asset.symbol}: ${doc.error.join('; ')}`);
  const key = Object.keys(doc.result ?? {}).find((k) => k !== 'last');
  const rows = doc.result?.[key] ?? [];
  const closes = rows.map((r) => Number(r[4])).filter((c) => Number.isFinite(c) && c > 0);
  if (closes.length < 30) throw new Error(`kraken ${asset.symbol}: only ${closes.length} bars`);
  const n = closes.length;
  const last = closes[n - 1];
  const mom6 = last / closes[n - 7] - 1;
  const rets = [];
  for (let i = n - 24; i < n; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  const vol1h = Math.sqrt(rets.reduce((a, b) => a + b * b, 0) / rets.length);
  return { symbol: asset.symbol, last, mom6, vol1h };
}

async function api(ctx, path, init = {}) {
  const res = await fetch(`${ctx.baseUrl}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${ctx.apiKey}`,
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(55000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

function loadState(ctx) {
  if (existsSync(ctx.stateFile)) {
    try { return JSON.parse(readFileSync(ctx.stateFile, 'utf8')); } catch { /* fresh state */ }
  }
  return { splits: {}, peaks: {}, cooldownUntil: {}, actions: [] };
}

function saveState(ctx, state) {
  writeFileSync(ctx.stateFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

// Next tag counter from the venue order list: restart-safe, never reuses.
async function nextSeq(ctx) {
  const prefix = `mf1.${ctx.commit8}.`;
  let max = 0;
  const page = await api(ctx, '/v1/orders?limit=500');
  for (const o of page.items ?? []) {
    const id = String(o.client_order_id ?? '');
    if (id.startsWith(prefix)) {
      const n = Number(id.slice(prefix.length));
      if (Number.isInteger(n) && n > max) max = n;
    }
  }
  return max + 1;
}

async function placeOrder(ctx, seqRef, { symbol, side, notional, qty, referencePrice }) {
  const asset = UNIVERSE.find((a) => a.symbol === symbol);
  const tick = asset?.tick ?? 0.01;
  const rawLimit = side === 'buy'
    ? referencePrice * (1 + LIMIT_BUFFER)
    : referencePrice * (1 - LIMIT_BUFFER);
  // The venue refuses prices off its tick grid: round buys up, sells down.
  const limit = (side === 'buy' ? Math.ceil(rawLimit / tick) : Math.floor(rawLimit / tick)) * tick;
  const body = {
    client_order_id: `mf1.${ctx.commit8}.${seqRef.value}`,
    symbol,
    asset_class: 'crypto',
    side,
    type: 'limit',
    limit_price: limit.toFixed(8).replace(/0+$/, '').replace(/\.$/, ''),
    time_in_force: 'gtc',
  };
  if (qty != null) body.qty = String(qty);
  else body.notional = notional.toFixed(2);
  seqRef.value += 1;
  if (ctx.dryRun) {
    console.log(`DRY ${side} ${symbol} ${body.qty ?? '$' + body.notional} @~${limit}`);
    return { status: 'dry' };
  }
  const accepted = await api(ctx, '/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  const order = accepted.order ?? accepted;
  console.log(`${side} ${symbol} ${body.qty ?? '$' + body.notional} -> ${order.status} ${order.id ?? ''}`);
  return order;
}

// Work a notional amount in slices so no single order is outsized and the
// fill count clears the race minimum on entries alone.
async function tradeNotional(ctx, seqRef, symbol, side, notional, referencePrice) {
  let remaining = notional;
  let placed = 0;
  let sliceCap = SLICE_NOTIONAL;
  while (remaining > 200) {
    const slice = Math.min(remaining, sliceCap);
    try {
      await placeOrder(ctx, seqRef, { symbol, side, notional: slice, referencePrice });
    } catch (err) {
      // Venue volume cap: halve the slice and retry the same remainder.
      if (/volume_cap/.test(err.message) && sliceCap > 150) {
        sliceCap = Math.floor(sliceCap / 2);
        console.log(`volume cap on ${symbol}, slice cap -> $${sliceCap}`);
        continue;
      }
      throw err;
    }
    placed += 1;
    remaining -= slice;
  }
  return placed;
}

async function manage(ctx) {
  const now = new Date();
  const state = loadState(ctx);
  const quotes = {};
  for (const asset of UNIVERSE) quotes[asset.symbol] = await fetchQuote(asset);

  const account = await api(ctx, '/v1/account');
  const equity = Number(account.equity ?? account.domains?.find((d) => d.domain === 'cash_reserved')?.domain_equity);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error(`bad equity: ${JSON.stringify(account).slice(0, 200)}`);
  const positionsPage = await api(ctx, '/v1/positions');
  const positions = {};
  for (const p of positionsPage.items ?? []) {
    if (p.asset_class === 'crypto') positions[p.symbol] = p;
  }

  const split = splitId(now);
  if (!state.splits[split]) {
    // First pass of a split: anchor to the $100k genesis equity for the
    // opening split, otherwise to whatever equity the split starts with.
    const genesis = split === '2026-12-22-pm';
    state.splits[split] = { startEquity: genesis ? 100000 : equity, peakReturn: 0, halted: false };
  }
  const splitState = state.splits[split];
  const ret = equity / splitState.startEquity - 1;
  splitState.peakReturn = Math.max(splitState.peakReturn, ret);
  console.log(`[${now.toISOString()}] split=${split} equity=${equity.toFixed(2)} ret=${(ret * 100).toFixed(3)}% peak=${(splitState.peakReturn * 100).toFixed(3)}% halted=${splitState.halted}`);
  for (const asset of UNIVERSE) {
    const q = quotes[asset.symbol];
    console.log(`  ${asset.symbol} px=${q.last} mom6=${(q.mom6 * 100).toFixed(2)}% vol1h=${(q.vol1h * 100).toFixed(3)}% factor=${trendFactor(q.mom6, q.vol1h).toFixed(2)} pos=$${positions[asset.symbol] ? Number(positions[asset.symbol].market_value).toFixed(0) : 0}`);
  }

  const seqRef = { value: await nextSeq(ctx) };
  let placed = 0;

  const flattenAll = async (why) => {
    console.log(`flatten all: ${why}`);
    for (const [symbol, p] of Object.entries(positions)) {
      const q = quotes[symbol];
      if (!q || Number(p.qty) <= 0) continue;
      await placeOrder(ctx, seqRef, { symbol, side: 'sell', qty: p.qty, referencePrice: q.last });
      placed += 1;
      delete state.peaks[symbol];
    }
  };

  // End-of-split flatten: lock the split in cash before the boundary mark.
  // Split 1 ends 2026-12-23T00:00Z, the race ends 2026-12-23T12:00Z.
  const minutesToBoundary = (now.getUTCHours() % 12 === 11)
    ? 60 - now.getUTCMinutes()
    : Infinity;
  const finalSplit = split === '2026-12-23-am';
  if (finalSplit && now.getUTCHours() === 11 && now.getUTCMinutes() >= 40) {
    await flattenAll('final flatten before deadline');
    splitState.halted = true;
    state.actions.push({ at: now.toISOString(), mode: 'final-flatten', placed });
    saveState(ctx, state);
    return;
  }
  if (!finalSplit && minutesToBoundary <= 8 && Object.keys(positions).length > 0) {
    await flattenAll('split-boundary flatten');
    state.actions.push({ at: now.toISOString(), mode: 'boundary-flatten', placed });
    saveState(ctx, state);
    return;
  }

  // Equity-level asymmetric exits.
  if (!splitState.halted && ret <= STOP_RETURN) {
    await flattenAll(`equity stop ${(ret * 100).toFixed(2)}%`);
    splitState.halted = true;
  } else if (!splitState.halted
      && splitState.peakReturn >= TRAIL_ARM_RETURN
      && ret <= splitState.peakReturn - TRAIL_GIVEBACK) {
    await flattenAll(`trailing lock peak=${(splitState.peakReturn * 100).toFixed(2)}% ret=${(ret * 100).toFixed(2)}%`);
    splitState.halted = true;
  }
  if (splitState.halted) {
    state.actions.push({ at: now.toISOString(), mode: 'halted', placed });
    saveState(ctx, state);
    return;
  }

  // Per-asset trailing stop: bank a position whose price retraces hard
  // from its peak while still in profit, then cool that asset down.
  for (const asset of UNIVERSE) {
    const p = positions[asset.symbol];
    const q = quotes[asset.symbol];
    if (!p || Number(p.qty) <= 0) { delete state.peaks[asset.symbol]; continue; }
    state.peaks[asset.symbol] = Math.max(state.peaks[asset.symbol] ?? 0, q.last);
    const peak = state.peaks[asset.symbol];
    const retrace = 1 - q.last / peak;
    const threshold = Math.max(0.012, 2.5 * q.vol1h);
    const inProfit = Number(p.unrealized_pnl ?? 0) > 0;
    if (inProfit && retrace > threshold) {
      console.log(`trailing exit ${asset.symbol}: retrace ${(retrace * 100).toFixed(2)}% > ${(threshold * 100).toFixed(2)}%`);
      await placeOrder(ctx, seqRef, { symbol: asset.symbol, side: 'sell', qty: p.qty, referencePrice: q.last });
      placed += 1;
      delete positions[asset.symbol];
      delete state.peaks[asset.symbol];
      state.cooldownUntil[asset.symbol] = now.getTime() + COOLDOWN_MS;
    }
  }

  // Rebalance toward trend-scaled targets.
  const targets = targetWeights(quotes);
  for (const asset of UNIVERSE) {
    const q = quotes[asset.symbol];
    const held = positions[asset.symbol] ? Number(positions[asset.symbol].market_value) : 0;
    let target = targets[asset.symbol] * equity;
    if ((state.cooldownUntil[asset.symbol] ?? 0) > now.getTime()) target = 0;
    const drift = target - held;
    if (Math.abs(drift) < REBALANCE_BAND * equity) continue;
    if (drift > 0) {
      placed += await tradeNotional(ctx, seqRef, asset.symbol, 'buy', drift, q.last);
    } else if (held > 0) {
      // Sell the excess; sell the whole line when the target is zero so the
      // exact held quantity goes out (crypto sells may not exceed holdings).
      if (target <= 0) {
        await placeOrder(ctx, seqRef, { symbol: asset.symbol, side: 'sell', qty: positions[asset.symbol].qty, referencePrice: q.last });
        placed += 1;
        delete state.peaks[asset.symbol];
      } else {
        placed += await tradeNotional(ctx, seqRef, asset.symbol, 'sell', -drift, q.last);
      }
    }
  }

  state.actions.push({ at: now.toISOString(), mode: 'manage', placed });
  saveState(ctx, state);
  console.log(`manage done, placed=${placed}`);
}

async function main() {
  const mode = process.argv[2] ?? 'manage';
  if (mode !== 'manage') throw new Error(`unknown mode ${mode}`);
  const ctx = {
    baseUrl: (process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, ''),
    apiKey: requiredEnv('CT_API_KEY'),
    commit8: requiredEnv('RACE_COMMIT8'),
    stateFile: process.env.STATE_FILE?.trim() || join(HERE, 'state.json'),
    dryRun: process.env.DRY_RUN === '1',
  };
  if (!/^[0-9a-f]{8}$/.test(ctx.commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  await manage(ctx);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
