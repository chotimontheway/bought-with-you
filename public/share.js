// Share card: a 1200 x 630 PNG drawn on a canvas in the browser (crowd dots, the main numbers, "Data from
// CoinGecko", the link). The token image comes through our own image proxy so the canvas stays exportable.
import { h, icon, durWith, fmtMultiple, fmtUsd, plural, copyText, announce } from './ui.js';
import { groupOf, GROUPS, botWords } from './crowd.js';

const C = { paper: '#fff8ec', card: '#fffdf8', ink: '#1d1a2e', ink2: '#5f5a6e', line: '#eadfcb', base: '#cfc3ad', sun: '#ffcf3f', ahead: '#0f9d76', loss: '#e8553f', holding: '#5b4bdb', neutral: '#8d8678' };
const GA = 137.508 * Math.PI / 180;

// "one sold after 20 minutes at 1.16x, the other after 6 hours at 0.0031x" (soonest first)
export function twoSellersWords(list) {
  if (!list || list.length !== 2) return '';
  const one = x => `${x.minutes != null ? durWith(x.minutes, 'after') : 'at a time we could not see'} at ${fmtMultiple(x.multiple)}`;
  return `one sold ${one(list[0])}, the other ${one(list[1])}`;
}
// The median covers only the sellers whose whole exit we saw; when that is fewer than all sellers, say so.
export function medianWords(c) {
  if (c.medianMinutesToExit == null || !c.soldAll) return '';
  const n = c.medianSellers ?? c.soldAll;
  const when = durWith(c.medianMinutesToExit, 'within');
  // the median time and the median result come from two different orderings of the sellers: two facts
  const got = c.medianExitMultiple != null ? ` The median seller got back ${fmtMultiple(c.medianExitMultiple)}.` : '';
  // two sellers: their own results, not a median that describes neither
  const two = n === 2 ? twoSellersWords(c.sellerResults) : '';
  if (two) return n < c.soldAll ? `Of the 2 sellers whose whole exit we saw, ${two}.` : `Of the 2 sellers, ${two}.`;
  if (n < c.soldAll) return n === 1 ? `The one seller whose whole exit we saw was out ${when} and got back ${fmtMultiple(c.medianExitMultiple)}.` : `Of the ${n.toLocaleString('en-US')} sellers whose whole exit we saw, half were out ${when}.${got}`;
  return `Half were out ${when}.${got}`;
}

export function shareText(r, url) {
  const c = r.crowd, sym = r.token.symbol || 'this token';
  const win = r.window.seconds === 60 ? 'the same minute' : `the same ${r.window.seconds / 60} minutes`;
  // a capped window read only the latest trades: the count is a lower bound
  const least = c.capped ? 'at least ' : '';
  let t = r.wallet ? `I bought ${sym} in ${win} as ${least}${plural(c.size, 'other wallet', 'other wallets')}.` : `${c.capped ? 'At least ' : ''}${plural(c.size, 'wallet', 'wallets')} bought ${sym} in ${win}.`;
  if (c.people) t += ` ${c.soldAll} of the ${plural(c.people, 'person', 'people')} we followed ${c.soldAll === 1 ? 'has' : 'have'} sold everything.${medianWords(c) ? ' ' + medianWords(c) : ''}`;
  return `${t} See the crowd: ${url} (Data from CoinGecko)`;
}

// "Half were out within 11 minutes. The median seller got back 0.77x." as its two sentences
export const sentencesOf = text => text.split(/(?<=\.)\s+(?=[A-Z])/).filter(Boolean);
// The stats lines for the card, whole sentences only: the largest font (24, 21 or 19 px) at which every sentence
// fits with its last line at or above maxY; at the smallest size a sentence that does not fit whole is left out,
// never cut in the middle.
export function fitStats(stats, y0, maxY, setFont, wrap) {
  let best = null;
  for (const size of [24, 21, 19]) {
    setFont(size);
    const lh = Math.round(size * 1.33);
    const lines = [];
    let y = y0, all = true;
    for (const st of stats) {
      const ls = wrap(st);
      if (y + (ls.length - 1) * lh > maxY) { all = false; continue; }
      lines.push(...ls); y += ls.length * lh;
    }
    best = { size, lh, lines, all };
    if (all) break;
  }
  return best;
}
function wrapText(ctx, text, maxW) {
  const words = text.split(/\s+/), lines = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? cur + ' ' + w : w;
    if (ctx.measureText(test).width > maxW && cur) { lines.push(cur); cur = w; } else cur = test;
  }
  if (cur) lines.push(cur);
  return lines;
}
function loadImg(src) {
  return new Promise(res => {
    if (!src) return res(null);
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = '/api/img?url=' + encodeURIComponent(src);
    setTimeout(() => res(null), 5000);
  });
}

export async function drawCard(canvas, r, { hideAddress = false, url = '' } = {}) {
  const W = 1200, H = 630;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  try { await Promise.all(['800 56px "Bricolage Grotesque"', '700 28px "Atkinson Hyperlegible Next"', '400 20px "Atkinson Hyperlegible Next"', '400 16px "JetBrains Mono"'].map(f => document.fonts.load(f))); } catch { /* fallback fonts */ }
  const D = '"Bricolage Grotesque", system-ui, sans-serif', B = '"Atkinson Hyperlegible Next", system-ui, sans-serif', M = '"JetBrains Mono", monospace';
  const sym = r.token.symbol || 'this token';
  const c = r.crowd;
  ctx.fillStyle = C.paper; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = C.sun; ctx.fillRect(0, 0, 14, H);

  // logo + wordmark
  const logo = (x, y, s) => {
    for (let i = 3; i < 28; i++) { const rr = s * 0.0812 * Math.sqrt(i), th = i * GA; ctx.beginPath(); ctx.arc(x + rr * Math.cos(th), y + rr * Math.sin(th), s * (0.05 + i * 0.001), 0, 7); ctx.fillStyle = C.sun; ctx.fill(); }
    ctx.beginPath(); ctx.arc(x, y, s * 0.098, 0, 7); ctx.fillStyle = C.ink; ctx.fill();
  };
  logo(84, 74, 44);
  ctx.fillStyle = C.ink; ctx.font = `800 30px ${D}`; ctx.textBaseline = 'middle';
  ctx.fillText('Bought With You', 116, 76);

  // token
  const img = await loadImg(r.token.image);
  const tx = 64, ty = 138;
  ctx.save(); ctx.beginPath(); ctx.arc(tx + 32, ty + 32, 32, 0, 7); ctx.closePath();
  if (img) { ctx.clip(); ctx.drawImage(img, tx, ty, 64, 64); }
  else { ctx.fillStyle = C.sun; ctx.fill(); ctx.fillStyle = C.ink; ctx.font = `800 30px ${D}`; ctx.textAlign = 'center'; ctx.fillText(sym.slice(0, 1).toUpperCase(), tx + 32, ty + 34); ctx.textAlign = 'left'; }
  ctx.restore();
  ctx.fillStyle = C.ink; ctx.font = `800 44px ${D}`; ctx.fillText(sym, tx + 80, ty + 34);

  // headline
  const win = r.window.seconds === 60 ? 'in the same minute' : `in the same ${r.window.seconds / 60} minutes`;
  const lead = `${c.capped ? 'At least ' : ''}${c.size.toLocaleString('en-US')} ${r.wallet ? (c.size === 1 ? 'other wallet' : 'other wallets') : (c.size === 1 ? 'wallet' : 'wallets')} bought ${sym} ${win}.`;
  let size = 50;
  ctx.font = `800 ${size}px ${D}`;
  let lines = wrapText(ctx, lead, 580);
  if (lines.length > 3) { size = 42; ctx.font = `800 ${size}px ${D}`; lines = wrapText(ctx, lead, 580); }
  let y = 262;
  for (const ln of lines.slice(0, 3)) { ctx.fillText(ln, 64, y); y += size + 6; }
  ctx.fillStyle = C.ink;
  y += 10;
  const stats = [];
  if (c.people) stats.push(`${c.soldAll} of the ${plural(c.people, 'person', 'people')} we followed sold everything.`);
  if (medianWords(c)) stats.push(...sentencesOf(medianWords(c)));
  if (c.bots) { const bw = botWords(c, sym); stats.push(`${bw[0].toUpperCase() + bw.slice(1)} counted apart.`); }
  const fit = fitStats(stats, y, 500, sz => { ctx.font = `700 ${sz}px ${B}`; }, t => wrapText(ctx, t, 580));
  ctx.font = `700 ${fit.size}px ${B}`;
  for (const ln of fit.lines) { ctx.fillText(ln, 64, y); y += fit.lh; }

  // wallet (full address or nothing at all) and footer
  ctx.font = `400 15px ${M}`; ctx.fillStyle = C.ink2;
  ctx.fillText(r.wallet ? (hideAddress ? 'Wallet: a wallet' : `Wallet: ${r.wallet}`) : 'Token view: everyone who bought in that minute', 64, 552);
  ctx.font = `700 18px ${B}`; ctx.fillStyle = C.ink;
  ctx.fillText('Data from CoinGecko', 64, 592);
  ctx.font = `700 18px ${B}`; ctx.fillStyle = C.ink2;
  ctx.textAlign = 'right'; ctx.fillText(url.replace(/^https?:\/\//, '').split('/')[0], W - 56, 592); ctx.textAlign = 'left';

  // crowd: four spirals in a 2 x 2 grid on the right
  ctx.fillStyle = C.card; ctx.strokeStyle = C.line; ctx.lineWidth = 2;
  const px = 690, py = 110, pw = 460, ph = 420;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(px, py, pw, ph, 28) : ctx.rect(px, py, pw, ph); ctx.fill(); ctx.stroke();
  const people = c.wallets.filter(w => !w.botLike);
  const groups = Object.fromEntries(GROUPS.map(g => [g.key, people.filter(w => groupOf(w) === g.key)]));
  const youG = r.you ? groupOf(r.you) : null;
  const maxN = Math.max(4, ...GROUPS.map(g => groups[g.key].length + (g.key === youG ? 8 : 0)));
  const d = Math.max(6, Math.min(18, (120 / 2) / (0.62 * Math.sqrt(maxN) + 0.5)));
  const cc = 0.62 * d;
  GROUPS.forEach((g, i) => {
    const cx = px + pw / 4 + (i % 2) * pw / 2, cy = py + 128 + Math.floor(i / 2) * 200;
    const list = groups[g.key];
    const skip = g.key === youG ? Math.ceil(Math.pow((18 + d / 2) / cc, 2)) : 0;
    list.forEach((w, j) => {
      const k = j + skip, rr = cc * Math.sqrt(k + 0.5), th = k * GA;
      const x = cx + rr * Math.cos(th), yy = cy + rr * Math.sin(th);
      ctx.beginPath(); ctx.arc(x, yy, d / 2, 0, 7);
      if (g.key === 'neutral') { ctx.fillStyle = C.card; ctx.fill(); ctx.strokeStyle = C.neutral; ctx.lineWidth = 2.5; ctx.stroke(); }
      else { ctx.fillStyle = C[g.key]; ctx.fill(); ctx.strokeStyle = C.card; ctx.lineWidth = 2; ctx.stroke(); }
    });
    if (g.key === youG) { ctx.beginPath(); ctx.arc(cx, cy, 15, 0, 7); ctx.fillStyle = C.sun; ctx.fill(); ctx.beginPath(); ctx.arc(cx, cy, 9, 0, 7); ctx.fillStyle = C.ink; ctx.fill(); }
    ctx.textAlign = 'center';
    ctx.fillStyle = C.ink; ctx.font = `800 32px ${D}`; ctx.fillText(String(list.length), cx, cy - 88);
    ctx.fillStyle = C.ink2; ctx.font = `700 16px ${B}`; ctx.fillText(g.name, cx, cy - 62);
    ctx.textAlign = 'left';
  });
}

export function openShare(dlg, r, { url }) {
  const blink = `https://dial.to/?action=solana-action:${encodeURIComponent(location.origin + '/api/actions/crowd?id=' + r.id)}`;
  const local = !/^https:/.test(location.origin);
  const canvas = h('canvas', { class: 'share-canvas', width: 1200, height: 630, role: 'img', 'aria-label': 'Preview of the share card' });
  const hide = h('input', { type: 'checkbox' });
  const status = h('p', { class: 'small muted', 'aria-live': 'polite' });
  // a Blink only unfolds from a public HTTPS site: on a local run the button is shown but off, with the reason
  const blinkNote = h('p', { class: 'small muted', id: 'blinkNote' }, local ? 'Copy Blink link works once the site runs on a public HTTPS address: X and Solana apps can unfold a Blink only from there.' : 'A Blink is a link that X and Solana apps can show as a card with buttons. Ours only opens pages here; it never asks to sign anything.');
  const blinkBtn = h('button', { type: 'button', class: 'btn btn-line', disabled: local, 'aria-describedby': 'blinkNote' }, 'Copy Blink link');
  const siteUrl = () => (hide.checked ? location.origin + '/' : url);
  const redraw = () => drawCard(canvas, r, { hideAddress: hide.checked, url: siteUrl() });
  hide.addEventListener('change', () => {
    redraw();
    blinkBtn.disabled = local || hide.checked;
    status.textContent = hide.checked ? 'The card and the copied text now leave out your address and the link to this result (the link contains the address).' : '';
  });
  const dl = h('button', { type: 'button', class: 'btn btn-sun' }, icon('download'), 'Download PNG');
  dl.addEventListener('click', () => {
    canvas.toBlob(b => {
      if (!b) { status.textContent = 'The image could not be made in this browser.'; return; }
      const a = h('a', { href: URL.createObjectURL(b), download: `bought-with-you-${(r.token.symbol || 'crowd').replace(/[^\w]+/g, '')}.png` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, 'image/png');
  });
  const cp = h('button', { type: 'button', class: 'btn btn-line' }, 'Copy text');
  cp.addEventListener('click', async () => { const ok = await copyText(shareText(r, siteUrl())); status.textContent = ok ? 'Text copied.' : 'Could not copy.'; announce(status.textContent); });
  blinkBtn.addEventListener('click', async () => { const ok = await copyText(blink); status.textContent = ok ? 'Blink link copied.' : 'Could not copy.'; announce(status.textContent); });
  const close = h('button', { type: 'button', class: 'icon-btn x', 'aria-label': 'Close' }, icon('close'));
  close.addEventListener('click', () => dlg.close());
  dlg.replaceChildren(h('div', { class: 'dlg-in' },
    h('div', { class: 'dlg-h' }, h('div', {}, h('h2', { id: 'shareTitle' }, 'Share this crowd'), h('p', { class: 'muted small' }, 'A picture of the crowd with the main numbers. Nothing is posted for you.')), close),
    h('div', { class: 'share-grid' },
      canvas,
      h('div', { class: 'share-actions' },
        r.wallet ? h('label', { class: 'switch' }, hide, h('span', { class: 'tr' }), 'Hide my address') : null,
        dl, cp, blinkBtn, blinkNote,
        status))));
  dlg.showModal();
  redraw();
}
