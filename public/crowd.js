// The Crowd: one dot per wallet that bought in the same window, packed in sunflower spirals (phyllotaxis)
// by what each wallet did next. Followed wallets are filled by fate; wallets we did not follow are small
// hollow rings in their own strip, still counted. Bots are squares and only drawn when asked.
import { s, h, showTip, hideTip, fmtUsd, durWith, fmtMultiple, plural, reducedMotion, announce } from './ui.js';


// "6 trading bots", or "9 trading bots and 10 wallets that bought and resold Pois within seconds"
// (the same words as the server headline)
export function botWords(c, sym) {
  const routers = c.routers || 0, bots = (c.bots || 0) - routers;
  const r = routers ? plural(routers, `wallet that bought and resold ${sym} within seconds`, `wallets that bought and resold ${sym} within seconds`) : '';
  if (!bots) return r;
  return plural(bots, 'trading bot', 'trading bots') + (r ? ` and ${r}` : '');
}

// The line under a cluster name, wrapped to the cluster's column (at most two lines, about 6.4 px a letter at
// 12.5 px), so on a phone it never spills past the card.
export function wrapSub(text, maxW, perChar = 6.4) {
  const max = Math.max(8, Math.floor(maxW / perChar));
  if (!text || text.length <= max) return [text || ''];
  const lines = [''];
  for (const w of text.split(' ')) {
    const cur = lines[lines.length - 1];
    if (!cur) lines[lines.length - 1] = w;
    else if ((cur + ' ' + w).length <= max || lines.length === 2) lines[lines.length - 1] = cur + ' ' + w;
    else lines.push(w);
  }
  return lines;
}
function subText(cx, y, text, maxW) {
  const lines = wrapSub(text, maxW);
  const t = s('text', { x: cx, y, 'text-anchor': 'middle', class: 'svg-sub' });
  lines.forEach((line, i) => t.append(s('tspan', { x: cx, dy: i ? 14 : 0 }, line)));
  return t;
}

export const GROUPS = [
  { key: 'ahead', name: 'Sold, came out ahead' },
  { key: 'loss', name: 'Sold at a loss' },
  { key: 'holding', name: 'Still holding' },
  { key: 'neutral', name: 'Moved or unclear' },
];
export const groupName = k => (GROUPS.find(g => g.key === k) || { name: 'Not followed' }).name;

// same grouping as the server share card: a seller's result is what they got back per dollar in. A seller whose
// sales we saw only in part is "moved or unclear": what it got back is only a lower bound.
export function groupOf(w) {
  if (w.fate === 'sold_all' && w.exitSeenPartly) return 'neutral';
  if (w.fate === 'sold_all') { const r = w.result ?? w.exitMultiple; return r != null && r > 1 ? 'ahead' : 'loss'; }
  if (w.fate === 'holding' || w.fate === 'sold_part') return 'holding';
  return 'neutral';
}
// tw: timeWords of the result (ui.js); an example or a saved result says "at the save" instead of "now"
export function fateWords(w, tw = null) {
  const g = groupOf(w);
  let t;
  if (w.fate === 'sold_all' && w.exitSeenPartly) t = tw && tw.saved ? 'Held nothing at the save; we saw only part of its sales' : 'Holds nothing now; we saw only part of its sales';
  else if (w.fate === 'sold_all') t = g === 'ahead' ? 'Sold everything, came out ahead' : 'Sold everything at a loss';
  else if (w.fate === 'sold_part') t = 'Sold part, still holds the rest';
  else if (w.fate === 'holding') t = 'Still holding';
  else if (w.fate === 'moved') t = 'Moved the tokens to another wallet, or sold in a way we cannot see';
  else if (w.router) t = 'Only passed the token through: bought and sold it within seconds';
  else t = 'We could not follow this wallet';
  return t;
}
// "Paid" and "got back" as text. When the two round to the same figure but differ, more decimals are shown,
// so a seller labelled "came out ahead" never reads "paid 0.25, got back 0.25".
const usdDigits = (x, d) => (x < 0 ? '-' : '') + Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) + ' USD';
export function paidGot(w) {
  const a = w.usdIn, b = w.usdOut;
  let pa = fmtUsd(a), pb = fmtUsd(b);
  if (typeof a === 'number' && typeof b === 'number' && isFinite(a) && isFinite(b) && pa === pb && a !== b) {
    for (const d of [2, 3, 4, 5, 6]) { pa = usdDigits(a, d); pb = usdDigits(b, d); if (pa !== pb) break; }
  }
  return [pa, pb];
}
export function walletLine(w, tw = null) {
  const parts = [];
  const [pa, pb] = paidGot(w);
  if (w.usdIn != null) parts.push(`Paid ${pa}`);
  if (w.usdOut) parts.push(`got back ${w.fate === 'sold_all' && w.exitSeenPartly ? 'at least ' : ''}${pb}`);
  if (w.fate === 'sold_all' && w.minutesToExit != null) parts.push(`out ${durWith(Math.max(0, w.minutesToExit), 'after')}`);
  if ((w.fate === 'holding' || w.fate === 'sold_part') && w.sellNowUsd != null) parts.push(`what is left ${tw && tw.saved ? 'sold for about' : 'sells for about'} ${fmtUsd(w.sellNowUsd)}${tw && tw.saved ? ' at the save' : ''}${w.sellNowEstimate ? ' (rough estimate)' : ''}`);
  return parts.join(', ') + (parts.length ? '.' : '');
}

const easeOut = t => 1 - Math.pow(1 - t, 3);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const GA = 137.508 * Math.PI / 180;
const hash = str => { let x = 0; for (let i = 0; i < str.length; i++) x = (x * 31 + str.charCodeAt(i)) | 0; return x; };

export class Crowd {
  constructor(host, { interactive = true, onPin = null, ariaLabel = 'The crowd', hero = false, tw = null } = {}) {
    this.host = host;
    this.tw = tw;
    this.interactive = interactive;
    this.onPin = onPin;
    this.hero = hero;
    this.dots = new Map();
    this.data = { items: [], you: null, notFollowed: [], showBots: false, streaming: false, subs: {}, clock: '' };
    this.svg = s('svg', { class: 'crowd-svg', role: interactive ? 'group' : 'img', 'aria-label': ariaLabel });
    this.gBack = s('g');
    this.gLabels = s('g', { 'aria-hidden': 'true' });
    this.gDots = s('g');
    this.gFront = s('g', { 'aria-hidden': 'true' });
    this.svg.append(this.gBack, this.gLabels, this.gDots, this.gFront);
    host.append(this.svg);
    this.width = 0;
    this.anim = null;
    this.pinned = null;
    this.hot = null;
    this.clusterEls = new Map();
    this.ro = new ResizeObserver(() => { const w = Math.round(this.host.clientWidth); if (w && Math.abs(w - this.width) > 2) { this.width = w; this.render({ animate: false }); } });
    this.ro.observe(host);
    if (interactive) this.bindPointer();
  }
  destroy() { this.ro.disconnect(); cancelAnimationFrame(this.anim); hideTip(this.svg); }

  set(data, { animate = true, intro = false, introDelay = 300 } = {}) {
    this.data = { ...this.data, ...data };
    this.width = Math.round(this.host.clientWidth) || this.width || 800;
    this.render({ animate, intro, introDelay });
  }

  visibleItems() { return this.data.items.filter(it => it.group === 'pending' || !it.bot || this.data.showBots); }

  // Section: layout
  layout(W) {
    const items = this.visibleItems();
    const you = this.data.you;
    const narrow = W < 640;
    const streaming = this.data.streaming;
    const pending = items.filter(i => i.group === 'pending');
    const byGroup = Object.fromEntries(GROUPS.map(g => [g.key, []]));
    for (const it of items) if (byGroup[it.group]) byGroup[it.group].push(it);
    for (const g of GROUPS) byGroup[g.key].sort((a, b) => (a.bot - b.bot) || (a.order ?? 0) - (b.order ?? 0));

    let area = { x: 0, y: 0, w: W }, pile = null;
    const nPend = Math.max(pending.length, 1);
    if (streaming) {
      if (!narrow) { const pw = clamp(W * 0.2, 150, 220); pile = { x: 0, y: 0, w: pw }; area = { x: pw, y: 0, w: W - pw }; }
      else pile = { x: 0, y: 0, w: W };
    }
    const cols = narrow ? 2 : 4;
    const cellW = area.w / cols;
    const youGroup = you ? you.group : null;
    const maxN = Math.max(4, ...GROUPS.map(g => byGroup[g.key].length + (g.key === youGroup ? 10 : 0)));
    const maxD = this.hero ? 17 : (narrow ? 13 : 19);
    let d = clamp(((cellW - 20) / 2) / (0.62 * Math.sqrt(maxN) + 0.5), 6, maxD);
    if (items.length + (this.data.notFollowed?.length || 0) > 160) d = Math.min(d, narrow ? 9 : 12);
    const c = 0.62 * d;
    const youR = 9 + 6;
    const youSkip = Math.ceil(Math.pow((youR + d / 2 + 2) / c, 2));
    const slotsOf = k => byGroup[k].length + (k === youGroup ? youSkip : 0);
    const radius = n => (n <= 0 ? d : c * Math.sqrt(n) + d / 2);
    // on a phone the line under a cluster name can take two lines (see wrapSub)
    const LH = this.hero ? 54 : narrow ? 84 : 70;

    const out = { d, c, cols, narrow, byGroup, clusters: {}, pile: null, nf: null, height: 0, youSkip };
    let y = area.y;
    if (pile && narrow) {
      const pd = d * 0.85, rp = 0.62 * pd * Math.sqrt(nPend) + pd / 2;
      out.pile = { cx: W / 2, cy: y + 48 + rp, d: pd, r: rp, labelY: y + 18 };
      y += 48 + 2 * rp + 18;
    }
    const rows = [];
    for (let i = 0; i < GROUPS.length; i += cols) rows.push(GROUPS.slice(i, i + cols));
    rows.forEach((row, ri) => {
      const rr = Math.max(radius(3), ...row.map(g => radius(slotsOf(g.key))));
      row.forEach((g, ci) => {
        const cx = area.x + cellW * ci + cellW / 2;
        out.clusters[g.key] = { cx, cy: y + LH + 10 + rr, r: radius(slotsOf(g.key)), labelY: y, cellX: area.x + cellW * ci, cellW, rowR: rr };
      });
      y += LH + 10 + 2 * rr + (ri < rows.length - 1 ? 26 : 18);
    });
    if (pile && !narrow) {
      const pd = d * 0.85, rp = 0.62 * pd * Math.sqrt(nPend) + pd / 2;
      out.pile = { cx: pile.w / 2, cy: Math.max(rp + 54, (y) / 2), d: pd, r: rp, labelY: Math.max(rp + 54, y / 2) - rp - 22 };
    }
    const nfList = this.data.notFollowed || [];
    if (nfList.length) {
      const nd = Math.max(5, Math.round(d * 0.6)), gap = 4;
      const maxPerRow = Math.max(1, Math.floor((W + gap) / (nd + gap)));
      const nRows = Math.ceil(nfList.length / maxPerRow);
      // rows as even as they can be (65 dots in rows of 64 would leave one alone on the last row)
      const perRow = Math.ceil(nfList.length / nRows);
      out.nf = { y: y + 30, nd, gap, perRow, labelY: y + 14, h: 30 + nRows * (nd + gap) };
      y += out.nf.h + 8;
    }
    out.height = Math.ceil(y + 4);
    return out;
  }

  slot(L, gk, i, center = false) {
    const cl = L.clusters[gk];
    if (center) return [cl.cx, cl.cy];
    const r = L.c * Math.sqrt(i + 0.5), th = i * GA;
    return [cl.cx + r * Math.cos(th), cl.cy + r * Math.sin(th)];
  }
  pileSlot(L, i, center) {
    const p = L.pile || center;
    const c = 0.62 * (p.d || L.d * 0.85);
    const r = c * Math.sqrt(i + 0.5), th = i * GA;
    return [p.cx + r * Math.cos(th), p.cy + r * Math.sin(th)];
  }

  // Section: drawing
  render({ animate = true, intro = false, introDelay = 300 } = {}) {
    const W = this.width || 800;
    const L = this.layout(W);
    this.L = L;
    const reduce = reducedMotion();
    this.svg.setAttribute('viewBox', `0 0 ${W} ${L.height}`);
    this.drawLabels(L);

    const items = this.visibleItems();
    const wanted = new Map();
    // targets
    for (const g of GROUPS) {
      const list = L.byGroup[g.key];
      const skip = this.data.you && this.data.you.group === g.key ? L.youSkip : 0;
      list.forEach((it, i) => wanted.set(it.id, { it, xy: this.slot(L, g.key, i + skip), kind: it.bot ? 'bot' : 'dot', group: g.key }));
    }
    const pend = items.filter(i => i.group === 'pending');
    const center = { cx: W / 2, cy: L.height / 2, d: L.d * 0.85 };
    pend.forEach((it, i) => wanted.set(it.id, { it, xy: this.pileSlot(L, i, center), kind: 'dot', group: 'pending' }));
    (this.data.notFollowed || []).forEach((addr, i) => {
      const nf = L.nf;
      const x = (i % nf.perRow) * (nf.nd + nf.gap) + nf.nd / 2, y = nf.y + Math.floor(i / nf.perRow) * (nf.nd + nf.gap) + nf.nd / 2;
      wanted.set('nf:' + addr, { it: { id: 'nf:' + addr, address: addr, group: 'nf' }, xy: [x, y], kind: 'nf', group: 'nf' });
    });
    if (this.data.you) wanted.set('you', { it: { id: 'you', group: this.data.you.group, you: true }, xy: this.slot(L, this.data.you.group, 0, true), kind: 'you', group: this.data.you.group });

    // remove dots that are gone
    for (const [id, dot] of this.dots) if (!wanted.has(id)) { dot.el.remove(); this.dots.delete(id); }

    const moves = [];
    let order = 0;
    for (const [id, w] of wanted) {
      let dot = this.dots.get(id);
      const size = w.kind === 'nf' ? L.nf.nd : w.group === 'pending' ? (L.pile ? L.pile.d : L.d * 0.85) : L.d;
      if (!dot) {
        let from = w.xy;
        if (intro && !reduce && w.kind !== 'nf') from = this.pileSlot(L, order, center);
        else if (this.data.streaming === false && this.spawnFrom && w.kind !== 'nf' && !reduce) from = this.spawnFrom;
        else if (L.pile && w.group !== 'pending' && w.kind !== 'nf' && !reduce) from = [L.pile.cx, L.pile.cy];
        dot = { id, el: this.makeDot(w, size, intro && !reduce ? 'pending' : w.group), x: from[0], y: from[1], it: w.it, kind: w.kind, group: w.group, size };
        this.place(dot, dot.x, dot.y);
        this.gDots.append(dot.el);
        this.dots.set(id, dot);
        if (intro && !reduce && w.kind !== 'nf') moves.push({ dot, to: w.xy, delay: introDelay + Math.min(order, 140) * Math.min(14, 1400 / Math.max(1, wanted.size)), recolor: w.group });
        else if ((from[0] !== w.xy[0] || from[1] !== w.xy[1])) moves.push({ dot, to: w.xy, delay: Math.min(order, 60) * 30 });
        order++;
      } else {
        dot.it = w.it;
        if (dot.group !== w.group || dot.size !== size || dot.kind !== w.kind) {
          const fresh = this.makeDot(w, size, w.group);
          dot.el.replaceWith(fresh);
          dot.el = fresh; dot.group = w.group; dot.size = size; dot.kind = w.kind;
          this.place(dot, dot.x, dot.y);
        }
        if (Math.abs(dot.x - w.xy[0]) > 0.5 || Math.abs(dot.y - w.xy[1]) > 0.5) {
          if (animate && !reduce) moves.push({ dot, to: w.xy, delay: 0 });
          else { dot.x = w.xy[0]; dot.y = w.xy[1]; this.place(dot, dot.x, dot.y); }
        }
      }
    }
    // the You marker sits on top of everything
    const yd = this.dots.get('you');
    if (yd) this.gDots.append(yd.el);
    this.drawYouLabel(L, moves.length && animate && !reduce ? 'later' : 'now');
    if (moves.length && (animate || intro) && !reduce) this.run(moves);
    else for (const m of moves) { m.dot.x = m.to[0]; m.dot.y = m.to[1]; this.place(m.dot, m.dot.x, m.dot.y); if (m.recolor) this.recolor(m.dot, m.recolor); }
    if (this.hot && !this.dots.has(this.hot.id)) this.hot = null;
  }

  makeDot(w, size, cls) {
    const r = size / 2;
    if (w.kind === 'you') {
      return s('g', { class: 'dot you' },
        s('circle', { r: 9 + 6, class: 'you-halo' }),
        s('circle', { r: 9, class: 'you-dot' }));
    }
    if (w.kind === 'nf') return s('g', { class: 'dot' }, s('circle', { r: Math.max(1.5, r - 0.75), class: 'd nf' }));
    // a bot square fits inside the round slot of the sunflower layout: its diagonal (side times 1.41) stays within
    // the dot's diameter, so squares keep the same gap to their neighbours as the round dots
    if (w.kind === 'bot') { const q = size * 0.7; return s('g', { class: 'dot' }, s('rect', { x: -q / 2, y: -q / 2, width: q, height: q, rx: 1.5, class: `d ring ${cls}` })); }
    return s('g', { class: 'dot' }, s('circle', { r: cls === 'neutral' ? r - 2 : r, class: `d ring ${cls}` }));
  }
  recolor(dot, group) {
    const shape = dot.el.firstChild;
    if (!shape || dot.kind === 'you') return;
    shape.setAttribute('class', `d ring ${group}`);
    if (group === 'neutral' && shape.tagName === 'circle') shape.setAttribute('r', dot.size / 2 - 2);
  }
  place(dot, x, y) { dot.el.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`); }

  run(moves) {
    cancelAnimationFrame(this.anim);
    const dur = 600;
    const t0 = performance.now();
    for (const m of moves) {
      m.fx = m.dot.x; m.fy = m.dot.y;
      const dx = m.to[0] - m.fx, dy = m.to[1] - m.fy, dist = Math.hypot(dx, dy) || 1;
      const bend = (hash(m.dot.id) % 2 ? 1 : -1) * Math.min(80, dist * 0.22);
      m.cx = (m.fx + m.to[0]) / 2 - dy / dist * bend;
      m.cy = (m.fy + m.to[1]) / 2 + dx / dist * bend;
      m.done = false;
    }
    const step = now => {
      let live = false;
      for (const m of moves) {
        if (m.done) continue;
        const p = clamp((now - t0 - m.delay) / dur, 0, 1);
        if (p > 0 && m.recolor && !m.colored) { this.recolor(m.dot, m.recolor); m.colored = true; }
        const e = easeOut(p), u = 1 - e;
        const x = u * u * m.fx + 2 * u * e * m.cx + e * e * m.to[0];
        const y = u * u * m.fy + 2 * u * e * m.cy + e * e * m.to[1];
        m.dot.x = x; m.dot.y = y; this.place(m.dot, x, y);
        if (p >= 1) m.done = true; else live = true;
      }
      if (live) this.anim = requestAnimationFrame(step);
      else this.drawYouLabel(this.L, 'now');
    };
    this.anim = requestAnimationFrame(step);
  }

  drawLabels(L) {
    this.gBack.replaceChildren();
    this.gLabels.replaceChildren();
    this.clusterEls.clear();
    const items = this.visibleItems();
    for (const g of GROUPS) {
      const cl = L.clusters[g.key];
      const n = L.byGroup[g.key].length;
      const cx = cl.cx;
      const box = s('rect', { class: 'cluster-box', x: cl.cellX + 4, y: cl.labelY - 4, width: cl.cellW - 8, height: (cl.cy + cl.rowR + 10) - (cl.labelY - 4), rx: 16 });
      const grp = s('g', { class: 'cluster-g', 'data-group': g.key }, box);
      if (this.interactive) {
        grp.setAttribute('tabindex', '0');
        grp.setAttribute('role', 'group');
        const people = L.byGroup[g.key].filter(i => !i.bot).length, bots = n - people;
        grp.setAttribute('aria-label', `${g.name}: ${plural(people, 'person', 'people')}${bots ? ` and ${plural(bots, 'bot', 'bots')}` : ''}${this.data.you && this.data.you.group === g.key ? ', and you' : ''}. ${this.data.subs?.[g.key] || ''} Use the arrow keys to move between wallets, Enter to pin one.`);
        grp.addEventListener('keydown', e => this.onKey(e, g.key));
        grp.addEventListener('blur', () => { if (!this.pinned) this.setHot(null); });
      }
      this.gBack.append(grp);
      this.clusterEls.set(g.key, grp);
      const top = cl.labelY;
      // the counts leave the user out: the group with the You dot says "+ you", so "0" next to You never reads
      // as a counting error
      const youHere = !!(this.data.you && this.data.you.group === g.key);
      const plus = youHere ? s('tspan', { class: 'svg-plus' }, ' + you') : null;
      if (this.hero) {
        this.gLabels.append(
          s('text', { x: cx, y: top + 26, 'text-anchor': 'middle', class: 'svg-count' }, String(n), plus),
          s('text', { x: cx, y: top + 46, 'text-anchor': 'middle', class: 'svg-label' }, g.name));
      } else {
        this.gLabels.append(
          s('text', { x: cx, y: top + 28, 'text-anchor': 'middle', class: 'svg-count' }, String(n), plus),
          s('text', { x: cx, y: top + 47, 'text-anchor': 'middle', class: 'svg-label' }, g.name),
          subText(cx, top + 64, this.data.subs?.[g.key] || '', cl.cellW - 12));
      }
      if (!n && !(this.data.you && this.data.you.group === g.key)) {
        this.gBack.append(s('circle', { cx, cy: cl.cy, r: L.d * 1.6, fill: 'none', class: 'grid-line', 'stroke-dasharray': '3 4' }));
        this.gLabels.append(s('text', { x: cx, y: cl.cy + 4, 'text-anchor': 'middle', class: 'svg-sub' }, 'none'));
      }
    }
    if (L.pile && this.data.streaming) {
      this.gLabels.append(
        s('text', { x: L.pile.cx, y: L.pile.labelY, 'text-anchor': 'middle', class: 'svg-clock' }, this.data.clock || 'The minute'),
        s('text', { x: L.pile.cx, y: L.pile.labelY + 16, 'text-anchor': 'middle', class: 'svg-sub' }, `${items.filter(i => i.group === 'pending').length} still to follow`));
    }
    if (L.nf) {
      const n = this.data.notFollowed.length;
      this.gLabels.append(s('text', { x: 0, y: L.nf.labelY, class: 'svg-label' }, this.hero || L.narrow ? `Not followed: ${plural(n, 'wallet', 'wallets')}, still counted` : `Not followed: ${plural(n, 'wallet', 'wallets')}, picked at random to leave out, still counted in the crowd`));
    }
  }

  drawYouLabel(L, when) {
    this.gFront.replaceChildren();
    if (!this.data.you || when === 'later') return;
    const yd = this.dots.get('you');
    if (!yd) return;
    const cl = L.clusters[this.data.you.group];
    const ang = -Math.PI / 5;
    const rr = Math.max(cl.r, 30) + 14;
    let lx = yd.x + rr * Math.cos(ang), ly = yd.y + rr * Math.sin(ang);
    const right = lx + 44 > (this.width || 800);
    if (right) lx = yd.x - rr * Math.cos(ang) - 44;
    const sx = yd.x + (right ? -1 : 1) * 15 * Math.cos(ang), sy = yd.y + 15 * Math.sin(ang);
    const ex = right ? lx + 44 : lx, ey = ly;
    this.gFront.append(
      s('line', { x1: sx, y1: sy, x2: ex, y2: ey, class: 'you-line-bg' }),
      s('line', { x1: sx, y1: sy, x2: ex, y2: ey, class: 'you-line' }),
      s('rect', { x: lx, y: ly - 13, width: 44, height: 26, rx: 13, class: 'you-pill' }),
      s('text', { x: lx + 22, y: ly + 5, 'text-anchor': 'middle', class: 'you-label' }, 'You'));
  }

  // Section: interaction
  bindPointer() {
    const pick = (e, radius) => {
      const pt = this.svg.createSVGPoint();
      pt.x = e.clientX; pt.y = e.clientY;
      const m = this.svg.getScreenCTM();
      if (!m) return null;
      const p = pt.matrixTransform(m.inverse());
      let best = null, bd = Infinity;
      for (const dot of this.dots.values()) {
        if (dot.group === 'pending') continue;
        const dd = Math.hypot(dot.x - p.x, dot.y - p.y);
        const reach = Math.max(radius, (dot.kind === 'you' ? 15 : dot.size / 2) + 6);
        if (dd < reach && dd < bd) { bd = dd; best = dot; }
      }
      return best;
    };
    this.svg.addEventListener('pointermove', e => {
      if (e.pointerType === 'touch') return;
      const dot = pick(e, 12);
      if (dot) { this.setHot(dot); this.tipFor(dot, e.clientX, e.clientY); this.svg.style.cursor = 'pointer'; }
      else { this.svg.style.cursor = ''; if (!this.pinned) { this.setHot(null); hideTip(this.svg); } }
    });
    this.svg.addEventListener('pointerleave', () => { if (!this.pinned) { this.setHot(null); } hideTip(this.svg); });
    this.svg.addEventListener('click', e => {
      const dot = pick(e, e.pointerType === 'touch' ? 18 : 12);
      if (!dot) { this.pin(null); hideTip(this.svg); return; }
      this.setHot(dot);
      // on touch the pinned card below shows the details, so no floating tooltip is left behind
      const touch = e.pointerType === 'touch' || e.pointerType === 'pen';
      if (touch) hideTip(this.svg);
      this.pin(dot, { touch });
      // a mouse click pins: the tooltip drops its "click to pin" line
      if (e.pointerType === 'mouse' && this.pinned) this.tipFor(dot, e.clientX, e.clientY);
    });
  }
  setHot(dot) {
    if (this.hot && this.hot.el.firstChild && this.hot.kind !== 'you') this.hot.el.firstChild.classList.remove('hot');
    this.hot = dot;
    if (dot && dot.el.firstChild && dot.kind !== 'you') dot.el.firstChild.classList.add('hot');
  }
  // opts.touch: pinned by a tap, so the page scrolls the details card into view
  pin(dot, opts = {}) {
    this.pinned = dot && dot.kind !== 'nf' ? dot : null;
    if (this.onPin) this.onPin(this.pinned ? (this.pinned.kind === 'you' ? { you: true } : this.pinned.it) : null, opts);
  }
  tipContent(dot) {
    if (dot.kind === 'you') return [h('strong', {}, 'You'), h('span', { class: 'row' }, this.data.youLine || 'The wallet you are looking at.')];
    if (dot.kind === 'nf') return [h('strong', {}, 'Not followed'), h('code', {}, dot.it.address), h('span', { class: 'row' }, 'Bought in this window. Left out of the random sample, still counted.')];
    const w = dot.it.w;
    if (!w) return [h('strong', {}, 'Wallet')];
    return [
      h('strong', {}, fateWords(w, this.tw)),
      h('code', {}, w.address),
      h('span', { class: 'row' }, walletLine(w, this.tw)),
      h('span', { class: 'row' }, `${plural(w.trades || 0, 'trade', 'trades')} in this token${w.botLike ? '. Bot-like: counted apart from people' : ''}${w.exitSeenPartly ? '. We saw only part of the sales' : ''}.`),
      this.interactive && this.pinned !== dot ? h('span', { class: 'row muted' }, 'Click to pin the details below.') : null,
    ];
  }
  tipFor(dot, x, y) { showTip(this.tipContent(dot), x, y, { owner: this.svg }); }
  tipAtDot(dot) {
    const m = this.svg.getScreenCTM();
    if (!m) return;
    const pt = this.svg.createSVGPoint(); pt.x = dot.x; pt.y = dot.y;
    const p = pt.matrixTransform(m);
    showTip(this.tipContent(dot), p.x, p.y - 6, { owner: this.svg });
  }
  onKey(e, gk) {
    const list = this.L.byGroup[gk].map(it => this.dots.get(it.id)).filter(Boolean);
    if (this.data.you && this.data.you.group === gk) list.unshift(this.dots.get('you'));
    if (!list.length) return;
    let i = this.hot ? list.indexOf(this.hot) : -1;
    if (['ArrowRight', 'ArrowDown'].includes(e.key)) i = (i + 1) % list.length;
    else if (['ArrowLeft', 'ArrowUp'].includes(e.key)) i = (i - 1 + list.length) % list.length;
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = list.length - 1;
    else if (e.key === 'Enter' || e.key === ' ') { if (this.hot) { e.preventDefault(); this.pin(this.hot); } return; }
    else if (e.key === 'Escape') { this.setHot(null); this.pin(null); hideTip(this.svg); return; }
    else return;
    e.preventDefault();
    const dot = list[i];
    this.setHot(dot);
    this.tipAtDot(dot);
    const w = dot.it && dot.it.w;
    announce(dot.kind === 'you' ? 'You' : w ? `${i + 1} of ${list.length}. ${fateWords(w, this.tw)}. ${walletLine(w, this.tw)}` : '');
  }
}

// small static preview for example cards: four mini spirals by count
export function miniCrowd(preview, { you = null } = {}) {
  const W = 300, Hh = 92;
  const keys = [['ahead', preview.ahead], ['loss', preview.loss], ['holding', preview.holding], ['neutral', preview.neutral]];
  const max = Math.max(4, ...keys.map(k => k[1] + (you === k[0] ? 6 : 0)));
  const cellW = W / 4;
  const d = clamp((Math.min(cellW, Hh) - 10) / 2 / (0.62 * Math.sqrt(max) + 0.5), 3, 9);
  const c = 0.62 * d;
  const g = s('g');
  keys.forEach(([k, n], ci) => {
    const cx = cellW * ci + cellW / 2, cy = Hh / 2;
    const skip = you === k ? Math.ceil(Math.pow((d * 1.6 + d / 2 + 1) / c, 2)) : 0;
    for (let i = 0; i < n; i++) {
      const j = i + skip;
      const r = c * Math.sqrt(j + 0.5), th = j * GA;
      g.append(s('circle', { cx: (cx + r * Math.cos(th)).toFixed(1), cy: (cy + r * Math.sin(th)).toFixed(1), r: k === 'neutral' ? d / 2 - 0.8 : d / 2, class: `d ring ${k}`, 'stroke-width': k === 'neutral' ? 1.6 : 1.2 }));
    }
    if (you === k) g.append(s('circle', { cx, cy, r: d * 1.6, class: 'you-halo' }), s('circle', { cx, cy, r: d, class: 'you-dot' }));
    if (!n && you !== k) g.append(s('circle', { cx, cy, r: 6, fill: 'none', class: 'grid-line', 'stroke-dasharray': '2 3' }));
  });
  return s('svg', { viewBox: `0 0 ${W} ${Hh}`, 'aria-hidden': 'true', focusable: 'false' }, g);
}
