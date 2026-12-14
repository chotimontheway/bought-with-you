// Crowd replay: a play button and a scrubber under the crowd. Moving through time (log scale, from 30 seconds after
// the buy minute to the moment of the data) moves each seller's dot from "Still holding" into its final group at
// the moment its bag closed, while the strip shows the price line and where the playhead is. At the end of the
// strip the crowd is exactly the finished result again. All of it comes from the result already on the page: no
// new data is read.
import { s, h, icon, fmtDuration, fmtMultiple, fmtUsd, fmtTokens, plural, announce, reducedMotion, TIME_TICKS } from './ui.js';
import { REPLAY_START, timeAt, posOf, multipleAt, snapshotAt, exitMoments, groupAt, youGroupAt, youExitAt, timelessCount } from './replay-model.js';

const X_TICKS = TIME_TICKS;
const PLAY_MS = 9000;
// slider positions: arrow keys move 1% of the (log) time range, Page Up and Page Down 10%
const STEPS = 100;

const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
// the end of the replay is the moment of the data: "Now" for a fresh result, "At the save" for an example or a
// result saved a while ago (its balances and price are from then)
export const momentWords = (sec, end, tw = null) => (end ? (tw && tw.saved ? 'At the save' : 'Now') : `${cap(fmtDuration(sec / 60))} after the buy`);

export function mountReplay({ r, tw = null, items, crowd, st, youFinal, applyFinal, sym, onGroups = () => {} }) {
  const minute = r.buy.minute;
  const tMax = Math.max(REPLAY_START * 2, (r.asOf || minute) - minute);
  const saved = !!(tw && tw.saved);
  const toEnd = saved ? 'Play the crowd from the buy minute to the save' : 'Play the crowd from the buy minute to now';
  const series = (r.price?.series || []).filter(p => p[1] > 0);
  const base = r.price?.buyPriceUsd || null;
  const bagTokens = r.you ? (r.you.tokIn || r.buy.tokens || null) : null;
  const state = { p: 1, playing: false, raf: 0, sig: '', t0: 0, p0: 0, W: 0 };

  const playBtn = h('button', { type: 'button', class: 'btn btn-ink btn-sm replay-play', 'aria-label': toEnd }, icon('play'), h('span', {}, 'Replay'));
  const range = h('input', { type: 'range', min: '0', max: String(STEPS), step: '1', value: String(STEPS), class: 'replay-range', 'aria-label': 'Moment after the buy' });
  const svg = s('svg', { class: 'replay-svg', 'aria-hidden': 'true', focusable: 'false' });
  const track = h('div', { class: 'replay-track' }, svg, range);
  const when = h('p', { class: 'replay-when' });
  const counts = h('p', { class: 'replay-counts' });
  const money = h('p', { class: 'replay-money' });
  const timeless = timelessCount(items, minute, { showBots: st.showBots });
  // shown under the crowd: what the replay can and cannot know
  const note = h('p', { class: 'replay-note' }, `Replay: each seller moves to its group at the moment its last sale landed. ${timeless ? `${timeless === 1 ? '1 wallet stays in its final group' : `${timeless} wallets stay in their final group`} the whole time, because we cannot see when ${timeless === 1 ? 'its' : 'their'} tokens left. ` : ''}A wallet that sold only part counts as still holding.`);
  const el = h('div', { class: 'replay', role: 'group', 'aria-label': 'Replay the crowd over time' },
    h('div', { class: 'replay-top' }, playBtn, h('div', { class: 'replay-read', 'aria-live': 'off' }, when, counts)),
    track, money);

  // Section: the strip (price line on the same log time scale as the slider, exit marks, playhead)
  let geo = null;
  const drawStrip = () => {
    const W = Math.max(240, Math.round(track.clientWidth || 600));
    state.W = W;
    const H = 74, m = { l: 6, r: 6, t: 8, b: 20 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const X = t => m.l + posOf(t, tMax) * pw;
    // candles from the buy minute on; the ones inside the first 30 seconds sit at the strip's left edge
    const pts = series.filter(p => p[0] >= minute && p[0] - minute <= tMax).map(p => [Math.max(REPLAY_START, p[0] - minute), p[1]]);
    const ys = [1, ...pts.map(p => p[1])];
    const lo = Math.log2(Math.min(...ys)) - 0.15, hi = Math.log2(Math.max(...ys)) + 0.15;
    const Y = v => m.t + (1 - (Math.log2(v) - lo) / Math.max(0.01, hi - lo)) * ph;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.replaceChildren();
    // a tick label is drawn only when it clears the previous one (about 6.5 px per character at this size
    // plus a gap), so narrow strips on phones drop labels instead of running them together
    let lastRight = -Infinity;
    for (const [v, t] of X_TICKS) {
      if (v < REPLAY_START || v > tMax) continue;
      const x = X(v);
      svg.append(s('line', { x1: x, x2: x, y1: m.t, y2: m.t + ph, class: 'grid-line' }));
      const half = t.length * 3.25;
      if (x > 18 && x < W - 18 && x - half >= lastRight + 10) {
        svg.append(s('text', { x, y: H - 5, 'text-anchor': 'middle', class: 'axis-t small' }, t));
        lastRight = x + half;
      }
    }
    svg.append(s('line', { x1: m.l, x2: m.l + pw, y1: Y(1), y2: Y(1), class: 'base-line' }));
    svg.append(s('text', { x: m.l + 4, y: Y(1) - 4, class: 'axis-t small b' }, r.wallet ? '1x your buy' : '1x that minute'));
    if (pts.length > 1) {
      const d = 'M' + pts.map(p => `${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join('L');
      svg.append(s('path', { d: d + `L${X(pts[pts.length - 1][0]).toFixed(1)} ${m.t + ph}L${X(pts[0][0]).toFixed(1)} ${m.t + ph}Z`, class: 'price-area' }));
      svg.append(s('path', { d, class: 'price-line thin' }));
    }
    const ex = exitMoments(items, minute, { showBots: st.showBots });
    const marks = s('g', {});
    for (const e of ex) marks.append(s('circle', { cx: X(Math.min(tMax, e.t)).toFixed(1), cy: m.t + ph - 3, r: 3, class: `d ring ${e.group}` }));
    const yx = youExitAt(r);
    if (yx != null && youFinal) marks.append(s('circle', { cx: X(Math.max(REPLAY_START, Math.min(tMax, yx))), cy: m.t + ph - 3, r: 4.5, class: 'you-dot replay-you' }));
    svg.append(marks);
    // the part of the strip already played is dimmed less than the rest
    const shade = s('rect', { x: m.l, y: m.t, width: 0, height: ph, class: 'replay-shade' });
    const head = s('line', { x1: 0, x2: 0, y1: m.t - 4, y2: m.t + ph + 2, class: 'replay-head' });
    const knob = s('circle', { r: 5, class: 'replay-knob' });
    svg.append(shade, head, knob);
    geo = { X, Y, m, pw, ph, shade, head, knob };
    range.style.setProperty('left', `${m.l}px`);
    range.style.setProperty('width', `${pw}px`);
    paintHead();
  };
  const paintHead = () => {
    if (!geo) return;
    const t = timeAt(state.p, tMax);
    const x = geo.m.l + state.p * geo.pw;
    geo.head.setAttribute('x1', x.toFixed(1)); geo.head.setAttribute('x2', x.toFixed(1));
    geo.shade.setAttribute('x', x.toFixed(1)); geo.shade.setAttribute('width', Math.max(0, geo.m.l + geo.pw - x).toFixed(1));
    const mult = state.p >= 1 && r.price?.now > 0 ? r.price.now : multipleAt(series, minute + t);
    if (mult > 0) { geo.knob.setAttribute('cx', x.toFixed(1)); geo.knob.setAttribute('cy', geo.Y(mult).toFixed(1)); geo.knob.setAttribute('visibility', 'visible'); }
    else geo.knob.setAttribute('visibility', 'hidden');
  };

  // Section: the words under the play button
  const words = () => {
    const end = state.p >= 1;
    const t = end ? tMax : timeAt(state.p, tMax);
    const snap = snapshotAt(items, t, minute, { showBots: st.showBots });
    const who = st.showBots ? 'wallets' : 'people';
    when.textContent = momentWords(t, end, tw) + (end ? `, ${fmtDuration(tMax / 60)} after the buy` : '');
    counts.replaceChildren(
      h('b', {}, `${snap.sold} of ${snap.total}`), ` ${who} ${end && !saved ? 'have' : 'had'} sold everything`,
      snap.sold ? ` (${snap.counts.ahead} ahead, ${snap.counts.loss} at a loss)` : '', `. ${snap.counts.holding} ${end && !saved ? 'still hold' : 'still held'}.`);
    const mult = end && r.price?.now > 0 ? r.price.now : multipleAt(series, minute + t);
    const parts = [];
    if (mult > 0) parts.push(h('span', {}, 'Price ', end ? (saved ? 'at the save' : 'now') : 'then', ': ', h('b', {}, fmtMultiple(mult)), r.wallet ? ' your buy price.' : ' the price that minute.'));
    if (r.you) {
      const yx = youExitAt(r);
      if (yx != null && yx <= t) parts.push(h('span', {}, ` You had sold by then, for ${fmtUsd(r.you.usdOut)}.`));
      else if (mult > 0 && base > 0 && bagTokens > 0) {
        // at the end the value at today's price stands next to what a sale really pays (the figure in the answer
        // card), so the page never shows two "worth now" numbers without saying which is which
        const y = r.you;
        const pays = !end ? null : y.fate === 'holding' && y.sellNow && y.sellNow.usd != null && y.balance > 0 && Math.abs(y.balance - bagTokens) <= 0.01 * bagTokens ? y.sellNow : y.ifYouHeld && y.ifYouHeld.usd != null ? y.ifYouHeld : null;
        parts.push(h('span', {}, ` The ${fmtTokens(bagTokens)} ${sym} you bought ${end && !saved ? 'are' : 'were'} worth about `, h('b', {}, fmtUsd(bagTokens * base * mult)), ' at that price',
          pays ? [saved ? ', but selling them at the save paid about ' : ', but selling them now pays about ', h('b', {}, fmtUsd(pays.usd)), pays.estimate ? ' (rough estimate)' : '', ' once price impact is counted.'] : ', before price impact.'));
      }
    } else if (mult > 0) parts.push(h('span', {}, ' 100 USD put in that minute: about ', h('b', {}, fmtUsd(100 * mult)), ' at that price.'));
    money.replaceChildren(...parts);
    range.setAttribute('aria-valuetext', `${momentWords(t, end, tw)}. ${snap.sold} of ${snap.total} ${who} sold everything.`);
    return { t, snap, end };
  };

  // Section: moving the crowd
  const applyAt = force => {
    const end = state.p >= 1;
    if (end) {
      if (state.sig !== 'end' || force) { state.sig = 'end'; applyFinal({ animate: true }); }
      return;
    }
    const t = timeAt(state.p, tMax);
    const mapped = items.map(it => ({ ...it, group: groupAt(it.w, it.group, t, minute) }));
    const yg = youFinal ? youGroupAt(r, youFinal, t) : null;
    const sig = mapped.map(i => i.group[0]).join('') + (yg || '') + (st.showBots ? 'b' : '');
    if (sig === state.sig && !force) return;
    state.sig = sig;
    onGroups(mapped);
    crowd.set({ items: mapped, you: yg ? { group: yg } : null, showBots: st.showBots, streaming: false, subs: {} }, { animate: true });
  };
  const setP = p => {
    state.p = Math.max(0, Math.min(1, p));
    range.value = String(Math.round(state.p * STEPS));
    paintHead();
    applyAt(false);
    return words();
  };

  // Section: play and pause
  const setPlaying = on => {
    state.playing = on;
    playBtn.replaceChildren(icon(on ? 'pause' : (state.p >= 1 ? 'replay' : 'play')), h('span', {}, on ? 'Pause' : state.p >= 1 ? 'Replay' : 'Play'));
    playBtn.setAttribute('aria-label', on ? 'Pause the replay' : state.p >= 1 ? toEnd : 'Play on from here');
    el.classList.toggle('playing', on);
  };
  const stop = (say = true) => {
    cancelAnimationFrame(state.raf);
    if (!state.playing) return;
    setPlaying(false);
    if (say) { const w = words(); announce(`${momentWords(w.t, w.end, tw)}. ${w.snap.sold} of ${w.snap.total} sold everything.`); }
  };
  const tick = now => {
    const p = state.p0 + (now - state.t0) / PLAY_MS;
    if (p >= 1) { setP(1); stop(); return; }
    setP(p);
    state.raf = requestAnimationFrame(tick);
  };
  const play = () => {
    if (state.p >= 1) setP(0);
    // with reduced motion the replay moves in a few big steps instead of a smooth sweep
    if (reducedMotion()) { setPlaying(true); stepPlay(); return; }
    state.t0 = performance.now(); state.p0 = state.p;
    setPlaying(true);
    state.raf = requestAnimationFrame(tick);
  };
  let stepTimer = 0;
  const stepPlay = () => {
    clearTimeout(stepTimer);
    if (!state.playing) return;
    const next = Math.min(1, state.p + 0.125);
    setP(next);
    if (next >= 1) { stop(); return; }
    stepTimer = setTimeout(stepPlay, 900);
  };
  playBtn.addEventListener('click', () => { if (state.playing) { clearTimeout(stepTimer); stop(); } else play(); });
  range.addEventListener('input', () => { clearTimeout(stepTimer); stop(false); setP(+range.value / STEPS); setPlaying(false); });
  range.addEventListener('change', () => { const w = words(); announce(`${momentWords(w.t, w.end, tw)}. ${w.snap.sold} of ${w.snap.total} sold everything.`); });

  const ro = new ResizeObserver(() => { const w = Math.round(track.clientWidth); if (w && Math.abs(w - state.W) > 2) drawStrip(); });
  ro.observe(track);
  requestAnimationFrame(() => { drawStrip(); words(); });
  words();
  setPlaying(false);

  return {
    el, noteEl: note,
    active: () => state.p < 1,
    // the bots switch changed: redraw the marks and put the crowd where the playhead says
    refresh() { drawStrip(); applyAt(true); words(); },
    play,
    destroy() { cancelAnimationFrame(state.raf); clearTimeout(stepTimer); ro.disconnect(); },
  };
}
