// Crowd check-in: a saved crowd read again on Solana. Every followed wallet's balance of the token is read in one
// RPC call per 100 wallets and compared with what the result saw: did the wallets still holding their bag keep
// it, and do sellers hold the token again? Plus today's price from CoinGecko (one call, cached for a minute) and,
// for the analysed wallet, its balance and a live Jupiter quote for it. Nothing is written; no trades are read,
// so a check costs about 1 CoinGecko call however big the crowd is.
import { num, cleanText, nowSec, round } from './util.mjs';
import { getToken, budgetProblem } from './coingecko.mjs';
import { getMint, balances } from './solana.mjs';
import { rawQuote, quoteSummary } from './jupiter.mjs';

// a bag counts as kept above 98% of what was left, and as gone below 2% (the same line as "sold everything")
export const KEPT = 0.98;
export const GONE = 0.02;

// what a followed wallet did since the result was saved, from its saved fate and bag and its balance now.
// Returns one of: kept, part, gone (it was holding), back (it had sold or moved the bag and holds the token
// again now), out (it had nothing of the bag and holds nothing now), unknown (no balance now, or not followed)
export function changeOf(w, nowUi) {
  if (nowUi == null || !isFinite(nowUi) || !w || w.fate === 'unknown') return 'unknown';
  const left = +w.left || 0;
  if (left > 0) {
    if (nowUi >= left * KEPT) return 'kept';
    if (nowUi <= left * GONE) return 'gone';
    return 'part';
  }
  return nowUi > 0 ? 'back' : 'out';
}

// your own balance against the one read when the result was made
export function yourChange(then, now) {
  if (now == null || then == null || !isFinite(now) || !isFinite(then)) return 'unknown';
  if (then <= 0) return now > 0 ? 'more' : 'none';
  if (now <= then * GONE) return 'gone';
  if (now < then * KEPT) return 'less';
  if (now > then / KEPT) return 'more';
  return 'same';
}

// counts over people (bots counted apart), and the wallets whose state changed (full addresses)
export function summarizePulse(wallets, nowMap) {
  const people = { kept: 0, part: 0, gone: 0, back: 0, out: 0, unknown: 0 };
  const bots = { kept: 0, part: 0, gone: 0, back: 0, out: 0, unknown: 0 };
  const changed = [];
  let holdersThen = 0, botHoldersThen = 0;
  for (const w of wallets) {
    const nowUi = nowMap.has(w.address) ? nowMap.get(w.address) : null;
    const ch = changeOf(w, nowUi);
    (w.botLike ? bots : people)[ch]++;
    if ((+w.left || 0) > 0) { if (w.botLike) botHoldersThen++; else holdersThen++; }
    if (ch === 'part' || ch === 'gone' || ch === 'back') changed.push({ address: w.address, botLike: !!w.botLike, change: ch, then: round(+w.left || 0, 6), now: round(nowUi, 6), fate: w.fate });
  }
  // the biggest moves first: holders who left, then those who trimmed, then sellers back in
  const rank = { gone: 0, part: 1, back: 2 };
  changed.sort((a, b) => rank[a.change] - rank[b.change] || (a.botLike - b.botLike) || (b.then - a.then) || (b.now - a.now));
  return { people, bots, holdersThen, botHoldersThen, changed };
}

// the whole check for one saved result
export async function pulseFor(r, { now = nowSec(), solPrice = null } = {}) {
  const mint = r.mint;
  const wallets = (r.crowd?.wallets || []).filter(w => w && w.address);
  const notes = [];
  const mi = await getMint(mint).catch(() => null);
  if (!mi) {
    const e = new Error('We could not read this token on Solana right now. Please try again in a minute.');
    e.status = 503; e.code = 'rpc';
    throw e;
  }
  const owners = [...wallets.map(w => w.address), ...(r.wallet ? [r.wallet] : [])];
  let bal;
  try { bal = await balances(owners, mint, mi.program); }
  catch {
    const e = new Error('Solana did not answer just now. Please try again in a minute.');
    e.status = 503; e.code = 'rpc';
    throw e;
  }
  const nowMap = new Map([...bal].map(([k, v]) => [k, v.ui]));
  const sum = summarizePulse(wallets, nowMap);

  // price now (CoinGecko, cached for a minute); never fatal
  let priceNow = null;
  if (!budgetProblem()) {
    const tok = await getToken(mint).catch(() => null);
    priceNow = num(tok?.data?.attributes?.price_usd);
  }
  if (priceNow == null) notes.push('Today\'s price could not be read from CoinGecko just now.');
  const priceThen = num(r.token?.priceUsd);
  const buyPrice = num(r.price?.buyPriceUsd);

  // you: balance then and now, and what it sells for now (a live Jupiter quote, no fallback)
  let you = null;
  if (r.wallet) {
    const b = bal.get(r.wallet);
    const nowUi = b ? b.ui : null;
    const thenUi = r.you ? num(r.you.balance) : null;
    you = { then: thenUi, now: nowUi, change: yourChange(thenUi, nowUi), sellNow: null };
    if (b && BigInt(b.raw) > 0n) {
      try {
        const q = quoteSummary(await rawQuote(mint, b.raw));
        const usd = solPrice ? q.outSol * solPrice : null;
        you.sellNow = { sol: q.outSol, usd, priceImpactPct: q.priceImpactPct, route: q.route };
      } catch { notes.push('Jupiter gave no sell quote for your balance just now.'); }
    }
  }

  return {
    id: r.id, mint, symbol: cleanText(r.token?.symbol), savedAt: r.asOf, checkedAt: now,
    followed: wallets.length,
    price: { then: priceThen, now: priceNow, changeSinceSaved: priceThen > 0 && priceNow != null ? priceNow / priceThen : null, multipleOfBuy: buyPrice > 0 && priceNow != null ? priceNow / buyPrice : null },
    ...sum,
    you,
    notes,
  };
}
