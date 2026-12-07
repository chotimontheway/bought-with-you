// "Who bought the top": the minute a token traded at its highest price, found from CoinGecko candles of its most
// traded pool. Hour candles (1000 per call, paged back up to 180 days) find the peak hour; the 60 minute candles of
// that hour find the minute. A closed page never changes, so it is cached for good. That minute then opens as a
// normal crowd without a wallet: everyone who bought at the top, and what each one did next.
import { num, cleanText, nowSec, minuteOf } from './util.mjs';
import { getToken, getOhlcv, CgError } from './coingecko.mjs';
import { MAX_AGE } from './analyze.mjs';

export const MAX_HOUR_PAGES = 5;

// the candle with the highest high among candles that traded (volume above 0) inside [from, to]; ties keep the
// earliest, since the first buyers at that price are the ones who bought the top. Candles: [t, o, h, l, c, v].
export function peakCandle(candles, { from = -Infinity, to = Infinity } = {}) {
  let best = null;
  for (const c of candles || []) {
    if (!Array.isArray(c) || c.length < 6) continue;
    const [t, , hi, , , v] = c.map(Number);
    if (!(t >= from && t <= to) || !(v > 0) || !(hi > 0)) continue;
    if (!best || hi > best[2] || (hi === best[2] && t < best[0])) best = c.map(Number);
  }
  return best;
}

export async function peakMinute(mint, { now = nowSec() } = {}) {
  let tok;
  try { tok = await getToken(mint); } catch (e) { if (e instanceof CgError && e.status === 404) return { notTracked: true }; throw e; }
  const ta = tok?.data?.attributes;
  if (!ta) return { notTracked: true };
  const token = { address: mint, symbol: cleanText(ta.symbol), name: cleanText(ta.name), image: ta.image_url && ta.image_url !== 'missing.png' ? ta.image_url : null, priceUsd: num(ta.price_usd) };
  // the crowd window has to be closed and inside the 180 days the crowd reader supports
  const oldest = now - MAX_AGE + 3600, newest = minuteOf(now) - 3600;
  let hours = [];
  let before = null, wholeHistory = false;
  for (let page = 0; page < MAX_HOUR_PAGES; page++) {
    const r = await getOhlcv(mint, 'hour', { before, now }).catch(e => { if (e instanceof CgError && e.code === 'budget') throw e; return null; });
    const list = r?.data?.attributes?.ohlcv_list || [];
    if (!list.length) break;
    // empty hours are filled in back to well before the first trade: a page with no trade at all is before the
    // token's history began
    if (!list.some(c => +c[5] > 0)) { wholeHistory = true; break; }
    hours = hours.concat(list);
    const first = list.reduce((a, c) => Math.min(a, c[0]), Infinity);
    // a page that is not full is the start of the token's candles: the search saw its whole history
    if (list.length < 1000) { wholeHistory = first > oldest - 3600; break; }
    if (first <= oldest) break;
    before = first;
  }
  const hour = peakCandle(hours, { from: oldest - 3600, to: newest });
  if (!hour) return { token, none: true, searchedHours: hours.length };
  // the minutes of that hour: candles before the end of the hour, 60 of them
  const m = await getOhlcv(mint, 'minute', { before: hour[0] + 3600, limit: 60, now }).catch(e => { if (e instanceof CgError && e.code === 'budget') throw e; return null; });
  const minute = peakCandle(m?.data?.attributes?.ohlcv_list || [], { from: hour[0], to: Math.min(hour[0] + 3540, newest) });
  if (!minute) return { token, none: true, searchedHours: hours.length };
  const close = minute[4];
  return {
    token,
    peak: { minute: minute[0], high: minute[2], close, volumeUsd: minute[5], multipleNow: token.priceUsd && close > 0 ? token.priceUsd / close : null },
    // the oldest hour with a trade that the search reached
    firstTradeHour: hours.filter(c => +c[5] > 0).reduce((a, c) => Math.min(a, c[0]), Infinity),
    searchedHours: hours.length,
    wholeHistory,
  };
}
