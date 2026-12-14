// Draws any frame of the text scenes of the demo film: window.__scene(id, frame, frames).
// video/render.mjs puts the data in window.__data first: numbers and lines read from the live site at
// render time (its examples, its pages and its Solana Action), the endpoint list of README.md and the
// site's own lines from public/index.html. Nothing here is typed in by hand.
(() => {
  const S = document.getElementById('stage');
  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const ease = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
  const ramp = (f, a, b) => ease(clamp((f - a) / (b - a)));
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const show = (e, o, dy = 16) => { e.style.opacity = o; e.style.transform = `translateY(${((1 - o) * dy).toFixed(2)}px)`; };
  const NS = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  // the site's mark (public/img/logo.svg), in the ink of the page
  const logo = size => { const s = svg('svg', { viewBox: '0 0 40 40', width: size, height: size, class: 'logo' }); s.style.color = '#1d1a2e'; s.append(svg('use', { href: '/img/logo.svg#logo' })); return s; };
  // a seeded shuffle, so the hook draws the same crowd in every render
  const shuffle = (list, seed) => { const a = list.slice(); let x = seed; for (let i = a.length - 1; i > 0; i--) { x = (x * 1103515245 + 12345) % 2147483648; const j = x % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  let built = null, E = {};
  const curtain = (f, n, inF = 14, outF = 16) => { E.curtain.style.opacity = clamp((inF ? 1 - ramp(f, 0, inF) : 0) + (outF ? ramp(f, n - outF, n) : 0)); };
  // a caption pill, as the film draws it over the live site: caps are [from, to, text] in frames
  const caption = (f, caps) => {
    const c = (caps || []).find(x => f >= x[0] && f < x[1]);
    if (!c) { E.cap.style.opacity = 0; return; }
    if (E.cap.textContent !== c[2]) E.cap.textContent = c[2];
    const o = ramp(f, c[0], c[0] + 10) * (1 - ramp(f, c[1] - 10, c[1]));
    E.cap.style.opacity = o; E.cap.style.transform = `translateX(-50%) translateY(${((1 - o) * 10).toFixed(2)}px)`;
  };
  const COL = { ahead: '#0f9d76', loss: '#e8553f', holding: '#5b4bdb', neutral: '#8d8678', bot: '#8d8678', nf: '#cfc3ad', grey: '#cfc3ad' };

  const build = {
    hook() {
      const D = window.__data.hook;
      E.bg = el('div', 'dots-bg');
      const t = el('div', 'hook-text');
      E.kick = el('div', 'kicker', D.kicker);
      E.h1 = el('h1');
      E.h1.append(D.big[0], el('span', 'mark', D.big[1]), D.big[2]);
      E.l2 = el('p', 'l2', D.line2);
      E.l3 = el('p', 'l3', D.line3);
      t.append(E.kick, E.h1, E.l2, E.l3);
      // the crowd of that minute: one dot per wallet, the one real wallet in the middle; the wallets that
      // were followed nearest to it, the ones left out of the sample on the outside
      E.viz = svg('svg', { class: 'hook-viz', viewBox: '-220 -220 440 440' });
      const n = D.groups.reduce((a, g) => a + g.n, 0);
      const followed = D.groups.filter(g => g.key !== 'nf');
      const inner = shuffle(followed.flatMap(g => Array.from({ length: g.n }, () => g.key)), 7);
      const order = [...inner, ...Array.from({ length: D.groups.find(g => g.key === 'nf')?.n || 0 }, () => 'nf')];
      const GA = Math.PI * (3 - Math.sqrt(5)), c = 200 / Math.sqrt(n + 2);
      E.dots = order.map((key, i) => {
        const k = i + 2, r = c * Math.sqrt(k), th = k * GA;
        const x = r * Math.cos(th), y = r * Math.sin(th);
        const g = svg('g', { transform: `translate(${x.toFixed(1)} ${y.toFixed(1)})` });
        const sh = key === 'bot' ? svg('rect', { x: -6, y: -6, width: 12, height: 12, rx: 2 }) : svg('circle', { r: 7 });
        g.append(sh);
        E.viz.append(g);
        return { g, sh, key, i, x, y };
      });
      E.you = svg('g');
      E.you.append(svg('circle', { r: 15, fill: '#ffcf3f' }), svg('circle', { r: 9, fill: '#1d1a2e' }));
      E.viz.append(E.you);
      E.youTag = svg('g');
      E.youTag.append(svg('line', { x1: 10, y1: -10, x2: 42, y2: -40, stroke: '#1d1a2e', 'stroke-width': 2 }), svg('rect', { x: 36, y: -62, width: 54, height: 28, rx: 14, fill: '#ffcf3f', stroke: '#1d1a2e', 'stroke-width': 2 }));
      const tt = svg('text', { x: 63, y: -42, 'text-anchor': 'middle', 'font-family': 'Bricolage Grotesque', 'font-weight': 800, 'font-size': 16, fill: '#1d1a2e' }); tt.textContent = 'You';
      E.youTag.append(tt);
      E.viz.append(E.youTag);
      E.legend = el('div', 'legend');
      E.legs = D.groups.map(g => { const s = el('span'); s.append(el('i', `sw ${g.key}`), el('b', null, String(g.n)), g.label); E.legend.append(s); return s; });
      // where the numbers come from, as the site says it beside the same numbers
      E.attrib = el('div', 'hook-attrib'); E.attrib.append(el('span', 'attrib', D.attrib));
      E.curtain = el('div', 'curtain');
      S.append(E.bg, t, E.viz, E.legend, E.attrib, E.curtain);
    },
    title() {
      const D = window.__data.title;
      E.glow = el('div', 'sunglow'); E.bg = el('div', 'dots-bg');
      const c = el('div', 'center');
      E.logo = logo(112); E.name = el('div', 'name', D.name);
      E.tag = el('div', 'tag', D.tag);
      E.chips = el('div', 'chips');
      E.chipEls = D.chips.map((t, i) => { const e = el('span', i === 0 ? 'chip sun' : 'chip', t); E.chips.append(e); return e; });
      c.append(E.logo, E.name, E.tag, E.chips);
      E.curtain = el('div', 'curtain');
      S.append(E.glow, E.bg, c, E.curtain);
    },
    coingecko() {
      const D = window.__data.coingecko;
      E.bg = el('div', 'dots-bg');
      E.t = el('div', 'ttl', D.title); E.s = el('div', 'sub', D.sub);
      E.box = el('div', 'eps');
      E.rows = D.rows.map(r => {
        const row = el('div', 'ep');
        const code = el('code');
        // the common start of the on-chain paths in grey, the part that differs in ink
        const m = r.ep.match(/^(\/onchain\/networks\/solana|\/onchain)(.*)$/);
        if (m) code.append(el('span', 'p', m[1]), m[2]); else code.append(r.ep);
        row.append(el('span', 'n', r.k), code, el('span', 'w', r.why));
        E.box.append(row);
        return row;
      });
      // where the data comes from, beside the title; the captions below carry the call count
      E.attr = el('div', 'cg-attrib'); E.attr.append(el('span', 'attrib', D.attrib));
      E.cap = el('div', 'cap');
      E.curtain = el('div', 'curtain');
      S.append(E.bg, E.t, E.attr, E.s, E.box, E.cap, E.curtain);
    },
    solana() {
      const D = window.__data.solana;
      E.bg = el('div', 'dots-bg');
      E.t = el('div', 'ttl', D.title); E.s = el('div', 'sub', D.sub);
      E.items = el('div', 'items');
      E.itemEls = D.items.map((it, i) => {
        const e = el('div', 'item');
        const p = el('p');
        for (const part of it.p) p.append(part.code ? el('code', null, part.code) : part);
        const body = el('div'); body.append(el('h3', null, it.h), p);
        e.append(el('span', 'ic', String(i + 1)), body);
        E.items.append(e);
        return e;
      });
      E.panel = el('div', 'panel');
      const bar = el('div', 'bar'); bar.append(el('i'), el('i'), el('i'), el('b', null, D.barTitle), ` ${D.barSub}`);
      E.term = el('div', 'term-box');
      E.panel.append(bar, E.term);
      E.cap = el('div', 'cap');
      E.curtain = el('div', 'curtain');
      S.append(E.bg, E.t, E.s, E.items, E.panel, E.cap, E.curtain);
    },
    outro() {
      const D = window.__data.outro;
      E.glow = el('div', 'sunglow'); E.bg = el('div', 'dots-bg');
      const c = el('div', 'center');
      E.logo = logo(92); E.name = el('div', 'name', D.name);
      E.tag = el('div', 'tag', D.tag);
      E.links = el('div', 'links');
      E.linkEls = D.links.map(([k, v, small]) => { const a = el('div', 'k', k), b = el('div', small ? 'v small' : 'v', v); E.links.append(a, b); return [a, b]; });
      c.append(E.logo, E.name, E.tag, E.links);
      E.foot = el('div', 'foot');
      for (const [text, bold] of D.foot) E.foot.append(bold ? el('b', null, text) : text);
      E.curtain = el('div', 'curtain');
      S.append(E.glow, E.bg, c, E.foot, E.curtain);
    },
  };

  const draw = {
    // the number lands first, the crowd grows around the one wallet, then takes the colours of what each
    // wallet did next on the cue
    hook(f, n) {
      const D = window.__data.hook;
      const cue = D.cue;
      E.bg.style.opacity = 0.8;
      show(E.kick, ramp(f, 0, 10), 10);
      show(E.h1, ramp(f, 3, 16), 18);
      show(E.l2, ramp(f, cue - 4, cue + 12), 12);
      show(E.l3, ramp(f, cue + 64, cue + 82), 12);
      const N = E.dots.length;
      E.you.style.opacity = ramp(f, 2, 10);
      E.you.setAttribute('transform', `scale(${(0.6 + 0.4 * ramp(f, 2, 12)).toFixed(3)})`);
      E.youTag.style.opacity = ramp(f, 14, 24);
      for (const d of E.dots) {
        // the whole ring is drawn within the first second, so the frame is full from the start
        const a = 2 + (d.i / N) * 20;
        const o = ramp(f, a, a + 8);
        d.g.style.opacity = o;
        d.g.setAttribute('transform', `translate(${d.x.toFixed(1)} ${d.y.toFixed(1)}) scale(${(0.4 + 0.6 * o).toFixed(3)})`);
        // the colours spread from the middle outwards over 30 frames
        const c = ramp(f, cue + (d.i / N) * 24, cue + (d.i / N) * 24 + 6);
        const col = c > 0.5 ? COL[d.key] : COL.grey;
        const hollow = c > 0.5 && (d.key === 'nf' || d.key === 'neutral');
        d.sh.setAttribute('fill', hollow ? '#fffdf8' : col);
        d.sh.setAttribute('stroke', hollow ? col : 'none');
        d.sh.setAttribute('stroke-width', d.key === 'neutral' ? 2.6 : 1.6);
      }
      E.legs.forEach((l, i) => show(l, ramp(f, cue + 4 + i * 3, cue + 16 + i * 3), 8));
      show(E.attrib, ramp(f, cue + 22, cue + 34), 8);
      S.style.transform = `scale(${1 + 0.015 * (f / n)})`;
      curtain(f, n, 0, 14);
    },
    title(f, n) {
      E.glow.style.opacity = ramp(f, 0, 30);
      E.bg.style.opacity = ramp(f, 0, 30) * 0.9;
      show(E.logo, ramp(f, 0, 12), 20); E.logo.style.transform += ` scale(${0.85 + 0.15 * ramp(f, 0, 14)}) rotate(${(-40 * (1 - ramp(f, 0, 18))).toFixed(2)}deg)`;
      show(E.name, ramp(f, 2, 14), 18);
      show(E.tag, ramp(f, 6, 18), 12);
      E.chipEls.forEach((c, i) => show(c, ramp(f, 12 + i * 4, 24 + i * 4), 10));
      S.style.transform = `scale(${1 + 0.02 * (f / n)})`;
      curtain(f, n, 8, 12);
    },
    coingecko(f, n) {
      const D = window.__data.coingecko;
      S.style.transform = 'none';
      E.bg.style.opacity = 0.6;
      show(E.t, ramp(f, 4, 22)); show(E.s, ramp(f, 8, 26)); show(E.attr, ramp(f, 8, 26), 10);
      show(E.box, ramp(f, 12, 28), 16);
      // the rows arrive quickly, so the whole table holds for most of the scene
      E.rows.forEach((r, i) => {
        show(r, ramp(f, 16 + i * 3, 26 + i * 3), 8);
        r.classList.toggle('hot', D.hot.includes(D.rows[i].k) && f >= D.hotAt && f < n - 10);
      });
      // then a slow push in on the rows that are marked
      if (!E.origin) {
        const hot = E.rows.filter((r, i) => D.hot.includes(D.rows[i].k));
        if (hot.length) { const top = hot[0].offsetTop, bot = hot.at(-1).offsetTop + hot.at(-1).offsetHeight; E.origin = `50% ${((top + bot) / 2).toFixed(1)}px`; }
      }
      E.box.style.transformOrigin = E.origin || '50% 30%';
      E.box.style.transform += ` scale(${(1 + 0.045 * ramp(f, D.hotAt, n - 14)).toFixed(4)})`;
      caption(f, D.caps);
      curtain(f, n, 12, 14);
    },
    solana(f, n) {
      const D = window.__data.solana;
      S.style.transform = 'none';
      E.bg.style.opacity = 0.6;
      show(E.t, ramp(f, 4, 22)); show(E.s, ramp(f, 10, 30));
      E.itemEls.forEach((e, i) => show(e, ramp(f, 14 + i * 10, 30 + i * 10), 12));
      show(E.panel, ramp(f, 14, 30), 18);
      // the live answer is in the panel as it comes in; then the lines that make it a Solana Action are
      // marked and the rest steps back
      if (!E.lines) {
        E.lines = D.lines.map(l => { const e = el('div', `ln${l.cls ? ' ' + l.cls : ''}`, l.text || ' '); if (l.gap) e.style.marginBottom = `${l.gap}px`; E.term.append(e); return { e, l }; });
      }
      const mark = ramp(f, D.markAt, D.markAt + 16);
      for (const { e, l } of E.lines) {
        e.style.background = l.mark ? `rgba(255,207,63,${(0.22 * mark).toFixed(3)})` : 'transparent';
        e.style.opacity = l.mark ? 1 : (1 - 0.45 * mark).toFixed(3);
      }
      caption(f, D.caps);
      curtain(f, n, 12, 14);
    },
    outro(f, n) {
      E.glow.style.opacity = ramp(f, 0, 30);
      E.bg.style.opacity = ramp(f, 0, 40) * 0.9;
      // everything is up within a second, and the card holds for about six before it fades
      show(E.logo, ramp(f, 0, 12), 16); show(E.name, ramp(f, 2, 14), 14); show(E.tag, ramp(f, 4, 18), 12);
      E.linkEls.forEach(([a, b], i) => { const o = ramp(f, 6 + i * 4, 20 + i * 4); show(a, o, 10); show(b, o, 10); });
      show(E.foot, ramp(f, 12, 28), 8);
      S.style.transform = `scale(${1 + 0.02 * (f / n)})`;
      curtain(f, n, 8, 26);
    },
  };

  window.__scene = (id, f, n) => {
    if (built !== id) { S.replaceChildren(); S.style.transform = 'none'; E = {}; build[id](); built = id; }
    draw[id](f, n);
  };
  window.__ready = true;
})();
