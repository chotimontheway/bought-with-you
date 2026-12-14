// Put into every page of the live site while the demo film is made (video/render.mjs adds it before the
// site's own scripts run, with window.__film set first). It draws a camera, a cursor, captions, a
// highlight and fades over the page; it never changes what the site shows or asks its server.
//
// The film is made frame by frame, much slower than real time, so the page runs on a film clock:
// performance.now and requestAnimationFrame move one frame (1/30 s) for each frame of the film, and so do
// the page's CSS animations and transitions. Animations of the site (the crowd's dots flying into their
// groups, the 9 second replay) therefore play on screen at their real speed. Network answers arrive in
// real time; Date is left alone, so "saved 7 days ago" and "checked at" are the real clock.
(() => {
  const F = window.__film || {};
  const FRAME_MS = 1000 / (F.fps || 30);

  // Section: the film clock
  const realPerfNow = performance.now.bind(performance);
  const base = realPerfNow();
  let now = 0;
  performance.now = () => base + now;
  let queue = [], nextId = 0;
  window.requestAnimationFrame = cb => { const id = ++nextId; queue.push({ id, cb }); return id; };
  window.cancelAnimationFrame = id => { queue = queue.filter(q => q.id !== id); };
  const started = new WeakMap();
  const syncAnimations = () => {
    for (const a of document.getAnimations()) {
      let t0 = started.get(a);
      if (t0 === undefined) {
        // an animation that ended before the film saw it stays as it is
        if (a.playState === 'finished') { started.set(a, null); continue; }
        t0 = now - (Number(a.currentTime) || 0);
        started.set(a, t0);
      }
      if (t0 === null) continue;
      try { a.pause(); a.currentTime = Math.max(0, now - t0); } catch { /* an animation that was cancelled */ }
    }
  };
  // one step of the clock: the frames queued for the next paint run with the new time
  const step = dt => {
    now += dt;
    const due = queue; queue = [];
    for (const q of due) { try { q.cb(base + now); } catch (e) { setTimeout(() => { throw e; }); } }
    syncAnimations();
  };
  window.__step = (n = 1) => { for (let i = 0; i < n; i++) step(FRAME_MS); return true; };
  // runs the clock on by ms without filming (used only to measure a page once it has settled)
  window.__pump = ms => { for (let t = 0; t < ms; t += 16) step(16); return true; };

  const q = s => document.querySelector(s);
  const qa = s => [...document.querySelectorAll(s)];
  const R = e => { if (!e) return null; const r = e.getBoundingClientRect(); return r.width || r.height ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; };
  const union = list => {
    const rs = list.filter(Boolean);
    if (!rs.length) return null;
    const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y));
    return { x, y, w: Math.max(...rs.map(r => r.x + r.w)) - x, h: Math.max(...rs.map(r => r.y + r.h)) - y };
  };
  const secOf = id => { const h = document.getElementById(id); return h ? h.closest('section') : null; };
  const txt = e => (e ? e.innerText.replace(/\s+/g, ' ').trim() : '');

  // where things are on the page, in page pixels, with the camera at rest; and the texts the captions use
  window.__measure = () => {
    const b = document.body, keep = b.style.transform;
    b.style.transform = 'none';
    const crowd = secOf('crowdH'), tl = secOf('tlH'), qs = secOf('qH'), pulse = secOf('pulseH');
    // one wallet in the "sold at a loss" cluster, near its middle, for the hover
    let lossDot = null;
    if (crowd) {
      const dots = qa('.crowd-svg g.dot').filter(g => g.querySelector('.d.loss'));
      const rs = dots.map(R).filter(Boolean);
      if (rs.length) {
        const cx = rs.reduce((a, r) => a + r.x + r.w / 2, 0) / rs.length, cy = rs.reduce((a, r) => a + r.y + r.h / 2, 0) / rs.length;
        const best = rs.reduce((a, r) => (Math.hypot(r.x + r.w / 2 - cx - 14, r.y + r.h / 2 - cy) < Math.hypot(a.x + a.w / 2 - cx - 14, a.y + a.h / 2 - cy) ? r : a));
        lossDot = { x: best.x + best.w / 2, y: best.y + best.h / 2 };
      }
    }
    const answer = q('.card.answer');
    const tiles = answer ? qa('.card.answer .tiles .tile') : [];
    const out = {
      docH: b.offsetHeight,
      header: R(q('header.top')),
      // home
      heroGrid: R(q('.hero-grid')),
      heroFig: R(q('.hero-figure')),
      heroH1: R(q('.hero h1')),
      heroCap: R(q('.hero-figure figcaption')),
      nfLabel: R(qa('.crowd-svg text').find(t => /^Not followed/.test(t.textContent))),
      find: R(q('form.find')),
      connect: R(q('.or-connect')),
      examples: R(q('section.examples')),
      exCards: qa('section.examples .ex').map(R),
      exBtn: R(q('section.examples .ex a.btn')),
      exAttr: R(q('section.examples .attr')),
      // result: the top
      rTop: R(q('.r-top')),
      rHead: R(q('.r-head')),
      rMeta: R(q('.r-meta')),
      answer: R(answer),
      lead: R(q('.card.answer h2.lead')),
      when: R(q('.card.answer .when')),
      rest: R(q('.card.answer p.rest')),
      tiles: tiles.map(R),
      shareBtn: R(q('.card.answer .share-inline')),
      // the crowd
      crowd: R(crowd),
      crowdHead: R(crowd && crowd.querySelector('.sec-head')),
      crowdTools: R(crowd && crowd.querySelector('.crowd-tools')),
      replay: R(crowd && crowd.querySelector('.replay')),
      replayBtn: R(crowd && crowd.querySelector('.replay-play')),
      replayTop: R(crowd && crowd.querySelector('.replay-top')),
      stage: R(crowd && crowd.querySelector('.crowd-stage')),
      lossDot,
      // the legend entry "Bots hidden 7"
      bots: R(crowd && [...crowd.querySelectorAll('.crowd-tools .lg')].find(e => /^Bots/.test(e.textContent.trim()))),
      // one seller who sold at a loss on the exit timeline, the latest of them, for the hover: its tooltip
      // then sits clear of the "Half the sellers were out by" label
      tlDot: (() => {
        const rs = (tl ? [...tl.querySelectorAll('.tl-stage svg circle.d.ring.loss')] : []).map(R).filter(Boolean);
        if (!rs.length) return null;
        const best = rs.reduce((a, r) => (r.x > a.x ? r : a));
        return { x: best.x + best.w / 2, y: best.y + best.h / 2 };
      })(),
      // the exit timeline
      tl: R(tl),
      tlHead: R(tl && tl.querySelector('.sec-head')),
      tlLegend: R(tl && tl.querySelector('.legend')),
      tlStage: R(tl && tl.querySelector('.tl-stage')),
      // the exit queue
      qs: R(qs),
      qHead: R(qs && qs.querySelector('.sec-head')),
      qChips: R(qs && qs.querySelector('.chips')),
      qSentence: R(qs && qs.querySelector('.q-sentence')),
      qLine: R(qs && qs.querySelector('.q-line-wrap')),
      qTank: R(qs && qs.querySelector('.tank')),
      qTiles: R(qs && qs.querySelector('.q-tiles')),
      // check on your crowd
      pulse: R(pulse),
      pulseIntro: R(pulse && pulse.querySelector('.pulse-intro')),
      pulseBtn: R(pulse && pulse.querySelector('.pulse-cta .btn')),
      pulseSince: R(pulse && pulse.querySelector('.pulse-since')),
      pulseLead: R(pulse && pulse.querySelector('.pulse-lead')),
      pulseTiles: R(pulse && pulse.querySelector('.pulse-tiles')),
      pulseYou: R(pulse && pulse.querySelector('.pulse-you')),
      pulseList: R(pulse && pulse.querySelector('.pulse-list')),
      pulseAttr: R(pulse && pulse.querySelector('.pulse-result .attr')),
      method: R(q('.layout > section:last-child')),
      text: {
        lead: txt(q('.card.answer h2.lead')),
        when: txt(q('.card.answer .when')),
        rest: txt(q('.card.answer p.rest')),
        tiles: tiles.map(txt),
        legend: txt(crowd && crowd.querySelector('.legend')),
        replayTop: txt(crowd && crowd.querySelector('.replay-top')),
        tl: txt(tl),
        qSentence: txt(qs && qs.querySelector('.q-sentence')),
        qs: txt(qs),
        tank: txt(qs && qs.querySelector('.tank')),
        pulseLead: txt(pulse && pulse.querySelector('.pulse-lead')),
        pulseYou: txt(pulse && pulse.querySelector('.pulse-you')),
        pulseErr: txt(pulse && pulse.querySelector('.field-err')),
        method: txt(q('.layout > section:last-child')),
        hero: txt(q('.hero')),
        examples: txt(q('section.examples')),
      },
    };
    b.style.transform = keep;
    return out;
  };
  // the share dialog: it sits in the top layer, so its boxes are in frame pixels already
  window.__measureDialog = () => {
    const d = q('#shareDlg[open]');
    if (!d) return null;
    const btns = qa('#shareDlg .share-actions .btn');
    return {
      dlg: R(d), canvas: R(q('#shareDlg canvas')),
      blinkBtn: R(btns.find(b => /Blink/.test(b.textContent))), blinkNote: R(q('#blinkNote')),
      text: txt(d),
    };
  };
  // all the text a viewer can read on the page now, to check the numbers of a caption against
  window.__text = () => `${document.body.innerText}\n${(q('#tip') || {}).innerText || ''}`;

  // Section: what the film draws over the page
  // EDGE: the strip at the band's top where a cut line of text is looked for; SOFT: the height over which
  // the page fades into the band, so a block the band cuts dissolves instead of ending on a hard line
  const BAND = Number.isFinite(F.band) ? F.band : 150, EDGE = 14, SOFT = 52;
  const PAPER = '#fff8ec', INK = '#1d1a2e', SUN = '#ffcf3f';
  // the top of the band for this frame: where it should be, or higher, over the glyphs of any line of
  // text that its soft edge would cut in half, so a line at the foot of a shot shows whole or not at all
  const bandTop = () => {
    const T = 720 - BAND;
    let top = T;
    for (let x = 12; x < 1280; x += 32) {
      for (const dy of [1, 5, 9, 13]) {
        const r = document.caretRangeFromPoint(x, T + dy);
        const n = r && r.startContainer;
        if (!n || n.nodeType !== 3 || !n.length) continue;
        const k = Math.min(r.startOffset, n.length - 1);
        r.setStart(n, k); r.setEnd(n, k + 1);
        const g = r.getBoundingClientRect();
        if (!g.height || g.height > 60) continue;
        const gt = g.top + g.height * 0.12, gb = g.bottom - g.height * 0.12;
        if (gb > T + 2 && gt < T + EDGE) top = Math.min(top, gt - EDGE);
      }
    }
    return Math.max(T - 64, top);
  };

  let O = null;
  const css = (e, text) => { e.style.cssText = text; return e; };
  const make = () => {
    const root = document.documentElement;
    root.style.overflow = 'hidden';
    root.style.background = PAPER;
    document.body.style.transformOrigin = '0 0';
    O = {};
    // everything the film draws sits in one layer above the page, and above an open dialog too (a popover
    // shown after the dialog lies over it in the top layer)
    // the layer hangs on <html>, outside <body>, so it sets the body's font itself: the site's tooltip moves
    // in here and inherits it, as it does on the site
    O.root = css(document.createElement('div'), 'position:fixed;inset:0;width:1280px;height:720px;margin:0;padding:0;border:0;background:transparent;overflow:visible;pointer-events:none;color:inherit;font:400 1rem/1.5 var(--body);');
    O.root.setAttribute('popover', 'manual');
    const ov = 'position:fixed;pointer-events:none;';
    // cover: a patch in the colour of a card over the part of it beside a close-up, so no cut words show
    O.cover = css(document.createElement('div'), ov + 'opacity:0;');
    O.hl = css(document.createElement('div'), ov + 'border-radius:16px;opacity:0;');
    // the veil dims all but the highlight, lightly
    O.veil = css(document.createElement('div'), ov + 'border-radius:16px;opacity:0;');
    O.press = css(document.createElement('div'), ov + 'border-radius:14px;background:rgba(29,26,46,0.22);opacity:0;');
    O.rip = css(document.createElement('div'), ov + `width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;border:3px solid ${SUN};box-shadow:0 0 0 1.5px rgba(29,26,46,0.55);opacity:0;`);
    const NS = 'http://www.w3.org/2000/svg';
    O.cur = document.createElementNS(NS, 'svg');
    O.cur.setAttribute('viewBox', '0 0 26 26');
    css(O.cur, ov + 'width:30px;height:30px;margin:-2px 0 0 -3px;opacity:0;filter:drop-shadow(0 3px 6px rgba(29,26,46,0.35));');
    const arrow = document.createElementNS(NS, 'path');
    arrow.setAttribute('d', 'M3 2 L3 20.5 L7.8 16 L11.2 23.6 L14.4 22.2 L11 14.8 L17.6 14.8 Z');
    arrow.setAttribute('fill', INK);
    arrow.setAttribute('stroke', '#ffffff');
    arrow.setAttribute('stroke-width', '1.5');
    arrow.setAttribute('stroke-linejoin', 'round');
    O.cur.append(arrow);
    O.scrim = css(document.createElement('div'), ov + `left:0;right:0;bottom:0;top:${720 - BAND}px;background:linear-gradient(to bottom,rgba(255,248,236,0) 0,rgba(255,248,236,0.35) ${SOFT * 0.35}px,rgba(255,248,236,0.8) ${SOFT * 0.7}px,${PAPER} ${SOFT}px);opacity:0;`);
    O.fade = css(document.createElement('div'), ov + `inset:0;background:${PAPER};opacity:0;`);
    // the head of a shot: paper over everything above a page y, fading out downwards (S.maskAbove)
    O.head = css(document.createElement('div'), ov + `left:0;right:0;top:0;background:linear-gradient(to top,rgba(255,248,236,0) 0,${PAPER} 12px);opacity:0;`);
    O.cap = css(document.createElement('div'), ov + `left:50%;bottom:34px;transform:translateX(-50%);width:max-content;max-width:1140px;padding:12px 28px;border-radius:999px;background:${INK};box-shadow:0 14px 40px -14px rgba(29,26,46,0.55);font:600 22px/1.35 "Atkinson Hyperlegible Next","Segoe UI",system-ui,sans-serif;color:${PAPER};text-align:center;opacity:0;`);
    // the site's tooltip is placed in frame pixels: it moves into this layer, where frame pixels are its own
    const tip = q('#tip');
    O.root.append(O.cover, O.hl);
    if (tip) O.root.append(tip);
    // the band lies over the veil, so it stays the colour of the paper when the page around a highlight is dimmed
    O.root.append(O.press, O.veil, O.head, O.scrim, O.rip, O.cur, O.fade, O.cap); // captions stay over a fade
    root.append(O.root);
    O.root.showPopover();
    O.raisedOver = null;
    O.capText = null;
  };

  window.__apply = S => {
    if (!O) make();
    // a dialog opened after the layer: show the layer again, so it lies over the dialog
    const dlg = q('dialog[open]');
    if (dlg && O.raisedOver !== dlg) { O.root.hidePopover(); O.root.showPopover(); O.raisedOver = dlg; }
    if (!dlg) O.raisedOver = null;
    window.scrollTo(0, 0);
    const b = document.body, docH = b.offsetHeight;
    const cam = S.cam || { fx: 640, fy: 360, s: 1 };
    const s = cam.s;
    let tx = 640 - cam.fx * s, ty = 360 - cam.fy * s;
    tx = Math.min(0, Math.max(1280 - 1280 * s, tx));
    ty = cam.free ? Math.min(0, ty) : Math.min(0, Math.max(Math.min(0, 720 - docH * s), ty));
    b.style.transform = `translate(${tx.toFixed(2)}px,${ty.toFixed(2)}px) scale(${s.toFixed(4)})`;
    const V = (x, y) => [tx + x * s, ty + y * s];

    // a pointer resting over a dot of a chart (page pixels; the crowd unless S.hover.sel names another): the
    // site's own tooltip answers it
    const charts = ['.crowd-svg', 'section:has(#tlH) .tl-stage svg'];
    const over = S.hover ? S.hover.sel || charts[0] : null;
    if (S.hover) {
      const svg = q(over);
      const [hx, hy] = V(S.hover.x, S.hover.y);
      if (svg) svg.dispatchEvent(new PointerEvent('pointermove', { clientX: hx, clientY: hy, bubbles: true, pointerType: 'mouse' }));
    }
    // no pointer over the other charts in this frame: their tooltips and crosshairs go away
    for (const sel of charts) {
      if (sel === over) continue;
      const svg = q(sel), tip = q('#tip');
      if (svg && tip && !tip.hidden) svg.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false, pointerType: 'mouse' }));
    }

    const c = S.cur;
    if (c && c.o > 0) {
      const [x, y] = c.screen ? [c.x, c.y] : V(c.x ?? 0, c.y ?? 0);
      O.cur.style.left = `${x}px`; O.cur.style.top = `${y}px`; O.cur.style.opacity = c.o;
      if (c.click != null && c.click < 1) {
        O.rip.style.left = `${x + 1}px`; O.rip.style.top = `${y + 1}px`;
        O.rip.style.opacity = (1 - c.click).toFixed(3);
        O.rip.style.transform = `scale(${(0.35 + 1.1 * c.click).toFixed(3)})`;
      } else O.rip.style.opacity = 0;
    } else { O.cur.style.opacity = 0; O.rip.style.opacity = 0; }

    // the press shade of a button, measured in this frame: a button whose label changes on the click
    // (Replay to Pause, Check on them now to Check again) keeps its shade on its own edges
    const p = S.press, pb = p && p.o > 0 ? R(p.sel ? q(p.sel) : null) : null;
    if (pb) Object.assign(O.press.style, { left: `${pb.x}px`, top: `${pb.y}px`, width: `${pb.w}px`, height: `${pb.h}px`, borderRadius: getComputedStyle(q(p.sel)).borderRadius, opacity: p.o.toFixed(3) });
    else O.press.style.opacity = 0;

    const cv = S.cover;
    if (cv && cv.o > 0) {
      // the colour behind the covered part: the first background up from the given element
      let fill = PAPER;
      for (let e = cv.sel ? q(cv.sel) : null; e; e = e.parentElement) { const c = getComputedStyle(e).backgroundColor; if (c && c !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(c)) { fill = c; break; } }
      const [x, y] = V(cv.x, cv.y), w = cv.w * s, soft = cv.soft ?? 18;
      Object.assign(O.cover.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${cv.h * s}px`, opacity: cv.o.toFixed(3),
        background: soft ? `linear-gradient(to right, ${fill} 0, ${fill} ${Math.max(0, w - soft)}px, transparent ${w}px)` : fill });
    } else O.cover.style.opacity = 0;

    const cap = S.cap;
    if (cap && cap.o > 0) {
      const key = `${cap.lead || ''}|${cap.text}`;
      if (O.capText !== key) {
        O.cap.replaceChildren();
        if (cap.lead) { const l = document.createElement('span'); l.textContent = cap.lead + ' '; l.style.color = SUN; O.cap.append(l); }
        O.cap.append(cap.text);
        O.capText = key;
      }
      O.cap.style.opacity = cap.o;
      O.cap.style.transform = `translateX(-50%) translateY(${((1 - cap.o) * 10).toFixed(2)}px)`;
    } else O.cap.style.opacity = 0;
    O.scrim.style.opacity = S.scrim ?? 1;
    // over an open dialog the band starts under it, so the dialog's foot is not faded
    const dr = dlg ? R(dlg) : null;
    O.scrim.style.top = `${Math.min(dr ? Math.min(720 - 96, Math.max(720 - BAND, dr.y + dr.h + 4)) : bandTop(), Number.isFinite(S.maskBelow) ? ty + S.maskBelow * s : Infinity)}px`;

    const mA = S.maskAbove;
    if (mA && mA.o > 0) { O.head.style.height = `${Math.max(0, ty + mA.y * s)}px`; O.head.style.opacity = mA.o.toFixed(3); }
    else O.head.style.opacity = 0;

    const hl = S.hl;
    if (hl && hl.o > 0) {
      // pad: frame pixels around the box, at any zoom
      const pad = hl.pad ?? 10, k = hl.screen ? 1 : s;
      const [x, y] = hl.screen ? [hl.x, hl.y] : V(hl.x, hl.y);
      const box = { left: `${x - pad}px`, top: `${y - pad}px`, width: `${hl.w * k + 2 * pad}px`, height: `${hl.h * k + 2 * pad}px`, opacity: 1 };
      Object.assign(O.hl.style, box, { border: `3px solid rgba(255,207,63,${hl.o})`, boxShadow: `0 0 26px rgba(255,207,63,${(0.55 * hl.o).toFixed(3)})` });
      Object.assign(O.veil.style, box, { boxShadow: `0 0 0 4000px rgba(29,26,46,${(0.14 * hl.o).toFixed(3)})` });
    } else { O.hl.style.opacity = 0; O.veil.style.opacity = 0; }

    // the rows of wallets that were not followed: hidden while the replay plays (they are not part of it)
    const nfO = S.nf ?? 1;
    if (nfO < 1 || (O.nfO ?? 1) < 1) {
      // every frame while it matters: the site may draw those rows again during the replay
      for (const e of qa('.crowd-svg .d.nf')) e.style.opacity = nfO;
      for (const t of qa('.crowd-svg text')) if (/^Not followed/.test(t.textContent)) t.style.opacity = nfO;
      O.nfO = nfO;
    }

    O.fade.style.opacity = S.fade || 0;
    return true;
  };
})();
