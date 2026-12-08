// The crowd: the user's buys, everyone else who bought in the same minute, and what each of them did next.
import { walletTrades, tokenTradesRange, sortTrades, uniqTrades, tradeKey } from './coingecko.mjs';
import { backWindows, forwardWindows, unix, median, num, minuteOf, nowSec, nowTo } from './util.mjs';
import { QUOTES } from './config.mjs';

// Which way a trade went for our token, read from the token addresses (not from `kind`, which is relative to
// the pool's base token: in an "X / Blep" pool a "buy" of X is a sale of Blep).
export function side(t, mint) {
  if (t.to_token_address === mint) return 'buy';
  if (t.from_token_address === mint) return 'sell';
  return null;
}
const tokensOf = (t, mint) => (side(t, mint) === 'buy' ? +t.to_token_amount : +t.from_token_amount) || 0;
const priceOf = (t, mint) => num(side(t, mint) === 'buy' ? t.price_to_in_usd : t.price_from_in_usd);

// Section: the user's buys
// Walk 30 day windows back from now (7 or 8 windows, at least 180 days, up to 3 pages each) until we have at
// least `expected` buy legs (CoinGecko PnL total_buy_count counts trade rows, one per pool leg) or run out of
// windows. CoinGecko returns one row per pool leg, so a swap routed through two pools is two rows: the rows are
// grouped by transaction, and `buys` is one entry per transaction (newest first). maxPagesTotal caps the
// CoinGecko pages read over all windows.
// `windows` replaces the 30 day windows (for example one rolling window ending now). `capped` says some trades
// were skipped (a window had more pages than we read, or maxPagesTotal stopped the walk).
export async function findBuys(wallet, mint, { expected = null, now = nowSec(), maxWindows = null, maxPagesTotal = Infinity, windows = null } = {}) {
  const legs = [], trades = [], scanned = [];
  let capped = false, pagesLeft = maxPagesTotal;
  const seen = new Set();
  const wins = windows || (maxWindows ? backWindows(now, maxWindows).slice(0, maxWindows) : backWindows(now));
  for (const win of wins) {
    if (pagesLeft <= 0) { capped = true; break; }
    const r = await walletTrades(wallet, mint, win.from, win.to, { maxPages: Math.min(3, pagesLeft), now });
    pagesLeft -= r.pages;
    scanned.push({ ...win, trades: r.trades.length, capped: r.capped });
    if (r.capped) capped = true;
    trades.push(...r.trades);
    for (const t of r.trades) {
      if (side(t, mint) !== 'buy') continue;
      const k = tradeKey(t);
      if (seen.has(k)) continue;
      seen.add(k); legs.push(buyRow(t, mint));
    }
    if (expected != null && legs.length >= expected) break;
    if (expected == null && legs.length) break;
  }
  const buys = groupBuys(legs);
  return { buys, legs: legs.length, trades: sortTrades(uniqTrades(trades)), scanned, capped, oldest: scanned.length ? scanned[scanned.length - 1].from : null };
}

export const buyRow = (t, mint) => ({
  t: unix(t.block_timestamp), tx: t.tx_hash, usd: num(t.volume_in_usd), tokens: tokensOf(t, mint),
  priceUsd: priceOf(t, mint), pool: t.pool_address, dex: t.pool_dex, signer: t.tx_from_address,
});

// One buy per transaction: the pool legs of a routed swap are summed (USD and tokens), the time is the first
// leg's, the price is the average over the legs, and the pool and dex are those of the biggest leg. `legs`
// says how many pool legs the buy had. Newest first.
export function groupBuys(rows) {
  const byTx = new Map();
  for (const b of rows) {
    const g = byTx.get(b.tx);
    if (!g) { byTx.set(b.tx, { ...b, legs: 1, dexes: b.dex ? [b.dex] : [], _big: b.usd || 0 }); continue; }
    g.t = Math.min(g.t, b.t);
    g.usd = g.usd == null && b.usd == null ? null : (g.usd || 0) + (b.usd || 0);
    g.tokens = (g.tokens || 0) + (b.tokens || 0);
    g.legs++;
    if (b.dex && !g.dexes.includes(b.dex)) g.dexes.push(b.dex);
    if ((b.usd || 0) > g._big) { g._big = b.usd || 0; g.pool = b.pool; g.dex = b.dex; }
  }
  const out = [...byTx.values()].map(({ _big, ...g }) => ({ ...g, priceUsd: g.legs > 1 && g.usd != null && g.tokens > 0 ? g.usd / g.tokens : g.priceUsd }));
  return out.sort((a, b) => b.t - a.t);
}

// buyTx picks that buy; minute picks the first buy in that minute; otherwise the largest buy in USD.
export function pickBuy(buys, { buyTx = null, minute = null } = {}) {
  if (!buys.length) return null;
  if (buyTx) return buys.find(b => b.tx === buyTx) || null;
  if (minute != null) {
    const inMinute = buys.filter(b => minuteOf(b.t) === minuteOf(minute)).sort((a, b) => a.t - b.t);
    return inMinute[0] || null;
  }
  return buys.slice().sort((a, b) => (b.usd || 0) - (a.usd || 0) || b.t - a.t)[0];
}

// Section: the crowd in the window
export async function getCrowd(mint, win, { user = null, now = nowSec(), noCache = false } = {}) {
  const r = await tokenTradesRange(mint, win.from, win.to, { maxPages: 10, now, noCache });
  // per buyer: the first buy time, and the USD and tokens of all its buys in the window
  const first = new Map();
  let sells = 0, userBought = false, buyUsd = 0, buyTok = 0;
  for (const t of r.trades) {
    const s = side(t, mint);
    if (s === 'sell') { sells++; continue; }
    if (s !== 'buy') continue;
    const w = t.tx_from_address;
    if (!w) continue;
    const b = buyRow(t, mint);
    // every buy in the window (the user's too) for the window's average buy price
    if (b.usd > 0 && b.tokens > 0) { buyUsd += b.usd; buyTok += b.tokens; }
    if (w === user) { userBought = true; continue; }
    const acc = first.get(w);
    if (!acc) first.set(w, { firstBuyT: b.t, usd: b.usd || 0, tokens: b.tokens || 0 });
    else { acc.usd += b.usd || 0; acc.tokens += b.tokens || 0; }
  }
  const buyers = [...first.entries()].map(([address, b]) => ({ address, firstBuyT: b.firstBuyT, usd: b.usd, tokens: b.tokens }));
  // the volume weighted average price of the window's buys (USD per token), or null when it had none
  const avgBuyPriceUsd = buyTok > 0 ? buyUsd / buyTok : null;
  return { buyers, size: buyers.length, trades: r.trades.length, sellsInWindow: sells, capped: r.capped, pages: r.pages, userBought, avgBuyPriceUsd, anomalous: r.trades.filter(t => t.is_anomalous).length };
}

// Section: follow one bag
// The legs of this token in trade order, one transaction at a time. CoinGecko lists the legs of one transaction
// newest first, often the sale before the buy, so inside a transaction the buys come first. A transaction that
// both buys and sells the token for about the same amount (an arbitrage, or a swap routed through this token)
// moves no bag at all and is left out.
export function bagLegs(trades, mint) {
  const order = [], byTx = new Map();
  for (const t of sortTrades(uniqTrades(trades))) {
    const s = side(t, mint);
    if (!s) continue;
    // a trade without a transaction hash stands alone
    const key = t.tx_hash || Symbol('tx');
    let g = byTx.get(key);
    if (!g) { g = { buys: [], sells: [] }; byTx.set(key, g); order.push(g); }
    (s === 'buy' ? g.buys : g.sells).push(t);
  }
  const out = [];
  out.passThrough = [];
  for (const g of order) {
    if (g.buys.length && g.sells.length) {
      const bought = g.buys.reduce((a, t) => a + (+t.to_token_amount || 0), 0);
      const sold = g.sells.reduce((a, t) => a + (+t.from_token_amount || 0), 0);
      if (Math.abs(bought - sold) <= 0.02 * Math.max(bought, sold)) { out.passThrough.push(unix(g.buys[0].block_timestamp)); continue; }
    }
    for (const t of g.buys) out.push({ t, s: 'buy' });
    for (const t of g.sells) out.push({ t, s: 'sell' });
  }
  return out;
}

// Trades from the window start (sorted here, oldest first). The bag is what the wallet bought in the crowd
// window (up to `buyUntil`, unix seconds). Sales take from the bag first; the bag is closed, and following
// stops, when its running position first falls under 2 percent of its peak. A buy after the window is a new
// bag and is ignored, and a sale before the first buy (tokens from before the window) is ignored.
export function follow(trades, chainBalance, mint, { buyUntil = Infinity } = {}) {
  let pos = 0, peak = 0, usdIn = 0, usdOut = 0, tokIn = 0, tokOut = 0, firstBuyT = null, firstSellT = null, endT = null;
  // mixedSales: a sale took more tokens than the open bag held, or the wallet bought again before the bag closed,
  // so the split between this bag and other tokens is our count (sales credit this bag first)
  let mixedSales = false;
  const legs = bagLegs(trades, mint);
  // transactions up to buyUntil that bought and sold the token at once (no bag)
  const passThrough = legs.passThrough.filter(at => at <= buyUntil).length;
  for (const { t, s } of legs) {
    // the bag is closed: later trades (dust sales, new bags) say nothing about this exit
    if (endT != null) break;
    const at = unix(t.block_timestamp);
    if (s === 'buy') {
      if (at > buyUntil) { if (peak > 0) mixedSales = true; continue; }
      const q = +t.to_token_amount || 0;
      pos += q; tokIn += q; usdIn += +t.volume_in_usd || 0; peak = Math.max(peak, pos);
      if (firstBuyT == null) firstBuyT = at;
    } else {
      if (peak === 0) continue;
      const amt = +t.from_token_amount || 0;
      if (amt <= 0) continue;
      const q = Math.min(amt, pos), share = q / amt;
      if (amt > pos * 1.001) mixedSales = true;
      pos -= q; tokOut += q; usdOut += (+t.volume_in_usd || 0) * share;
      if (firstSellT == null) firstSellT = at;
      if (pos < 0.02 * peak) { endT = at; pos = 0; }
    }
  }
  let fate, exitSeenPartly = false;
  if (tokIn === 0) fate = 'unknown';
  else if (endT != null) fate = 'sold_all';
  else if (chainBalance === 0) {
    if (tokOut >= 0.5 * tokIn) { fate = 'sold_all'; exitSeenPartly = true; }
    else fate = 'moved';
  } else if (tokOut > 0) fate = 'sold_part';
  else fate = 'holding';
  const left = fate === 'holding' || fate === 'sold_part' ? Math.min(chainBalance ?? pos, pos) : 0;
  return { fate, exitSeenPartly, usdIn, usdOut, tokIn, tokOut, pos, left, firstBuyT, firstSellT, endT, passThrough, mixedSales };
}

// Bot-like: 60 or more trades of this token, more pages than we read, more than 20 trades in the first 10
// minutes, or one of the two small volume signs at isBotLike. A router is counted apart in the same way: a buy in the crowd window with a sale of the token in the
// same transaction (an arbitrage between two pools, or a route), or within 10 seconds of it where one of the two
// goes through a pool whose other token is not SOL, USDC or USDT. That is the token passing through, not a bag
// someone held: its "paid" would count the same tokens twice.
export const ROUTE_SECONDS = 10;
export function isRouter(trades, mint, { from = -Infinity, until = Infinity } = {}) {
  const legs = trades.map(t => ({ s: side(t, mint), at: unix(t.block_timestamp), tx: t.tx_hash, other: side(t, mint) === 'buy' ? t.from_token_address : t.to_token_address })).filter(x => x.s);
  const sellTx = new Set(legs.filter(x => x.s === 'sell' && x.tx).map(x => x.tx));
  for (const a of legs) {
    if (a.s !== 'buy' || a.at < from || a.at > until) continue;
    // a buy and a sale of the token in one transaction, whatever the other tokens: an arbitrage or a route
    if (a.tx && sellTx.has(a.tx)) return true;
    if (legs.some(b => b.s === 'sell' && Math.abs(b.at - a.at) <= ROUTE_SECONDS && (!QUOTES[a.other] || !QUOTES[b.other]))) return true;
  }
  return false;
}
// With the token (`mint`) and the window end (`buyUntil`), two more signs of a small volume bot, each read
// per transaction (the pool legs of one routed swap count once; a transaction that buys and sells the token is
// left to the router rule):
//  1. a sale inside the window at or before its first buy there: it already held the token and trades both
//     ways at once;
//  2. two or more buys and two or more sales inside the window (or its first 2 minutes): a round trip machine.
// Selling more in the first 10 minutes than it bought in the window is NOT a sign on its own: on Blep that rule
// caught 21 of 54 people who had simply bought before the window, or bought again after it, and sold it all.
export function isBotLike(trades, capped, windowFrom, { mint = null, buyUntil = Infinity } = {}) {
  if (capped || trades.length >= 60) return true;
  const early = trades.filter(t => unix(t.block_timestamp) < windowFrom + 600).length;
  if (early > 20) return true;
  if (!mint) return false;
  const byTx = new Map();
  for (const t of trades) {
    const s = side(t, mint);
    if (!s) continue;
    const key = t.tx_hash || Symbol('tx');
    let g = byTx.get(key);
    if (!g) { g = { at: unix(t.block_timestamp), buy: 0, sell: 0 }; byTx.set(key, g); }
    g.at = Math.min(g.at, unix(t.block_timestamp));
    if (s === 'buy') g.buy += +t.to_token_amount || 0; else g.sell += +t.from_token_amount || 0;
  }
  const txs = [...byTx.values()].filter(g => g.at >= windowFrom && !(g.buy > 0 && g.sell > 0));
  const end = Number.isFinite(buyUntil) ? buyUntil : windowFrom + 59;
  const buys = txs.filter(g => g.buy > 0 && g.at <= end);
  if (!buys.length) return false;
  const firstBuy = Math.min(...buys.map(g => g.at));
  const sells = txs.filter(g => g.sell > 0);
  if (sells.some(g => g.at <= firstBuy)) return true;
  const busyEnd = Math.max(end, windowFrom + 120);
  return buys.length >= 2 && sells.filter(g => g.at <= busyEnd).length >= 2;
}

// One crowd wallet: trades from the window start (max 2 pages per 30 day window), forward windows only while a
// position is still open (max 6 windows, so 180 days, the oldest buy we accept), then the fate with the chain balance.
// CoinGecko pages wallet trades newest first, so a capped read holds the newest trades and misses the oldest,
// where the bag was bought. Such a wallet is not followed: its fate is "unknown", Paid is its buy in the crowd
// window (`inWindow`, from the crowd query), and it has no exit figures.
// liveEnd: read up to the minute before now (the user's own wallet). Crowd wallets of a buy older than a day read
// up to a 10 minute boundary instead, so the newest window keeps one cache key for 10 minutes and a second run
// of the same crowd in that time costs nothing. When the chain balance then says the wallet holds less than the
// trades read so far leave it, the last minutes are read too, so a very recent sale is not missed.
export const STABLE_END_AFTER = 86400;
// canRead: asked before every window after the first; false (the analysis reached its call ceiling) stops the
// follow there, and a bag still open then is "unknown" (cut) like a capped one.
export async function followWallet(address, mint, windowFrom, { chainBalance = null, now = nowSec(), maxWindows = 6, maxPages = 2, buyUntil = Infinity, inWindow = null, keepTrades = false, liveEnd = false, canRead = null } = {}) {
  const stable = !liveEnd && now - windowFrom >= STABLE_END_AFTER;
  const wins = forwardWindows(windowFrom, stable ? Math.floor(now / 600) * 600 : now, maxWindows);
  const trades = [];
  let capped = false, cut = false, f = null, read = 0;
  for (const w of wins) {
    if (read > 0 && canRead && !canRead()) { cut = true; break; }
    const r = await walletTrades(address, mint, w.from, w.to, { maxPages, now });
    read++;
    trades.push(...r.trades);
    if (r.capped) { capped = true; break; }
    f = follow(trades, chainBalance, mint, { buyUntil });
    if (f.fate === 'sold_all' || f.pos <= 0) break;
  }
  const lastTo = wins.length ? wins[wins.length - 1].to : null;
  if (stable && !capped && !cut && f && f.fate !== 'sold_all' && f.pos > 0 && read === wins.length && chainBalance != null && chainBalance < 0.98 * f.pos && lastTo < nowTo(now)) {
    const r = await walletTrades(address, mint, lastTo, nowTo(now), { maxPages, now });
    read++;
    trades.push(...r.trades);
    if (r.capped) capped = true;
  }
  const uniq = uniqTrades(trades);
  // router: only for wallets that are not bot-like for another reason, so each one is counted once
  const classic = isBotLike(uniq, capped, windowFrom, { mint, buyUntil });
  const router = !classic && isRouter(uniq, mint, { from: windowFrom, until: buyUntil });
  const common = { trades: uniq.length, capped, windowsRead: read, botLike: classic || router, router, anomalous: uniq.filter(t => t.is_anomalous).length, ...(keepTrades ? { list: sortTrades(uniq) } : {}) };
  if (capped || cut) {
    return { fate: 'unknown', cut, exitSeenPartly: false, usdIn: inWindow?.usd ?? null, usdOut: null, tokIn: inWindow?.tokens ?? null, tokOut: null, pos: 0, left: 0, firstBuyT: inWindow?.firstBuyT ?? null, firstSellT: null, endT: null, ...common };
  }
  f = follow(trades, chainBalance, mint, { buyUntil });
  return { ...f, ...common };
}

// Section: summary over the followed wallets
// People = followed wallets that are not bot-like. soldAll and the medians are over people whose fate is
// sold_all and whose whole exit we saw; medianSellers says how many the medians use.
export function summarize(wallets, { crowdSize = wallets.length, includeBots = false } = {}) {
  const pool = includeBots ? wallets : wallets.filter(w => !w.botLike);
  const count = f => pool.filter(w => w.fate === f).length;
  // sellers whose whole exit we saw (exitSeenPartly ones hold nothing now but part of their sales is not visible,
  // so their proceeds and exit time would bias the medians)
  const sellers = pool.filter(w => w.fate === 'sold_all' && w.usdIn > 0 && !w.exitSeenPartly);
  const people = wallets.filter(w => !w.botLike).length;
  const timed = sellers.filter(w => w.minutesToExit != null);
  return {
    size: crowdSize,
    followed: wallets.length,
    sampled: wallets.length < crowdSize,
    bots: wallets.filter(w => w.botLike).length,
    routers: wallets.filter(w => w.botLike && w.router).length,
    people,
    counted: pool.length,
    // soldAll counts the sellers whose whole exit we saw, the same rule the crowd picture and the share card use
    // (a partly seen seller is "moved or unclear" there); partlySeenSellers are told apart in the headline
    soldAll: pool.filter(w => w.fate === 'sold_all' && !w.exitSeenPartly).length, soldPart: count('sold_part'), holding: count('holding'), moved: count('moved'), unknown: count('unknown'),
    medianMinutesToExit: median(timed.map(w => w.minutesToExit)),
    medianExitMultiple: median(sellers.map(w => w.usdOut / w.usdIn)),
    medianSellers: sellers.length,
    // with fewer than 3 sellers a median describes nobody: their own results, soonest exit first
    sellerResults: sellers.length && sellers.length < 3 ? sellers.slice().sort((a, b) => (a.minutesToExit ?? Infinity) - (b.minutesToExit ?? Infinity)).map(w => ({ minutes: w.minutesToExit ?? null, multiple: w.usdOut / w.usdIn })) : null,
    partlySeenSellers: pool.filter(w => w.fate === 'sold_all' && w.exitSeenPartly).length,
    cameOutAhead: pool.filter(w => w.usdIn > 0 && w.result != null && w.result > 1).length,
    smallCrowd: pool.length < 5,
  };
}
