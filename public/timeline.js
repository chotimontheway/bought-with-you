// Exit timeline: one axis. X is time since the buy minute (log), Y is the price as a multiple of the buy
// price (log2) with 1x drawn stronger. Each person who sold everything is a dot at (time held, the average price
// they sold at as a multiple of the same buy price), so dots and line share one scale; what they got back for
// what they paid is in the tooltip. Direct labels pick, from a few spots, the one that covers the fewest dots
// and the least of the price line, and carry a paper coloured halo.
import { s, h, showTip, hideTip, fmtMultiple, fmtDuration, durWith, fmtLocal, fmtUsd, plural, announce } from './ui.js';
import { groupOf, fateWords, walletLine } from './crowd.js';

const X_TICKS = [[60, '1 min'], [300, '5 min'], [900, '15 min'], [3600, '1 hour'], [21600, '6 hours'], [86400, '1 day'], [604800, '7 days'], [2592000, '30 days'], [7776000, '90 days']];
const Y_TICKS = [0.001, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 1000];
// the time axis starts here (seconds after the buy minute): the buy marker and the first candle sit at it
const TL_START = 15;
const fmtTick = v => `${+v.toFixed(v >= 10 ? 0 : 2)}x`;
// a price line gap longer than this (seconds) is left open rather than drawn as a straight stretch
const GAP = 3 * 3600;
const textW = t => t.length * 7.6;
// y ticks: the round values in range; when fewer than 3, ticks evenly spaced on the log scale; then any tick
// closer than 14 px to one already kept (1x first) is dropped
export function yTicks(yLo, yHi, Y) {
  const inRange = v => Math.log2(v) >= yLo && Math.log2(v) <= yHi;
  let yt = Y_TICKS.filter(inRange);
  if (yt.length > 6) yt = yt.filter((v, i) => v === 1 || i % 2 === 0);
  if (yt.length < 3) {
    for (const step of [0.125, 0.25, 0.5, 1]) {
      const list = [];
      for (let k = Math.ceil(yLo / step); k * step <= yHi; k++) list.push(2 ** (k * step));
      if (list.length <= 6) { yt = list; break; }
    }
  }
  const kept = [];
  for (const v of [...yt].sort((a, b) => (a === 1 ? -1 : b === 1 ? 1 : 0))) if (kept.every(k => Math.abs(Y(k) - Y(v)) >= 14)) kept.push(v);
  return kept.sort((a, b) => a - b);
}
// the price series split where candles are missing for longer than GAP
export function segmentsOf(series) {
  const out = [];
  let cur = [];
  for (const p of series) {
    if (cur.length && p[2] - cur[cur.length - 1][2] > GAP) { out.push(cur); cur = []; }
    cur.push(p);
  }
  if (cur.length) out.push(cur);
  return out;
}

export function drawTimeline(host, r, { showBots = false } = {}) {
  const minute = r.buy.minute;
  const nowSec = Math.max(60, r.asOf - minute);
  const series = (r.price?.series || []).filter(p => p[0] >= minute && p[1] > 0).map(p => [Math.max(TL_START, p[0] - minute), p[1], p[0]]);
  // the average sale price per token, as a multiple of the buy price the line uses; their own return if unknown
  const base = r.price?.buyPriceUsd;
  const yOf = w => (base > 0 && w.tokOut > 0 && w.usdOut > 0 ? (w.usdOut / w.tokOut) / base : w.exitMultiple);
  const sellers = r.crowd.wallets.filter(w => (showBots || !w.botLike) && w.fate === 'sold_all' && w.minutesToExit != null && w.exitMultiple > 0 && yOf(w) > 0);
  const you = r.you && r.you.fate === 'sold_all' && r.you.minutesToExit != null && r.you.exitMultiple > 0 && yOf(r.you) > 0 ? r.you : null;
  const med = r.crowd.medianMinutesToExit;

  const wrap = h('div', { class: 'tl-stage' });
  host.append(wrap);
  if (!series.length && !sellers.length) {
    wrap.append(h('p', { class: 'muted' }, 'CoinGecko has no price candles for this stretch, so there is no line to draw.'));
    return { destroy() {} };
  }
  const svg = s('svg', { tabindex: '0', role: 'img' });
  // on phones the plot is too small and too full for the "sold within 30 s" label: it is said under the chart
  const fastNote = h('p', { class: 'small muted tl-fast', hidden: true });
  wrap.append(svg, fastNote);
  const label = `Price since the buy, as a multiple of the buy price. It is ${fmtMultiple(r.price?.now)} now. ${plural(sellers.length, 'seller is', 'sellers are')} drawn as dots${med != null ? `; half of them were out ${durWith(med, 'by')}` : ''}. Use the left and right arrow keys to read the line.`;
  svg.setAttribute('aria-label', label);

  let state = null;
  const draw = () => {
    const W = Math.max(300, Math.round(wrap.clientWidth));
    const H = W < 640 ? 220 : 280;
    // the right margin fits the "Now" label, which sits right of the line's end point
    const nowText = r.price?.now > 0 ? `Now ${fmtMultiple(r.price.now)}` : '';
    const m = { t: 34, r: Math.max(W < 640 ? 44 : 70, nowText ? textW(nowText) + 22 : 0), b: 30, l: 48 };
    const pw = W - m.l - m.r, ph = H - m.t - m.b;
    const xs = [nowSec, ...sellers.map(w => Math.max(30, w.minutesToExit * 60)), ...series.map(p => p[0])];
    if (you) xs.push(you.minutesToExit * 60);
    const xMax = Math.max(...xs) * 1.04;
    // the axis starts at 15 s, the buy marker sits there, and exits under 30 s are drawn at 30 s: so the
    // marker never hides the fastest sellers
    const xMin = TL_START;
    const ys = [1, ...series.map(p => p[1]), ...sellers.map(yOf)];
    if (r.price?.now > 0) ys.push(r.price.now);
    if (you) ys.push(yOf(you));
    const yLo = Math.log2(Math.min(...ys) * 0.85), yHi = Math.log2(Math.max(...ys) * 1.18);
    const X = v => m.l + (Math.log10(Math.max(xMin, v)) - Math.log10(xMin)) / (Math.log10(xMax) - Math.log10(xMin)) * pw;
    const Y = v => m.t + (1 - (Math.log2(v) - yLo) / (yHi - yLo)) * ph;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.replaceChildren();

    // grid + y ticks
    const yt = yTicks(yLo, yHi, Y);
    const g = s('g', { 'aria-hidden': 'true' });
    for (const v of yt) {
      g.append(s('line', { x1: m.l, x2: m.l + pw, y1: Y(v), y2: Y(v), class: v === 1 ? 'base-line' : 'grid-line' }));
      g.append(s('text', { x: m.l - 8, y: Y(v) + 4, 'text-anchor': 'end', class: v === 1 ? 'axis-t b' : 'axis-t' }, fmtTick(v)));
    }
    const xt = X_TICKS.filter(([v]) => v >= xMin && v <= xMax);
    let lastX = -999;
    for (const [v, t] of xt) {
      const x = X(v);
      g.append(s('line', { x1: x, x2: x, y1: m.t, y2: m.t + ph, class: 'grid-line' }));
      if (x - lastX > 46) { g.append(s('text', { x, y: H - 8, 'text-anchor': 'middle', class: 'axis-t' }, t)); lastX = x; }
    }
    svg.append(g);

    // price line with a light wash; a stretch with no candles stays open
    const segs = segmentsOf(series);
    for (const seg of segs) {
      if (seg.length < 2) continue;
      const pts = seg.map(p => [X(p[0]), Y(p[1])]);
      const d = 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L');
      svg.append(s('path', { d: d + `L${pts[pts.length - 1][0].toFixed(1)} ${m.t + ph}L${pts[0][0].toFixed(1)} ${m.t + ph}Z`, class: 'price-area', 'aria-hidden': 'true' }));
      svg.append(s('path', { d, class: 'price-line', 'aria-hidden': 'true' }));
    }

    // where each seller dot lands, so the labels can stay off them. Exits under 30 s share one x, so they are
    // spread a few pixels apart around it (they are all "within 30 s") and get a small label
    const fast = sellers.filter(w => w.minutesToExit * 60 <= 30);
    const fastIdx = new Map(fast.map((w, i) => [w, i]));
    // the spread starts clear of the "You bought" marker (halo 7 px, dot 4.5 px), so the dots can be seen
    const fastFrom = Math.max(X(30) - (fast.length - 1) * 3.5, X(xMin) + 16);
    const dotX = w => fastIdx.has(w) ? fastFrom + fastIdx.get(w) * 7 : X(w.minutesToExit * 60);
    const dotPts = sellers.map(w => [dotX(w), Y(yOf(w))]);
    if (you) dotPts.push([X(you.minutesToExit * 60), Y(yOf(you))]);
    const taken = [];
    // the price line as points every few pixels (hour candles are far apart, so the vertices alone miss segments)
    const linePts = [];
    const corners = series.map(p => [X(p[0]), Y(p[1])]);
    for (const seg of segs) {
      const cs = seg.map(p => [X(p[0]), Y(p[1])]);
      for (let i = 0; i < cs.length; i++) {
        const [x1, y1] = cs[i];
        linePts.push([x1, y1]);
        if (i + 1 < cs.length) {
          const [x2, y2] = cs[i + 1], steps = Math.floor(Math.hypot(x2 - x1, y2 - y1) / 3);
          for (let k = 1; k < steps; k++) linePts.push([x1 + (x2 - x1) * k / steps, y1 + (y2 - y1) * k / steps]);
        }
      }
    }
    // how many dots (and price line points) a label box at (x, y) with this anchor would cover
    const covers = (x, y, t, anchor = 'start') => {
      const w = textW(t), x0 = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x, x1 = x0 + w, y0 = y - 13, y1 = y + 5;
      if (x0 < 2 || x1 > W - 2 || y0 < m.t - 2 || y1 > m.t + ph + 2) return 1e6;
      const near = ([px, py], r) => px > x0 - r && px < x1 + r && py > y0 - r && py < y1 + r;
      const clash = taken.filter(b => x0 < b[2] + 4 && x1 > b[0] - 4 && y0 < b[3] + 2 && y1 > b[1] - 2).length;
      // a label on another label is never wanted; a label on a dot or on the line is worse than one a little further away
      return clash * 1000 + dotPts.filter(p => near(p, 7)).length * 30 + linePts.filter(p => near(p, 3)).length * 8 + Math.abs(y - (spotBase ?? y)) / 40;
    };
    let spotBase = null;
    const place = (x, y, t, spots) => {
      let best = null;
      spotBase = y;
      for (const [dx, dy, anchor = 'start'] of spots) { const c = covers(x + dx, y + dy, t, anchor); if (!best || c < best.c) best = { c, x: x + dx, y: y + dy, anchor, dy }; }
      const w = textW(t), x0 = best.anchor === 'end' ? best.x - w : best.anchor === 'middle' ? best.x - w / 2 : best.x;
      taken.push([x0, best.y - 12, x0 + w, best.y + 4]);
      return best;
    };
    // median marker
    const fg = s('g', { 'aria-hidden': 'true' });
    if (med != null) {
      const x = X(Math.max(30, med * 60));
      fg.append(s('line', { x1: x, x2: x, y1: m.t - 6, y2: m.t + ph, class: 'med-line' }));
      const txt = `Half the sellers were out ${durWith(med, 'by')}`;
      const tw = textW(txt);
      const lx = Math.max(4, Math.min(W - 4 - tw, x > W * 0.62 ? x - 6 - tw : x < W * 0.3 ? x + 6 : x - tw / 2));
      fg.append(s('text', { x: lx, y: m.t - 14, class: 'dir-label' }, txt));
    }
    svg.append(fg);
    // "You bought" at the start, on the 1x row: its label stays next to the marker (right of it, just above or
    // just below), and the marker is drawn after the seller dots so they never cover it
    const bx = X(xMin), by = Y(1);
    const bt = r.wallet ? 'You bought' : 'The minute';
    const bp = place(bx, by, bt, [[12, -10], [12, 18], [12, -24], [12, 32], [12, -40], [12, 48]]);

    // seller dots
    const dots = [];
    const dg = s('g', { 'aria-hidden': 'true' });
    for (const w of sellers) {
      const cx = dotX(w), cy = Y(yOf(w));
      const grp = groupOf(w);
      const c = s('circle', { cx, cy, r: 4.5, class: `d ring ${grp}` });
      dg.append(c);
      dots.push({ cx, cy, w, el: c });
    }
    svg.append(dg);
    const narrow = W < 640;
    fastNote.hidden = !(narrow && fast.length >= 2);
    if (narrow && fast.length >= 2) fastNote.textContent = `${fast.length} sellers were out within 30 seconds. Their dots sit side by side just right of the ${r.wallet ? '"You bought"' : '"The minute"'} marker.`;
    if (fast.length >= 2 && !narrow) {
      const ft = `${fast.length} sold within 30 s`;
      const fy = Math.min(...fast.map(w => Y(yOf(w)))), fyMax = Math.max(...fast.map(w => Y(yOf(w))));
      // centred on the spread of dots it names (not on the 30 s mark, which can sit left of them)
      const fx = fastFrom + (fast.length - 1) * 3.5;
      const fp = place(fx, fy, ft, [[0, -12, 'middle'], [0, fyMax - fy + 22, 'middle'], [10, -12], [10, fyMax - fy + 22], [0, -28, 'middle'], [0, fyMax - fy + 38, 'middle'], [40, -12], [40, fyMax - fy + 22], [0, -44, 'middle'], [0, fyMax - fy + 54, 'middle']]);
      // a label set away from the dots gets a thin leader to them
      const above = fp.y < fy;
      if (above ? fy - fp.y > 16 : fp.y - fyMax > 26) svg.append(s('line', { x1: fx, y1: above ? fp.y + 4 : fp.y - 13, x2: fx, y2: above ? fy - 7 : fyMax + 7, class: 'leader', 'aria-hidden': 'true' }));
      svg.append(s('text', { x: fp.x, y: fp.y, class: 'dir-label', 'text-anchor': fp.anchor, 'aria-hidden': 'true' }, ft));
    }
    const sg = s('g', { 'aria-hidden': 'true' });
    sg.append(s('circle', { cx: bx, cy: by, r: 7, class: 'you-halo' }), s('circle', { cx: bx, cy: by, r: 4, class: 'you-dot' }));
    if (Math.abs(bp.dy) > 20) sg.append(s('line', { x1: bx + 5, y1: by + (bp.dy > 0 ? 4 : -4), x2: bp.x - 2, y2: bp.dy > 0 ? bp.y - 10 : bp.y + 2, class: 'leader' }));
    sg.append(s('text', { x: bp.x, y: bp.y, class: 'dir-label' }, bt));
    svg.append(sg);
    // now marker
    if (r.price?.now > 0) {
      const nx = X(nowSec), ny = Y(r.price.now);
      // the last candle can end before now: a dashed stretch joins it to the "now" point
      const last = corners[corners.length - 1];
      if (last && nx - last[0] > 3) svg.append(s('path', { d: `M${last[0].toFixed(1)} ${last[1].toFixed(1)}L${nx.toFixed(1)} ${ny.toFixed(1)}`, class: 'price-gap', 'aria-hidden': 'true' }));
      svg.append(s('circle', { cx: nx, cy: ny, r: 5, class: 'now-dot', 'aria-hidden': 'true' }));
      const nt = nowText;
      // the line comes into the end point from the left: put the label on the other side of it
      const prev = corners.length > 1 ? corners[Math.max(0, corners.length - 4)] : null;
      const fromAbove = prev ? prev[1] < ny : false;
      // right of the end point first (the plot keeps a margin for it), then around it
      const side = fromAbove ? [[10, 4], [10, 20], [10, -12], [-10, 22, 'end'], [-10, -12, 'end'], [-10, 38, 'end'], [-10, -28, 'end']] : [[10, 4], [10, -12], [10, 20], [-10, -12, 'end'], [-10, 22, 'end'], [-10, -28, 'end'], [-10, 38, 'end'], [-10, -44, 'end']];
      const np = place(nx, ny, nt, side);
      svg.append(s('text', { x: np.x, y: np.y, class: 'dir-label', 'text-anchor': np.anchor, 'aria-hidden': 'true' }, nt));
    }
    if (you) {
      const ux = X(you.minutesToExit * 60), uy = Y(yOf(you));
      svg.append(s('circle', { cx: ux, cy: uy, r: 9, class: 'you-halo', 'aria-hidden': 'true' }), s('circle', { cx: ux, cy: uy, r: 5, class: 'you-dot', 'aria-hidden': 'true' }));
      const sp = place(ux, uy, 'You sold', [[12, 18], [12, -12], [-12, 18, 'end'], [-12, -12, 'end'], [0, 26, 'middle'], [0, -16, 'middle'], [12, 34], [12, -28], [-12, 34, 'end'], [-12, -28, 'end']]);
      svg.append(s('text', { x: sp.x, y: sp.y, class: 'dir-label', 'text-anchor': sp.anchor, 'aria-hidden': 'true' }, 'You sold'));
      dots.push({ cx: ux, cy: uy, you: true, el: null });
    }
    // crosshair layer
    const cross = s('line', { y1: m.t, y2: m.t + ph, class: 'cross', visibility: 'hidden' });
    const cdot = s('circle', { r: 4.5, class: 'cross-dot', visibility: 'hidden' });
    svg.append(cross, cdot);
    state = { X, Y, m, pw, ph, W, H, dots, cross, cdot, idx: -1 };
  };

  const toLocal = e => {
    const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
    const mm = svg.getScreenCTM();
    return mm ? pt.matrixTransform(mm.inverse()) : null;
  };
  const screenOf = (x, y) => {
    const pt = svg.createSVGPoint(); pt.x = x; pt.y = y;
    const mm = svg.getScreenCTM();
    return mm ? pt.matrixTransform(mm) : { x: 0, y: 0 };
  };
  const hot = { el: null };
  const setHot = el => { if (hot.el) hot.el.classList.remove('hot'); hot.el = el; if (el) el.classList.add('hot'); };
  const showIndex = (i, sx, sy) => {
    if (!series.length) return;
    i = Math.max(0, Math.min(series.length - 1, i));
    state.idx = i;
    const p = series[i];
    const x = state.X(p[0]), y = state.Y(p[1]);
    state.cross.setAttribute('x1', x); state.cross.setAttribute('x2', x); state.cross.setAttribute('visibility', 'visible');
    state.cdot.setAttribute('cx', x); state.cdot.setAttribute('cy', y); state.cdot.setAttribute('visibility', 'visible');
    const sp = sx == null ? screenOf(x, y) : { x: sx, y: sy };
    const words = `${fmtMultiple(p[1])} your buy price`;
    const when = `${fmtDuration(Math.max(0, (p[2] - minute) / 60))} after the buy (${fmtLocal(p[2])})`;
    showTip([h('strong', {}, words), h('span', { class: 'row' }, h('span', { class: 'k k-price' }), 'Price ', when)], sp.x, sp.y - 8, { owner: svg });
    return `${words}, ${when}`;
  };
  const hideCross = () => {
    if (!state) return;
    state.cross.setAttribute('visibility', 'hidden'); state.cdot.setAttribute('visibility', 'hidden');
    setHot(null);
    hideTip(svg);
  };
  const nearestIndex = x => {
    let lo = 0, hi = series.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (state.X(series[mid][0]) < x) lo = mid; else hi = mid; }
    return Math.abs(state.X(series[lo][0]) - x) <= Math.abs(state.X(series[hi][0]) - x) ? lo : hi;
  };
  const onMove = e => {
    if (!state) return;
    const p = toLocal(e);
    if (!p) return;
    let best = null, bd = 13;
    for (const d of state.dots) { const dd = Math.hypot(d.cx - p.x, d.cy - p.y); if (dd < bd) { bd = dd; best = d; } }
    if (best) {
      state.cross.setAttribute('visibility', 'hidden'); state.cdot.setAttribute('visibility', 'hidden');
      setHot(best.el);
      const content = best.you
        ? [h('strong', {}, 'You sold'), h('span', { class: 'row' }, `${(s0 => s0[0].toUpperCase() + s0.slice(1))(durWith(r.you.minutesToExit, 'after'))}, getting back ${fmtMultiple(r.you.exitMultiple)} (${fmtUsd(r.you.usdOut)} for ${fmtUsd(r.you.usdIn)}), average sell price ${fmtMultiple(yOf(r.you))} your buy price.`)]
        : [h('strong', {}, `${fmtMultiple(best.w.exitMultiple)} back`), h('span', { class: 'row' }, fateWords(best.w)), h('code', {}, best.w.address), h('span', { class: 'row' }, walletLine(best.w)), h('span', { class: 'row' }, `Average sell price: ${fmtMultiple(yOf(best.w))} ${r.wallet ? 'your buy price' : 'the price that minute'}.`)];
      showTip(content, e.clientX, e.clientY, { owner: svg });
      return;
    }
    setHot(null);
    if (p.x < state.m.l - 4 || p.x > state.m.l + state.pw + 4 || !series.length) { hideCross(); return; }
    showIndex(nearestIndex(p.x), e.clientX, e.clientY);
  };
  svg.addEventListener('pointermove', onMove);
  svg.addEventListener('pointerdown', onMove);
  svg.addEventListener('pointerleave', hideCross);
  svg.addEventListener('blur', hideCross);
  svg.addEventListener('keydown', e => {
    if (!state || !series.length) return;
    const step = Math.max(1, Math.round(series.length / 40));
    let i = state.idx < 0 ? 0 : state.idx;
    if (e.key === 'ArrowRight') i += step; else if (e.key === 'ArrowLeft') i -= step;
    else if (e.key === 'Home') i = 0; else if (e.key === 'End') i = series.length - 1;
    else if (e.key === 'Escape') { hideCross(); return; } else return;
    e.preventDefault();
    const said = showIndex(i);
    announce(said);
  });

  draw();
  let lastW = wrap.clientWidth;
  const ro = new ResizeObserver(() => { if (Math.abs(wrap.clientWidth - lastW) > 2) { lastW = wrap.clientWidth; draw(); } });
  ro.observe(wrap);
  return { destroy() { ro.disconnect(); hideTip(svg); }, sellers: sellers.length };
}
