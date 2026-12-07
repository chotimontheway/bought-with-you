// The share card as SVG (1200 x 630), used as the Blink icon and as a fallback preview. Pure data drawing:
// the crowd as sunflower spiral clusters by fate, the headline, and the CoinGecko attribution.
import { config } from './config.mjs';
import { headline } from './headline.mjs';

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const C = { paper: '#fff8ec', card: '#fffdf8', ink: '#1d1a2e', ink2: '#5f5a6e', line: '#eadfcb', sun: '#ffcf3f', ahead: '#0f9d76', loss: '#e8553f', holding: '#5b4bdb', neutral: '#8d8678' };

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

// group of a followed person for the card: same four groups as the crowd view
// (a seller whose sales we saw only in part is "moved or unclear": its proceeds are a lower bound)
export function groupOf(w) {
  if (w.fate === 'sold_all' && w.exitSeenPartly) return 'neutral';
  if (w.fate === 'sold_all') return w.result != null && w.result > 1 ? 'ahead' : 'loss';
  if (w.fate === 'holding' || w.fate === 'sold_part') return 'holding';
  return 'neutral';
}

function cluster(cx, cy, n, color, hollow, dot) {
  const c = dot * 0.992;
  let s = '';
  for (let i = 0; i < n; i++) {
    const r = c * Math.sqrt(i + 0.5), th = i * 137.508 * Math.PI / 180;
    const x = (cx + r * Math.cos(th)).toFixed(1), y = (cy + r * Math.sin(th)).toFixed(1);
    s += hollow ? `<circle cx="${x}" cy="${y}" r="${(dot / 2 - 1.5).toFixed(1)}" fill="none" stroke="${color}" stroke-width="2.5"/>` : `<circle cx="${x}" cy="${y}" r="${(dot / 2).toFixed(1)}" fill="${color}" stroke="${C.card}" stroke-width="2"/>`;
  }
  return s;
}

export function cardSvg(r) {
  const people = (r.crowd?.wallets || []).filter(w => !w.botLike);
  const groups = { ahead: 0, loss: 0, holding: 0, neutral: 0 };
  for (const w of people) groups[groupOf(w)]++;
  const total = people.length;
  // dots shrink so the largest cluster stays inside a 70 px radius
  const maxN = Math.max(1, ...Object.values(groups));
  const dot = Math.min(16, 70 / Math.sqrt(maxN + 0.5) / 0.992);
  const defs = [
    ['ahead', 'Sold, came out ahead', C.ahead, false],
    ['loss', 'Sold at a loss', C.loss, false],
    ['holding', 'Still holding', C.holding, false],
    ['neutral', 'Moved or unclear', C.neutral, true],
  ];
  let dots = '';
  defs.forEach(([k, label, color, hollow], i) => {
    const cx = 690 + (i % 2) * 250, cy = 215 + Math.floor(i / 2) * 215;
    dots += cluster(cx, cy, groups[k], color, hollow, dot);
    dots += `<text x="${cx}" y="${cy + 92}" text-anchor="middle" font-size="20" fill="${C.ink2}" font-family="Atkinson Hyperlegible Next, Atkinson Hyperlegible, Verdana, sans-serif">${esc(label)}: ${groups[k]}</text>`;
  });
  const sym = r.token?.symbol || 'token';
  // whole sentences only: a part is added while all of it still fits in the 7 lines, never cut mid-sentence
  const kept = [];
  for (const p of headline(r).parts.slice(0, 3)) { if (wrap([...kept, p].join(' '), 34).length > 7) break; kept.push(p); }
  const h = kept.join(' ');
  const lines = wrap(h, 34);
  const text = lines.map((l, i) => `<tspan x="64" dy="${i ? 40 : 0}">${esc(l)}</tspan>`).join('');
  const host = esc(config.publicOrigin.replace(/^https?:\/\//, ''));
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${esc(h)}">
<rect width="1200" height="630" fill="${C.paper}"/>
<rect x="24" y="24" width="1152" height="582" rx="20" fill="${C.card}" stroke="${C.line}" stroke-width="2"/>
<circle cx="80" cy="84" r="18" fill="${C.sun}"/><circle cx="80" cy="84" r="6" fill="${C.ink}"/>
<text x="110" y="93" font-size="28" font-weight="800" fill="${C.ink}" font-family="Bricolage Grotesque, Verdana, sans-serif">Bought With You</text>
<text x="64" y="160" font-size="44" font-weight="800" fill="${C.ink}" font-family="Bricolage Grotesque, Verdana, sans-serif">${esc(sym)}</text>
<text x="64" y="220" font-size="28" fill="${C.ink}" font-family="Atkinson Hyperlegible Next, Atkinson Hyperlegible, Verdana, sans-serif">${text}</text>
${dots}
<text x="64" y="566" font-size="20" fill="${C.ink2}" font-family="Atkinson Hyperlegible Next, Atkinson Hyperlegible, Verdana, sans-serif">Data from CoinGecko</text>
<text x="1136" y="566" text-anchor="end" font-size="20" fill="${C.ink2}" font-family="JetBrains Mono, Consolas, monospace">${host}</text>
</svg>`;
}

// a plain card for a token or page we have no result for
export function defaultCardSvg() {
  const host = esc(config.publicOrigin.replace(/^https?:\/\//, ''));
  let dots = '';
  dots += cluster(760, 315, 34, C.ahead, false, 16).replace(/<circle/g, '<circle opacity="0.9"');
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="Bought With You">
<rect width="1200" height="630" fill="${C.paper}"/>
<rect x="24" y="24" width="1152" height="582" rx="20" fill="${C.card}" stroke="${C.line}" stroke-width="2"/>
<circle cx="80" cy="84" r="18" fill="${C.sun}"/><circle cx="80" cy="84" r="6" fill="${C.ink}"/>
<text x="110" y="93" font-size="28" font-weight="800" fill="${C.ink}" font-family="Bricolage Grotesque, Verdana, sans-serif">Bought With You</text>
<text x="64" y="220" font-size="40" font-weight="800" fill="${C.ink}" font-family="Bricolage Grotesque, Verdana, sans-serif"><tspan x="64" dy="0">See who bought in the</tspan><tspan x="64" dy="50">same minute as you,</tspan><tspan x="64" dy="50">and what they did next.</tspan></text>
${dots}
<text x="64" y="566" font-size="20" fill="${C.ink2}" font-family="Atkinson Hyperlegible Next, Atkinson Hyperlegible, Verdana, sans-serif">Data from CoinGecko</text>
<text x="1136" y="566" text-anchor="end" font-size="20" fill="${C.ink2}" font-family="JetBrains Mono, Consolas, monospace">${host}</text>
</svg>`;
}
