// Crowd replay: where each followed wallet stood at a moment after the buy minute. Pure functions with no DOM,
// shared by the page (replay.js) and the tests.
//
// What we know about time: a seller's bag closed at the transaction that sold the last of it (endT). Before that
// moment the wallet still held the bag; after it the wallet sits in its final group (came out ahead or sold at a
// loss, which its closing sale decided). For a bag that moved away, a seller whose sales we saw only in part, or a
// wallet we could not follow, the moment is unknown, so it keeps its final group the whole time and the page
// says so. Partial sales are not replayed: a wallet that sold part is "still holding" the whole time, as it is now.

// the replay starts this many seconds after the buy minute (the time axis is logarithmic, so it cannot start at 0)
export const REPLAY_START = 30;

// seconds after the minute when this wallet's bag closed, or null when that moment is unknown
export function exitAt(w, minute) {
  if (!w || w.fate !== 'sold_all' || w.exitSeenPartly || w.endT == null || !isFinite(w.endT)) return null;
  return w.endT - minute;
}

// the group of a wallet at t seconds after the minute, given its final group
export function groupAt(w, finalGroup, t, minute) {
  if (finalGroup !== 'ahead' && finalGroup !== 'loss') return finalGroup;
  const x = exitAt(w, minute);
  return x != null && x > t ? 'holding' : finalGroup;
}

// seconds after the minute when your own bag closed: your sale came minutesToExit after your buy
export function youExitAt(r) {
  const y = r && r.you;
  if (!y || y.fate !== 'sold_all' || y.exitSeenPartly || y.minutesToExit == null || !isFinite(y.minutesToExit)) return null;
  return y.minutesToExit * 60 + Math.max(0, (r.buy.t || r.buy.minute) - r.buy.minute);
}
export function youGroupAt(r, finalGroup, t) {
  if (finalGroup !== 'ahead' && finalGroup !== 'loss') return finalGroup;
  const x = youExitAt(r);
  return x != null && x > t ? 'holding' : finalGroup;
}

// slider position (0 to 1) to seconds after the minute, on a log scale from REPLAY_START to tMax, and back
export function timeAt(p, tMax, t0 = REPLAY_START) {
  const q = Math.max(0, Math.min(1, +p || 0));
  if (!(tMax > t0)) return Math.max(t0, tMax || t0);
  return t0 * Math.pow(tMax / t0, q);
}
export function posOf(t, tMax, t0 = REPLAY_START) {
  if (!(tMax > t0)) return 1;
  if (!(t > t0)) return 0;
  return Math.min(1, Math.log(t / t0) / Math.log(tMax / t0));
}

// the price multiple at an absolute time: the close of the last candle at or before it (series oldest first,
// [t, multiple]); null before the first candle
export function multipleAt(series, absT) {
  let best = null;
  for (const p of series || []) { if (p[0] <= absT) best = p; else break; }
  return best ? best[1] : null;
}

// counts at t: items are { w, group (final), bot }; bots count only when shown
export function snapshotAt(items, t, minute, { showBots = false } = {}) {
  const counts = { ahead: 0, loss: 0, holding: 0, neutral: 0 };
  let people = 0;
  for (const it of items) {
    if (it.bot && !showBots) continue;
    const g = groupAt(it.w, it.group, t, minute);
    if (counts[g] != null) counts[g]++;
    people++;
  }
  return { counts, sold: counts.ahead + counts.loss, total: people };
}

// the moments when the crowd changes: every known exit in the range, sorted (for the strip's tick marks)
export function exitMoments(items, minute, { showBots = false } = {}) {
  const out = [];
  for (const it of items) {
    if (it.bot && !showBots) continue;
    if (it.group !== 'ahead' && it.group !== 'loss') continue;
    const x = exitAt(it.w, minute);
    if (x != null) out.push({ t: Math.max(REPLAY_START, x), group: it.group });
  }
  return out.sort((a, b) => a.t - b.t);
}

// how many bags (people, plus bots when shown) never get a known moment and so stay where they end
export function timelessCount(items, minute, { showBots = false } = {}) {
  return items.filter(it => (showBots || !it.bot) && it.group === 'neutral').length
    + items.filter(it => (showBots || !it.bot) && (it.group === 'ahead' || it.group === 'loss') && exitAt(it.w, minute) == null).length;
}
