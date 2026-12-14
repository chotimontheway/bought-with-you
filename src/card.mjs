// The share card as SVG (1200 x 630), used as the Blink icon and as a fallback preview. It follows the card the
// page draws on a canvas (public/share.js): the count of wallets, the sellers' numbers, the crowd as four
// sunflower clusters with the "You" marker, "Data from CoinGecko", and the time the numbers are from. An SVG shown
// as an image on another site cannot load the page's web fonts, so the three it uses are embedded as data URLs
// (about 90 KB); text widths are estimated from them, since there is no text measuring on the server.
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from './config.mjs';
import { durWith, fmtMultiple, fmtUtc, twoSellersWords, botWords, plural } from './headline.mjs';

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const C = { paper: '#fff8ec', card: '#fffdf8', ink: '#1d1a2e', ink2: '#5f5a6e', line: '#eadfcb', sun: '#ffcf3f', ahead: '#0f9d76', loss: '#e8553f', holding: '#5b4bdb', neutral: '#8d8678' };
const GA = 137.508 * Math.PI / 180;
const GROUPS = [['ahead', 'Sold, came out ahead'], ['loss', 'Sold at a loss'], ['holding', 'Still holding'], ['neutral', 'Moved or unclear']];
// the crowd clusters on the card: how far below its name each sits, and the most room it may take (see drawCard)
export const CLUSTER_DY = 6, CLUSTER_R = 46;

export function wrap(text, max) {
  const words = String(text).split(/\s+/).filter(Boolean), lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= max) cur += ' ' + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

// group of a followed person for the card: same four groups as the crowd view (public/crowd.js groupOf)
// (a seller whose sales we saw only in part is "moved or unclear": its proceeds are a lower bound)
export function groupOf(w) {
  if (w.fate === 'sold_all' && w.exitSeenPartly) return 'neutral';
  if (w.fate === 'sold_all') { const x = w.result ?? w.exitMultiple; return x != null && x > 1 ? 'ahead' : 'loss'; }
  if (w.fate === 'holding' || w.fate === 'sold_part') return 'holding';
  return 'neutral';
}

// Section: fonts, read once and embedded
let fontCss = null;
function fonts() {
  if (fontCss != null) return fontCss;
  const face = (family, file, weight) => {
    try { return `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:font/woff2;base64,${fs.readFileSync(path.join(ROOT, 'public', 'fonts', file)).toString('base64')}) format('woff2')}`; } catch { return ''; }
  };
  fontCss = [face('BWY Display', 'bricolage-grotesque-latin-wght.woff2', '200 800'), face('BWY Text', 'atkinson-next-700.woff2', 700), face('BWY Text', 'atkinson-next-400.woff2', 400)].join('');
  return fontCss;
}
const D = "'BWY Display', 'Bricolage Grotesque', Verdana, sans-serif", B = "'BWY Text', 'Atkinson Hyperlegible Next', Verdana, sans-serif";
// every text is placed by its middle, as the canvas card does (textBaseline middle)
const text = (x, y, size, weight, fill, family, body, anchor = 'start') => `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" font-family="${family}" dominant-baseline="central"${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''}>${body}</text>`;

// the sunflower logo (as on the canvas card)
function logo(x, y, s) {
  let out = '';
  for (let i = 3; i < 28; i++) { const rr = s * 0.0812 * Math.sqrt(i), th = i * GA; out += `<circle cx="${(x + rr * Math.cos(th)).toFixed(1)}" cy="${(y + rr * Math.sin(th)).toFixed(1)}" r="${(s * (0.05 + i * 0.001)).toFixed(2)}" fill="${C.sun}"/>`; }
  return out + `<circle cx="${x}" cy="${y}" r="${(s * 0.098).toFixed(2)}" fill="${C.ink}"/>`;
}
function header(sym) {
  return `<rect width="1200" height="630" fill="${C.paper}"/><rect width="14" height="630" fill="${C.sun}"/>
${logo(84, 74, 44)}
${text(116, 76, 30, 800, C.ink, D, 'Bought With You')}
${sym != null ? `<circle cx="96" cy="170" r="32" fill="${C.sun}"/>${text(96, 172, 30, 800, C.ink, D, esc(String(sym).slice(0, 1).toUpperCase()), 'middle')}${text(144, 172, 44, 800, C.ink, D, esc(sym))}` : ''}`;
}
function footer(asOf) {
  const host = esc(config.publicOrigin.replace(/^https?:\/\//, '').split('/')[0]);
  return `${asOf ? text(64, 552, 16, 400, C.ink2, B, `Numbers as of ${esc(fmtUtc(asOf))}`) : ''}
${text(64, 592, 18, 700, C.ink, B, 'Data from CoinGecko')}
${text(1144, 592, 18, 700, C.ink2, B, host, 'end')}`;
}

// The sellers' numbers as whole sentences, as the canvas card says them (public/share.js medianWords): the median
// time and the median result are two facts, never one seller.
export function medianWords(c) {
  if (c.medianMinutesToExit == null || !c.soldAll) return [];
  const n = c.medianSellers ?? c.soldAll;
  const when = durWith(c.medianMinutesToExit, 'within');
  const got = c.medianExitMultiple != null ? [`The median seller got back ${fmtMultiple(c.medianExitMultiple)}.`] : [];
  const two = n === 2 ? twoSellersWords(c.sellerResults) : '';
  if (two) return [n < c.soldAll ? `Of the 2 sellers whose whole exit we saw, ${two}.` : `Of the 2 sellers, ${two}.`];
  if (n < c.soldAll) return n === 1 ? [`The one seller whose whole exit we saw was out ${when} and got back ${fmtMultiple(c.medianExitMultiple)}.`] : [`Of the ${n.toLocaleString('en-US')} sellers whose whole exit we saw, half were out ${when}.`, ...got];
  return [`Half were out ${when}.`, ...got];
}

// result -> the svg, kept per result and time (the card route is asked often, the result never changes)
const made = new Map();
export function cardSvg(r) {
  const key = `${r.id}:${r.asOf}`;
  if (made.has(key)) return made.get(key);
  const svg = drawCard(r);
  made.set(key, svg);
  if (made.size > 200) made.delete(made.keys().next().value);
  return svg;
}

function drawCard(r) {
  const c = r.crowd || {};
  const sym = r.token?.symbol || 'this token';
  const people = (c.wallets || []).filter(w => !w.botLike);
  const groups = Object.fromEntries(GROUPS.map(([k]) => [k, 0]));
  for (const w of people) groups[groupOf(w)]++;
  const youG = r.you ? groupOf(r.you) : null;

  // left: the count of wallets in the window, then the sellers' sentences, as large as fits
  const size0 = c.size || 0;
  const win = r.window?.seconds === 60 ? 'in the same minute' : `in the same ${(r.window?.seconds || 60) / 60} minutes`;
  const lead = `${c.capped ? 'At least ' : ''}${size0.toLocaleString('en-US')} ${r.wallet ? (size0 === 1 ? 'other wallet' : 'other wallets') : (size0 === 1 ? 'wallet' : 'wallets')} bought ${sym} ${win}.`;
  let size = 50, lines = wrap(lead, 21);
  if (lines.length > 3) { size = 42; lines = wrap(lead, 25); }
  let y = 262, body = '';
  for (const ln of lines.slice(0, 3)) { body += text(64, y, size, 800, C.ink, D, esc(ln)); y += size + 6; }
  y += 10;
  const stats = [];
  if (c.people) stats.push(`${c.soldAll} of the ${plural(c.people, 'person', 'people')} we followed sold everything.`);
  stats.push(...medianWords(c));
  if (c.bots) { const bw = botWords(c, sym); stats.push(`${bw[0].toUpperCase() + bw.slice(1)} counted apart.`); }
  // the largest size (24, 21 or 19 px) at which every sentence fits above y 500; at 19 px a sentence that does
  // not fit whole is left out, never cut
  let fit = null;
  for (const [sz, chars] of [[24, 43], [21, 49], [19, 54]]) {
    const lh = Math.round(sz * 1.33), out = [];
    let yy = y, all = true;
    for (const st of stats) { const ls = wrap(st, chars); if (yy + (ls.length - 1) * lh > 500) { all = false; continue; } out.push(...ls); yy += ls.length * lh; }
    fit = { sz, lh, out };
    if (all) break;
  }
  for (const ln of fit.out) { body += text(64, y, fit.sz, 700, C.ink, B, esc(ln)); y += fit.lh; }

  // right: four spirals in a 2 x 2 grid, the count above each name, You in the middle of its own group
  const px = 690, py = 110, pw = 460, ph = 420;
  let crowd = `<rect x="${px}" y="${py}" width="${pw}" height="${ph}" rx="28" fill="${C.card}" stroke="${C.line}" stroke-width="2"/>`;
  // each cluster sits CLUSTER_DY below its slot and keeps within CLUSTER_R of its centre, so its top dot stays at
  // least 8 px under the group name (whose text ends about 54 px above the slot centre)
  const maxN = Math.max(4, ...GROUPS.map(([k]) => groups[k] + (k === youG ? 8 : 0)));
  const skipOf = (k, d) => (k === youG ? Math.ceil(Math.pow((18 + d / 2) / (0.62 * d), 2)) : 0);
  const reach = d => Math.max(0, ...GROUPS.map(([k]) => (groups[k] ? 0.62 * d * Math.sqrt(groups[k] - 1 + skipOf(k, d) + 0.5) + d / 2 + (k === 'neutral' ? 1.25 : 1) : 0)));
  let d = Math.max(6, Math.min(18, 60 / (0.62 * Math.sqrt(maxN) + 0.5)));
  while (d > 6 && reach(d) > CLUSTER_R) d = Math.max(6, d - 0.25);
  const cc = 0.62 * d;
  GROUPS.forEach(([k, name], i) => {
    const cx = px + pw / 4 + (i % 2) * pw / 2, slotY = py + 128 + Math.floor(i / 2) * 200, cy = slotY + CLUSTER_DY;
    const skip = skipOf(k, d);
    for (let j = 0; j < groups[k]; j++) {
      const n = j + skip, rr = cc * Math.sqrt(n + 0.5), th = n * GA;
      const x = (cx + rr * Math.cos(th)).toFixed(1), yy = (cy + rr * Math.sin(th)).toFixed(1);
      crowd += k === 'neutral'
        ? `<circle cx="${x}" cy="${yy}" r="${(d / 2).toFixed(2)}" fill="${C.card}" stroke="${C.neutral}" stroke-width="2.5"/>`
        : `<circle cx="${x}" cy="${yy}" r="${(d / 2).toFixed(2)}" fill="${C[k]}" stroke="${C.card}" stroke-width="2"/>`;
    }
    if (k === youG) crowd += `<circle cx="${cx}" cy="${cy}" r="15" fill="${C.sun}"/><circle cx="${cx}" cy="${cy}" r="9" fill="${C.ink}"/>${text(cx, cy + 30, 14, 700, C.ink, B, 'You', 'middle')}`;
    crowd += text(cx, slotY - 88, 32, 800, C.ink, D, String(groups[k]), 'middle') + text(cx, slotY - 62, 16, 700, C.ink2, B, esc(name), 'middle');
  });

  const label = [lead, ...stats].join(' ') + (r.asOf ? ` Numbers as of ${fmtUtc(r.asOf)}.` : '');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${esc(label)}">
<style>${fonts()}</style>
${header(sym)}
${body}
${crowd}
${footer(r.asOf)}
</svg>`;
}

// a plain card for a token or page we have no result for
export function defaultCardSvg() {
  let dots = '';
  for (let i = 0; i < 34; i++) { const rr = 16 * 0.992 * Math.sqrt(i + 0.5), th = i * GA; dots += `<circle cx="${(920 + rr * Math.cos(th)).toFixed(1)}" cy="${(320 + rr * Math.sin(th)).toFixed(1)}" r="8" fill="${C.ahead}" stroke="${C.card}" stroke-width="2" opacity="0.9"/>`; }
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="Bought With You: see who bought in the same minute as you, and what they did next.">
<style>${fonts()}</style>
${header(null)}
${text(64, 230, 44, 800, C.ink, D, 'See who bought in the')}
${text(64, 286, 44, 800, C.ink, D, 'same minute as you,')}
${text(64, 342, 44, 800, C.ink, D, 'and what they did next.')}
${dots}
${footer(null)}
</svg>`;
}
