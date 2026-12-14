// One analysis, end to end: the user's buy, the crowd in that minute, what each followed wallet did next,
// the money left in the pools, the price line, the exit queue, and the headline.
import crypto from 'node:crypto';
import { config } from './config.mjs';
import { mapLimit, num, cleanText, nowSec, minuteOf, crowdWindow, unix, seededRandom, sample, toRaw, DAY, round } from './util.mjs';
import { getToken, walletPnl, walletTrades, getOhlcv, getTopHolders, getTransfers, CgError, usageScope } from './coingecko.mjs';
import { findBuys, pickBuy, getCrowd, follow, followWallet, summarize, side, buyRow, groupBuys } from './crowd.mjs';
import { getMint, balances } from './solana.mjs';
import { sellNow } from './value.mjs';
import { buildQueue } from './queue.mjs';
import { loadPools } from './pools.mjs';
import { headline, queueSentence } from './headline.mjs';

export class AppError extends Error {
  constructor(code, message, status = 400, extra = {}) { super(message); this.code = code; this.status = status; Object.assign(this, extra); }
}

export const MESSAGES = {
  not_tracked: 'CoinGecko does not track this token yet.',
  no_buys: 'We could not find a buy of this token from this wallet in the last 180 days. If you bought through an exchange account, the trade is not on chain.',
  buy_not_found: 'We could not find that buy for this wallet. Pick one of the buys we found.',
  too_old: 'That buy is more than 180 days old, which this tool does not support yet.',
  need_minute: 'Without a wallet, pick the minute to look at.',
};

export const WINDOWS = [60, 300, 900];
export const MAX_AGE = 180 * DAY;
// bumped when the meaning of stored numbers changes; older stored results are run again instead of served
// 5: the exit queue keeps Jupiter's quote for the holders ahead when their bigger sale pays no more (review fix)
// 6: drained routes bound the exit queue share ("at most"), two sellers named instead of a median, dust balances
//    left out of the line, mixed sales marked, a call ceiling per analysis
export const RESULT_VERSION = 6;
// wallets whose left over tokens are priced with a live Jupiter quote (largest first); the rest use the pool estimate
const MAX_WALLET_QUOTES = 12;
// minutes between your exit and the median exit before "before" or "after" the crowd is said
export const TIMING_MIN_GAP = 2;
// your exit against the crowd's median exit: under half is "before", over twice is "after", but only with a real
// gap too (two exits within a couple of minutes are the same time); null when either is unknown
export function timingOf(mine, med) {
  if (mine == null || med == null || !(med > 0)) return null;
  const ratio = mine / med, gap = Math.abs(mine - med) >= TIMING_MIN_GAP;
  return gap && ratio < 0.5 ? 'before' : gap && ratio > 2 ? 'after' : 'with';
}

// wallet, mint and buyTx must be strings, minute and window numbers or numeric strings: anything else (an
// object, an array) is a clean 400, never a crash further down
const isStr = v => v == null || typeof v === 'string';
const isNumLike = v => v == null || v === '' || (typeof v === 'number' && isFinite(v)) || (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v));
export function normalizeInput(body = {}, cap = config.cohortCap) {
  if (!isStr(body.wallet) || !isStr(body.mint) || !isStr(body.buyTx) || !isNumLike(body.minute) || !isNumLike(body.window)) {
    throw new AppError('bad_input', 'The request has a field of the wrong type.', 400);
  }
  const wallet = body.wallet ? String(body.wallet).trim() : null;
  const mint = String(body.mint || '').trim();
  const buyTx = body.buyTx ? String(body.buyTx).trim() : null;
  const minute = body.minute != null && body.minute !== '' && isFinite(+body.minute) ? minuteOf(+body.minute) : null;
  const window = WINDOWS.includes(+body.window) ? +body.window : 60;
  return { wallet, mint, buyTx, minute, window, cap };
}
export function resultId(inp) {
  const sel = inp.buyTx || (inp.minute != null ? String(inp.minute) : 'largest');
  return crypto.createHash('sha1').update([inp.wallet || 'none', inp.mint, sel, inp.window, inp.cap].join('|')).digest('hex').slice(0, 20);
}

// Price line: minute candles for the first 16.7 hours after the buy (or the last 16.7 hours when the buy is
// that recent, up to the current minute), hour candles for the tail. One page holds 1000 hour candles (41.7
// days), so for an older buy the hour candles are paged back with before_timestamp until they meet the minute
// candles (at most MAX_HOUR_PAGES pages; the oldest pages never change, so they are cached for good). Returned
// oldest first as [t, close].
const MAX_HOUR_PAGES = 6;
async function loadCandles(mint, minute, now) {
  const recent = now - minute < 16 * 3600;
  const minuteBefore = recent ? minuteOf(now) : minute + 1000 * 60;
  const [m, firstHours] = await Promise.all([
    getOhlcv(mint, 'minute', { before: minuteBefore, now }).catch(() => null),
    recent ? null : getOhlcv(mint, 'hour', { now }).catch(() => null),
  ]);
  const mins = (m?.data?.attributes?.ohlcv_list || []).map(c => [c[0], c[4]]).filter(c => c[0] >= minute - 60);
  const lastMin = mins.reduce((a, c) => Math.max(a, c[0]), minute);
  let hourList = firstHours?.data?.attributes?.ohlcv_list || [];
  for (let page = 1; !recent && page < MAX_HOUR_PAGES && hourList.length; page++) {
    const oldest = hourList.reduce((a, c) => Math.min(a, c[0]), Infinity);
    // stop once the hour candles reach the minute candles, or when the token has no older candles
    if (oldest <= lastMin + 3600 || (page === 1 && (firstHours?.data?.attributes?.ohlcv_list || []).length < 1000)) break;
    const more = await getOhlcv(mint, 'hour', { before: oldest, now }).catch(() => null);
    const list = more?.data?.attributes?.ohlcv_list || [];
    if (!list.length) break;
    hourList = [...hourList, ...list];
    if (list.length < 1000) break;
  }
  const seen = new Set();
  const hours = hourList.map(c => [c[0], c[4]]).filter(c => c[0] > lastMin && !seen.has(c[0]) && seen.add(c[0]));
  const series = [...mins, ...hours].filter(c => c[1] > 0).sort((a, b) => a[0] - b[0]);
  return series;
}
// close of the candle that holds time t (the last candle starting at or before t)
export function priceAt(series, t) {
  let best = null;
  for (const c of series) { if (c[0] <= t) best = c; else break; }
  return best && t - best[0] <= 3600 ? best[1] : null;
}

const rawOf = (ui, decimals) => toRaw(Number(ui).toFixed(Math.min(decimals, 12)), decimals);

export async function analyze(input, { now = nowSec(), emit = () => {} } = {}) {
  const inp = input.cap ? input : normalizeInput(input);
  const { wallet, mint } = inp;
  const step = (key, label, extra = {}) => emit('step', { key, label, ...extra });
  const notes = [];

  step('token', 'Reading the token');
  let tok;
  try { tok = await getToken(mint); } catch (e) { if (e instanceof CgError && e.status === 404) throw new AppError('not_tracked', MESSAGES.not_tracked, 404); throw e; }
  const ta = tok?.data?.attributes;
  if (!ta) throw new AppError('not_tracked', MESSAGES.not_tracked, 404);
  const decimals = num(ta.decimals) ?? 6;
  const priceUsd = num(ta.price_usd) || 0;
  const token = { address: mint, symbol: cleanText(ta.symbol), name: cleanText(ta.name), image: ta.image_url && ta.image_url !== 'missing.png' ? ta.image_url : null, decimals, priceUsd, launchAt: null };

  // the user's buy. With a minute (every result link has one) we read only the wallet's trades in the crowd
  // window, which finds the buy in one call even for a wallet with thousands of trades. Without one (a buy
  // transaction or "the largest buy") we walk back through 30 day windows.
  let buy, fb = null, pnlRow = null, windowBuys = null;
  if (wallet) {
    step('buy', 'Finding your buy');
    const pnl = await walletPnl(wallet).catch(() => null);
    pnlRow = (pnl?.data?.attributes?.token_stats || []).find(s => s.address === mint) || null;
    if (inp.minute != null) {
      if (now - inp.minute > MAX_AGE) throw new AppError('too_old', MESSAGES.too_old, 400);
      const w0 = crowdWindow(inp.minute, inp.window, now);
      // `to` is read as an instant, so ask up to the minute after the window and keep the window's trades
      const r = await walletTrades(wallet, mint, w0.from, Math.min(minuteOf(w0.to) + 60, minuteOf(now)), { maxPages: 3, now });
      windowBuys = groupBuys(r.trades.filter(t => side(t, mint) === 'buy').map(t => buyRow(t, mint)).filter(x => x.t >= w0.from && x.t <= w0.to));
      // a buy transaction picked in the list (two buys in one minute) picks that one; else the first in the minute
      buy = pickBuy(windowBuys, inp.buyTx ? { buyTx: inp.buyTx } : { minute: inp.minute });
      if (!buy) throw new AppError('buy_not_found', MESSAGES.buy_not_found, 404);
    } else {
      fb = await findBuys(wallet, mint, { expected: pnlRow ? +pnlRow.total_buy_count || null : null, now });
      if (!fb.buys.length) throw new AppError('no_buys', MESSAGES.no_buys, 404);
      buy = pickBuy(fb.buys, { buyTx: inp.buyTx, minute: inp.minute });
      if (!buy) throw new AppError('buy_not_found', MESSAGES.buy_not_found, 404);
    }
  } else {
    if (inp.minute == null) throw new AppError('need_minute', MESSAGES.need_minute, 400);
    buy = { t: inp.minute, tx: null, usd: null, tokens: null, priceUsd: null, pool: null, dex: null };
  }
  const minute = minuteOf(buy.t);
  if (now - minute > MAX_AGE) throw new AppError('too_old', MESSAGES.too_old, 400);
  const win = crowdWindow(minute, inp.window, now);
  if (win.open) notes.push(`This window has not ended yet (it runs to ${new Date(win.end * 1000).toISOString().slice(11, 19)} UTC), so we read it up to the last second that had passed. Run it again after that for the whole crowd.`);

  // side work that does not depend on the crowd
  const poolsTask = loadPools(mint, tok, { now });
  const candlesTask = loadCandles(mint, minute, now);
  const mintTask = getMint(mint).catch(() => null);

  step('crowd', 'Finding your crowd');
  const crowd = await getCrowd(mint, win, { user: wallet, now });
  if (crowd.capped) notes.push(`This window had more than ${(crowd.pages * 300).toLocaleString('en-US')} trades. CoinGecko lists the newest first, so we read the latest ${(crowd.pages * 300).toLocaleString('en-US')} and may have missed earlier buyers: the crowd is at least this big.`);
  let followList = crowd.buyers;
  const sampled = crowd.size > inp.cap;
  if (sampled) {
    const pick = new Set(sample(crowd.buyers.map(b => b.address), inp.cap, seededRandom(mint + minute + inp.window)));
    followList = crowd.buyers.filter(b => pick.has(b.address));
    notes.push(`We followed ${inp.cap} of ${crowd.size} wallets, picked at random so the mix is fair.`);
  }
  emit('crowd', { size: crowd.size, followed: followList.length, sampled, trades: crowd.trades, sellsInWindow: crowd.sellsInWindow, notFollowed: crowd.buyers.filter(b => !followList.includes(b)).map(b => b.address) });

  // chain balances: one getMultipleAccounts per 100 wallets
  const mintInfo = await mintTask;
  let bal = null;
  if (mintInfo) {
    try { bal = await balances([...followList.map(b => b.address), ...(wallet ? [wallet] : [])], mint, mintInfo.program); }
    catch { bal = null; }
  }
  if (!bal) notes.push('We could not read balances on Solana, so fates come from trades only.');
  const chainUi = a => (bal && bal.has(a) ? bal.get(a).ui : null);

  step('follow', `Following ${followList.length} wallets`, { done: 0, total: followList.length });
  let done = 0;
  // the call ceiling for one analysis: past it, no crowd wallet reads another 30 day window
  const scope = usageScope.getStore();
  const canRead = () => !scope || scope.cg < config.callsPerAnalysis;
  const wallets = await mapLimit(followList, 6, async b => {
    let row;
    try {
      const f = await followWallet(b.address, mint, win.from, { chainBalance: chainUi(b.address), now, buyUntil: win.to, inWindow: b, canRead });
      row = { address: b.address, ...f, firstBuyT: f.firstBuyT ?? b.firstBuyT, error: null };
    } catch (e) {
      if (e instanceof CgError && e.code === 'budget') throw e;
      row = { address: b.address, fate: 'unknown', usdIn: b.usd || 0, usdOut: 0, tokIn: b.tokens || 0, tokOut: 0, left: 0, pos: 0, endT: null, firstBuyT: b.firstBuyT, trades: 0, botLike: false, error: 'read failed' };
    }
    // time held: from the wallet's own first buy in the window to the sale that closed the bag
    row.minutesToExit = row.fate === 'sold_all' && row.endT != null ? Math.max(0, row.endT - (row.firstBuyT ?? minute)) / 60 : null;
    row.exitMultiple = row.usdIn > 0 && row.fate === 'sold_all' ? row.usdOut / row.usdIn : null;
    row.valueNow = row.left * priceUsd;
    done++;
    emit('dot', publicWallet(row));
    if (done % 5 === 0 || done === followList.length) step('follow', `Following ${followList.length} wallets`, { done, total: followList.length });
    return row;
  });

  const P = await poolsTask;
  token.launchAt = P.launchAt;
  token.launchKind = P.launchKind;
  token.launchDex = P.launchDex;
  const vctx = { pools: P.pools, solUsd: P.solUsd, poolsOk: P.ok };
  const estimateOnly = { ...vctx, estimateOnly: true };

  // what the left over tokens of each holding wallet pay now
  step('value', 'Checking what the bags pay now');
  const holders = wallets.filter(w => w.left > 0).sort((a, b) => b.valueNow - a.valueNow);
  let quoted = 0;
  const later = [];
  for (const w of holders) {
    const raw = rawOf(w.left, decimals);
    const live = quoted < MAX_WALLET_QUOTES && w.valueNow >= 1;
    if (live) quoted++;
    if (!live) { later.push(w); continue; }
    const v = await sellNow(mint, raw, decimals, vctx).catch(() => null);
    w.sellNowUsd = v?.usd ?? null;
    w.sellNowEstimate = v ? !!v.estimate : true;
    if (v && !v.estimate && v.usd != null && w.valueNow > 0) w.liveRatio = v.usd / w.valueNow;
  }
  // bags beyond the live quotes: priced at the lowest quote to spot ratio seen in the live quotes of this same
  // analysis (those bags are bigger, so their price impact is at least as large), else with the pool estimate
  const ratios = holders.map(w => w.liveRatio).filter(x => x > 0 && isFinite(x));
  const liveRatio = ratios.length ? Math.min(1, ...ratios) : null;
  for (const w of later) {
    if (liveRatio != null) { w.sellNowUsd = w.valueNow * liveRatio; w.sellNowEstimate = true; continue; }
    const v = await sellNow(mint, rawOf(w.left, decimals), decimals, estimateOnly).catch(() => null);
    w.sellNowUsd = v?.usd ?? null;
    w.sellNowEstimate = v ? !!v.estimate : true;
  }
  for (const w of wallets) {
    if (w.left <= 0) { w.sellNowUsd = 0; w.sellNowEstimate = false; }
    // a bag still held whose sell value is unknown has no result (rather than counting it as worth nothing)
    const heldValueUnknown = w.left > 0 && w.sellNowUsd == null;
    w.result = w.usdIn > 0 && w.fate !== 'unknown' && !heldValueUnknown ? ((w.usdOut || 0) + (w.sellNowUsd || 0)) / w.usdIn : null;
  }
  if (later.length) notes.push(liveRatio != null
    ? `${later.length} smaller ${later.length === 1 ? 'bag' : 'bags'} held by crowd wallets when this was read ${later.length === 1 ? 'is' : 'are'} estimated at the same ratio to the token price then as the live Jupiter quotes for the bigger bags (${(liveRatio * 100).toFixed(1)}%), not quoted one by one.`
    : `${later.length} ${later.length === 1 ? 'bag' : 'bags'} held by crowd wallets when this was read ${later.length === 1 ? 'is' : 'are'} valued with a rough pool estimate, not a Jupiter quote.`);

  const summary = summarize(wallets, { crowdSize: crowd.size });
  const withBots = summarize(wallets, { crowdSize: crowd.size, includeBots: true });
  if (summary.unknown) notes.push(`We could not follow ${summary.unknown} ${summary.unknown === 1 ? 'wallet' : 'wallets'}.`);
  const cutN = wallets.filter(w => w.cut).length;
  if (cutN) notes.push(`${cutN} ${cutN === 1 ? 'wallet was' : 'wallets were'} still holding when this analysis reached its limit of ${config.callsPerAnalysis.toLocaleString('en-US')} CoinGecko calls, so we stopped following ${cutN === 1 ? 'it' : 'them'} there: ${cutN === 1 ? 'it shows' : 'they show'} what ${cutN === 1 ? 'it' : 'they'} paid and no exit.`);
  const cappedN = wallets.filter(w => w.capped).length;
  if (cappedN) notes.push(`${cappedN} ${cappedN === 1 ? 'wallet has' : 'wallets have'} more trades in this token than we read (CoinGecko lists the newest first), so we could not see the bag ${cappedN === 1 ? 'it' : 'they'} bought here. They show what they paid in this window and no exit.`);
  if (summary.smallCrowd && crowd.size) notes.push('Small crowd: treat these as a story, not a statistic.');
  // anomalous trades among the trades behind people's figures (bots and wallets we could not follow left out)
  const usedFor = wallets.filter(w => !w.botLike && !w.capped && w.fate !== 'unknown');
  const anomalous = usedFor.reduce((a, w) => a + (w.anomalous || 0), 0);
  const usedTrades = usedFor.reduce((a, w) => a + (w.trades || 0), 0);
  if (anomalous) notes.push(`${anomalous.toLocaleString('en-US')} of the ${usedTrades.toLocaleString('en-US')} trades we used for people's figures ${anomalous === 1 ? 'is' : 'are'} flagged as anomalous by CoinGecko; they are included.`);
  const partly = wallets.filter(w => w.exitSeenPartly && !w.botLike).length;
  // tense free: a saved result is read long after, and its balances are from when it ran
  if (partly) notes.push(`${partly} ${partly === 1 ? 'seller' : 'sellers'} held nothing when this was read, but we saw only part of ${partly === 1 ? 'its' : 'their'} sales: counted as sold, and left out of the median time and median result.`);

  // price line
  const series = await candlesTask;
  // CoinGecko candles come from the most traded pool, which for a pump.fun token opens only at graduation: a
  // minute on the launch curve has no candle. Without a buy of your own, the window's own buys then give the price
  // (their volume weighted average), and the later candles still draw the line.
  const candlePrice = priceAt(series, minute + 59);
  let buyPrice = buy.priceUsd || candlePrice || null, priceBasis = buy.priceUsd ? 'your_buy' : candlePrice ? 'candle' : null;
  if (!buyPrice && crowd.avgBuyPriceUsd > 0) { buyPrice = crowd.avgBuyPriceUsd; priceBasis = 'window_trades'; }
  if (!wallet && priceBasis === 'window_trades') notes.push('No CoinGecko candle covers this minute (candles come from the most traded pool, which can open later, for example when a pump.fun token leaves its launch curve). The price that minute is the average price of the buys in this window instead.');
  else if (!wallet && !buyPrice) notes.push('No CoinGecko candle covers this minute and nobody bought in it, so the price that minute is unknown.');
  const price = { buyPriceUsd: buyPrice, basis: priceBasis, series: buyPrice ? series.map(([t, c]) => [t, c / buyPrice]) : [], now: buyPrice ? priceUsd / buyPrice : null };
  emit('price', { points: price.series.length, now: price.now });

  // you
  let you = null;
  if (wallet) {
    // the bag is what you bought in this window. With a minute, your wallet is followed like a crowd wallet,
    // from the window start (a wallet with more trades than we read comes out "unknown"); otherwise from the
    // trades findBuys read (oldest first)
    let f, userTrades, tradesRead, capped;
    if (fb) {
      userTrades = fb.trades.filter(t => unix(t.block_timestamp) >= win.from);
      f = follow(userTrades, chainUi(wallet), mint, { buyUntil: win.to });
      tradesRead = fb.trades.length; capped = fb.capped;
    } else {
      const inWin = windowBuys.filter(x => x.t >= win.from && x.t <= win.to + 59);
      const inWindow = { usd: inWin.reduce((a, x) => a + (x.usd || 0), 0), tokens: inWin.reduce((a, x) => a + (x.tokens || 0), 0), firstBuyT: inWin.length ? Math.min(...inWin.map(x => x.t)) : buy.t };
      const fu = await followWallet(wallet, mint, win.from, { chainBalance: chainUi(wallet), now, maxPages: 3, buyUntil: win.to, inWindow, keepTrades: true, liveEnd: true });
      f = fu; userTrades = fu.list; tradesRead = fu.trades; capped = fu.capped;
    }
    const b = bal && bal.get(wallet);
    you = {
      fate: f.fate, exitSeenPartly: f.exitSeenPartly, usdIn: f.usdIn, usdOut: f.usdOut, tokIn: f.tokIn, tokOut: f.tokOut, left: f.left,
      balance: b ? b.ui : null, balanceRaw: b ? b.raw : null,
      minutesToExit: f.fate === 'sold_all' && f.endT != null ? Math.max(0, f.endT - (f.firstBuyT ?? minute)) / 60 : null,
      endT: f.fate === 'sold_all' && f.endT != null ? f.endT : null,
      exitMultiple: f.usdIn > 0 && f.fate === 'sold_all' ? f.usdOut / f.usdIn : null,
      trades: tradesRead, ...buyCount(fb, pnlRow, windowBuys), pnl: pnlRow ? { realizedUsd: num(pnlRow.realized_pnl_usd), unrealizedUsd: num(pnlRow.unrealized_pnl_usd), buyCount: pnlRow.total_buy_count, sellCount: pnlRow.total_sell_count, totalBuyUsd: num(pnlRow.total_buy_usd), totalSellUsd: num(pnlRow.total_sell_usd) } : null,
      activeTrader: tradesRead >= 60 || !!capped,
      // a sale also took tokens from outside this bag (older buys, or a buy again before it closed)
      mixedSales: !!f.mixedSales,
      sellNow: null, ifYouSoldWithThem: null, ifYouHeld: null, timing: null, transfers: null, sells: [],
    };
    // the sales of this bag (up to the one that closed it), newest first
    const bagEnd = f.endT ?? Infinity;
    you.sells = f.fate === 'unknown' ? [] : userTrades.filter(t => t.from_token_address === mint && unix(t.block_timestamp) <= bagEnd).reverse().slice(0, 50).map(t => ({ t: unix(t.block_timestamp), tx: t.tx_hash, usd: num(t.volume_in_usd), tokens: +t.from_token_amount }));
    if (f.fate === 'unknown') { you.usdIn = f.usdIn || buy.usd; you.tokIn = f.tokIn || buy.tokens; you.usdOut = null; you.tokOut = null; }
    // every buy of yours in the window was half of a transaction that also sold the token (a swap routed
    // through it, or an arbitrage): no bag was held, and the page says so instead of "could not follow"
    if (f.fate === 'unknown' && !capped && !(f.tokIn > 0) && f.passThrough > 0) you.passedThrough = true;
    if (f.left > 0) {
      const leftRaw = b && BigInt(b.raw) > 0n ? (BigInt(b.raw) < rawOf(f.left, decimals) ? BigInt(b.raw) : rawOf(f.left, decimals)) : rawOf(f.left, decimals);
      you.sellNow = await sellNow(mint, leftRaw, decimals, vctx).catch(() => null);
      you.valueNowSpot = f.left * priceUsd;
    }
    if (f.fate === 'sold_all' && f.tokIn > 0) {
      you.ifYouHeld = await sellNow(mint, rawOf(f.tokIn, decimals), decimals, vctx).catch(() => null);
      you.timing = timingOf(you.minutesToExit, summary.medianMinutesToExit);
    }
    // the median seller's result applied to your bag, so it agrees with the crowd tile next to it (only with 3 or
    // more sellers: the median of two describes neither of them)
    if (summary.medianExitMultiple != null && (summary.medianSellers ?? 0) >= 3 && f.usdIn > 0) {
      you.ifYouSoldWithThem = { usd: f.usdIn * summary.medianExitMultiple, multiple: summary.medianExitMultiple, atMinute: summary.medianMinutesToExit };
    }
    if (f.fate === 'moved') {
      const tr = await getTransfers(wallet, mint).catch(() => null);
      you.transfers = (tr?.data || []).map(d => d.attributes).filter(t => t && unix(t.block_timestamp) >= win.from).slice(0, 20)
        .map(t => ({ t: unix(t.block_timestamp), tx: t.tx_hash, direction: t.direction, amount: num(t.amount), from: t.from_address, to: t.to_address }));
    }
  }

  // exit queue
  step('queue', 'Lining up the exit queue');
  let queue = null, queueHidden = null;
  if (!P.pools.length) queueHidden = 'This token has no SOL, USDC or USDT pool, so there is no exit queue to show.';
  else {
    try {
      const th = await getTopHolders(mint);
      if (!th?.data?.attributes?.holders?.length) queueHidden = 'CoinGecko has no holder list for this token yet.';
      else {
        const { userRaw, hypothetical, otherBuys } = queueBag(you, priceUsd, decimals);
        queue = await buildQueue(th, { mint, priceUsd, decimals, pools: P.pools, poolAddresses: P.poolAddresses, user: wallet, userRaw, solUsd: P.solUsd, poolsOk: P.ok });
        if (queue.you) { queue.you.hypothetical = hypothetical; queue.you.otherBuys = otherBuys; queue.you.bagFate = you ? you.fate : null; }
        queue.sentence = queueSentence(queue, token.symbol);
      }
    } catch (e) {
      if (e instanceof CgError && e.code === 'budget') throw e;
      queueHidden = 'The holder list could not be read right now.';
    }
  }

  const r = {
    v: RESULT_VERSION,
    asOf: now, wallet: wallet || null, mint, token,
    buy: { ...buy, minute, minutesAfterLaunch: token.launchAt != null ? (minute - token.launchAt) / 60 : null, since: sinceWords(token) },
    window: win,
    crowd: { ...summary, withBots, trades: crowd.trades, sellsInWindow: crowd.sellsInWindow, capped: crowd.capped, notFollowed: crowd.buyers.filter(b => !followList.includes(b)).map(b => b.address), wallets: wallets.map(publicWallet) },
    you,
    tokenOnly: wallet ? null : { multipleNow: price.now },
    pools: P.pools.map(p => ({ address: p.address, name: p.name, dex: p.dex, quote: p.quoteSymbol, quoteBalance: p.quoteBalance, quoteUsd: p.quoteUsd, baseBalance: p.baseBalance })),
    solUsd: P.solUsd, solUsdSource: P.solSource,
    price,
    queue, queueHidden,
    notes,
  };
  r.headline = headline(r).sentence;
  return r;
}

// The bag put in the exit queue line: what the wallet holds now, or, for a bag it sold, that bag as if kept. A
// bag that is gone but left dust (under 1 percent of the bag, or worth under a cent) is not a holding: a sold
// bag then gets the line as if kept, instead of a line for the dust. A moved or unclear bag is left out.
export function queueBag(you, priceUsd, decimals) {
  let userRaw = null, hypothetical = false, otherBuys = false;
  const gone = !!you && (you.fate === 'sold_all' || you.fate === 'unknown' || you.fate === 'moved');
  const dust = gone && you.balance != null && ((priceUsd > 0 && you.balance * priceUsd < 0.01) || (you.tokIn > 0 && you.balance < 0.01 * you.tokIn));
  if (you && !dust && you.balanceRaw && BigInt(you.balanceRaw) > 0n) {
    userRaw = you.balanceRaw;
    // the line holds what the wallet has now; when the bag from that minute is gone (or unclear), or the wallet
    // holds clearly more than what is left of it (it bought again later), that includes tokens from other buys,
    // and the queue sentence says so
    otherBuys = gone || (you.left > 0 && you.balance != null && you.balance > you.left * 1.02);
  } else if (you && you.fate === 'sold_all' && you.tokIn > 0) { userRaw = rawOf(you.tokIn, decimals).toString(); hypothetical = true; }
  return { userRaw, hypothetical, otherBuys };
}

// what "N minutes after ..." counts from: the launch, or the graduation when the bonding curve pool is not seen
export const sinceWords = token => (token.launchKind === 'graduation' ? (token.launchDex ? `trading opened on ${token.launchDex}` : 'trading opened on a public pool') : 'launch');

// Buys of this token by the wallet, one per transaction: our own count when the scan saw every buy leg
// CoinGecko counts, else CoinGecko's count of buy legs (a swap routed through two pools is two of them). With
// neither (a result link reads only the window), the count is the buys in the window and says so.
// Returns { buys, buysAreLegs, buysInWindowOnly }.
export function buyCount(fb, pnlRow, windowBuys) {
  const cgCount = pnlRow && +pnlRow.total_buy_count > 0 ? +pnlRow.total_buy_count : null;
  if (fb && (cgCount == null || fb.legs >= cgCount)) return { buys: fb.buys.length, buysAreLegs: false, buysInWindowOnly: false };
  if (cgCount != null) return { buys: cgCount, buysAreLegs: true, buysInWindowOnly: false };
  return { buys: fb ? fb.buys.length : windowBuys.length, buysAreLegs: false, buysInWindowOnly: !fb };
}

const r6 = x => (x == null ? null : round(x, 6));
export const publicWallet = w => ({
  address: w.address, fate: w.fate, botLike: !!w.botLike, router: !!w.router, exitSeenPartly: !!w.exitSeenPartly,
  usdIn: r6(w.usdIn), usdOut: r6(w.usdOut), tokIn: r6(w.tokIn), tokOut: r6(w.tokOut), left: r6(w.left),
  valueNow: r6(w.valueNow), sellNowUsd: r6(w.sellNowUsd), sellNowEstimate: !!w.sellNowEstimate,
  minutesToExit: r6(w.minutesToExit), exitMultiple: r6(w.exitMultiple), result: r6(w.result),
  trades: w.trades, capped: !!w.capped, firstBuyT: w.firstBuyT, endT: w.endT ?? null, error: w.error || null,
});
