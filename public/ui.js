// Small shared helpers: DOM building (text always through text nodes), number and time formats that match
// the server copy rules, the address component, the glossary tooltips and the API wrapper.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const SVGNS = 'http://www.w3.org/2000/svg';

function add(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
// h('div', { class: 'x', onclick: fn, 'aria-label': '...' }, children...)
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'style') for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k in el && typeof v !== 'string' && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
export function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  add(el, kids);
  return el;
}

const ICONS = {
  copy: 'M9 9h10v10H9zM5 15V5h10',
  ext: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  alert: 'M12 8v5M12 16.5v.5M10.3 3.9 2.6 17.5A2 2 0 0 0 4.3 20.5h15.4a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  back: 'M19 12H5M11 6l-6 6 6 6',
  share: 'M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6',
  close: 'M6 6l12 12M18 6 6 18',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4',
  wallet: 'M3 7a2 2 0 0 1 2-2h13v4M3 7v10a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2ZM16 14h.5',
  coin: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9 9.5h4.5a2 2 0 0 1 0 4H9V8M9 13.5h5a2 2 0 0 1 0 4H9',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2',
  swipe: 'M5 12h14M15 8l4 4-4 4',
  down: 'M6 9l6 6 6-6',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  // two opposite arrows: a swap of the token for SOL (an arrow into a tray read as a download)
  sell: 'M4 8h14l-4-4M20 16H6l4 4',
  play: 'M8 5.5v13l10.5-6.5Z',
  pause: 'M8 5v14M16 5v14',
  replay: 'M4 12a8 8 0 1 0 2.3-5.7M4 4v5h5',
  pulse: 'M3 12h4l2.5-6 5 12 2.5-6H21',
  pin: 'M7 3h10v17l-5-3.5L7 20Z',
};
export const icon = (name, cls = '') => s('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false', class: cls }, s('path', { d: ICONS[name] }));

// Formats (same rules as the server: USD 2 decimals under 1,000, SOL 4 decimals under 1)
const isNum = x => typeof x === 'number' && isFinite(x);
export function fmtUsd(x, { bare = false } = {}) {
  if (!isNum(x)) return 'unknown';
  const a = Math.abs(x);
  const v = a >= 1000 ? Math.round(a).toLocaleString('en-US') : a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (x < 0 ? '-' : '') + v + (bare ? '' : ' USD');
}
export function fmtSol(x, { bare = false } = {}) {
  if (!isNum(x)) return 'unknown';
  const a = Math.abs(x);
  const v = a < 1 ? a.toFixed(4) : a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return v + (bare ? '' : ' SOL');
}
export const fmtMultiple = x => (!isNum(x) ? 'unknown' : x > 0 && x < 0.0001 ? 'under 0.0001x' : (x >= 10 ? x.toFixed(1) : x >= 0.01 || x <= 0 ? x.toFixed(2) : x.toFixed(4)) + 'x');
export function fmtTokens(x) {
  if (!isNum(x)) return 'unknown';
  if (Math.abs(x) >= 1) return x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return x.toLocaleString('en-US', { maximumSignificantDigits: 4 });
}
export function fmtPrice(x) {
  if (!isNum(x)) return 'unknown';
  if (x >= 1) return x.toLocaleString('en-US', { maximumFractionDigits: 4 }) + ' USD';
  return x.toLocaleString('en-US', { maximumSignificantDigits: 4 }) + ' USD';
}
export const fmtInt = n => (isNum(n) ? Math.round(n).toLocaleString('en-US') : 'unknown');
export const plural = (n, one, many) => `${fmtInt(n)} ${n === 1 ? one : many}`;
export function fmtDuration(minutes) {
  if (!isNum(minutes)) return 'unknown';
  if (minutes < 1) return 'under a minute';
  if (minutes < 120) return plural(Math.round(minutes), 'minute', 'minutes');
  const hrs = minutes / 60;
  if (hrs < 48) return plural(Math.round(hrs), 'hour', 'hours');
  return plural(Math.round(hrs / 24), 'day', 'days');
}
// 'after 5 minutes', 'by 2 hours', but 'within a minute' when it was quicker than that
export const durWith = (minutes, prep) => (isNum(minutes) && minutes < 1 ? 'within a minute' : `${prep} ${fmtDuration(minutes)}`);
// short durations for tight spots (crowd labels, table): "42 sec", "13 min", "25 hr", "13 days"
export function fmtShortDur(sec) {
  const m = sec / 60;
  if (m < 1) return `${Math.max(0, Math.round(sec))} sec`;
  if (m < 60) return `${Math.round(m)} min`;
  if (m < 48 * 60) return `${Math.round(m / 60)} hr`;
  const d = Math.round(m / 1440);
  return `${d} ${d === 1 ? 'day' : 'days'}`;
}
// time axis ticks, one wording for every chart on the page (seconds after the buy, label)
export const TIME_TICKS = [[60, '1 min'], [300, '5 min'], [900, '15 min'], [3600, '1 hour'], [21600, '6 hours'], [86400, '1 day'], [604800, '7 days'], [2592000, '30 days'], [7776000, '90 days']];
export function fmtPct(x, { sign = true } = {}) {
  if (!isNum(x)) return 'unknown';
  const a = Math.abs(x);
  // just under 100 keeps a decimal and never rounds up to 100: a bag that still sells for something is not
  // "down 100%" (99.7%, 99.97%)
  let v = a >= 100 ? Math.round(a).toLocaleString('en-US') : a >= 99 ? a.toFixed(1) : a >= 10 ? a.toFixed(0) : a >= 1 ? a.toFixed(1) : a.toFixed(2);
  if (a < 100 && Number(v.replace(/,/g, '')) >= 100) v = a.toFixed(2) === '100.00' ? '99.99' : a.toFixed(2);
  return (x < 0 ? '-' : sign ? '+' : '') + v + '%';
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = n => String(n).padStart(2, '0');
export function fmtUtc(t, { seconds = false } = {}) {
  const d = new Date(t * 1000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${seconds ? ':' + pad(d.getUTCSeconds()) : ''} UTC`;
}
// Words for the values that change over time (sell quotes, balances, the price). A fresh result says "now"; an
// example, or a result finished more than 10 minutes ago, says when it was saved, since its numbers are from then.
export function timeWords(r, example = false) {
  const saved = !!example || Date.now() / 1000 - ((r && r.asOf) || 0) > 600;
  const date = r && r.asOf ? fmtUtc(r.asOf).replace(/, \d{4},/, ',') : '';
  if (!saved) return { saved: false, date, at: 'now', when: 'just now', price: "today's price", Now: 'Now' };
  return { saved: true, date, at: 'at the save', when: `${example ? 'when this example was saved' : 'when this was saved'}${date ? ` (${date})` : ''}`, price: 'the price at the save', Now: 'At the save' };
}
export function fmtLocal(t, { seconds = false, year = false } = {}) {
  const d = new Date(t * 1000);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${year ? ', ' + d.getFullYear() : ''}, ${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? ':' + pad(d.getSeconds()) : ''}`;
}
export const fmtClock = t => { const d = new Date(t * 1000); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
// the short name of the visitor's time zone at that moment (for example GMT+7 or CET)
export function zoneName(t) {
  try { return new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(new Date(t * 1000)).find(p => p.type === 'timeZoneName')?.value || ''; } catch { return ''; }
}
// local time on screen with its zone, UTC in the tooltip (and in the datetime attribute)
export const timeEl = (t, opts = {}) => { const z = zoneName(t); return h('time', { datetime: new Date(t * 1000).toISOString(), title: fmtUtc(t, opts) }, fmtLocal(t, opts) + (z ? ' ' + z : '')); };
// DEX ids from CoinGecko as people write them
const DEX_NAMES = { pumpswap: 'PumpSwap', 'pump-fun': 'Pump.fun', pumpfun: 'Pump.fun', raydium: 'Raydium', 'raydium-clmm': 'Raydium CLMM', 'raydium-cp': 'Raydium CPMM', 'raydium-launchlab': 'Raydium LaunchLab', meteora: 'Meteora', 'meteora-dlmm': 'Meteora DLMM', 'meteora-damm-v2': 'Meteora DAMM v2', orca: 'Orca', 'orca-whirlpool': 'Orca', 'boop-fun': 'Boop', 'letsbonk-fun': 'LetsBonk', moonshot: 'Moonshot' };
export const dexName = id => (id == null ? '' : DEX_NAMES[String(id).toLowerCase()] || String(id).split(/[-_]/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' '));

export function median(arr) {
  const a = arr.filter(isNum).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// Solana addresses: base58, 32 to 44 characters
export const isAddr = v => typeof v === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v);
export const isSig = v => typeof v === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(v);
export const solscan = (kind, id) => `https://solscan.io/${kind}/${id}`;

// live region
export function announce(msg) {
  const el = document.getElementById('live');
  if (!el) return;
  el.textContent = '';
  setTimeout(() => { el.textContent = msg; }, 30);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const ta = h('textarea', { class: 'sr-only', readonly: true });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}

export function copyButton(text, label) {
  const b = h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Copy ${label}`, title: `Copy ${label}` }, icon('copy'));
  b.addEventListener('click', async e => {
    e.stopPropagation();
    const ok = await copyText(text);
    b.replaceChildren(icon(ok ? 'check' : 'copy'));
    b.classList.toggle('copied', ok);
    announce(ok ? 'Copied' : 'Could not copy. Select the text and copy it by hand.');
    setTimeout(() => { b.replaceChildren(icon('copy')); b.classList.remove('copied'); }, 1600);
  });
  return b;
}

// full address, monospace, wraps, copy button and Solscan link. Never shortened.
export function addrEl(addr, { kind = 'account', label = 'address', big = false } = {}) {
  return h('span', { class: 'addr' + (big ? ' addr-lg' : '') },
    h('code', { translate: 'no' }, addr),
    copyButton(addr, label),
    h('a', { class: 'icon-btn', href: solscan(kind, addr), target: '_blank', rel: 'noopener', 'aria-label': `Open ${label} on Solscan`, title: 'Open on Solscan' }, icon('ext')));
}

export function tokImg(src, symbol, cls = 'tok-img') {
  const ph = () => h('span', { class: cls + ' ph', 'aria-hidden': 'true' }, (symbol || '?').slice(0, 1).toUpperCase());
  if (!src) return ph();
  const img = h('img', { class: cls, src, alt: '', width: 44, height: 44, decoding: 'async', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(ph()), { once: true });
  return img;
}

// Jupiter's route labels in the words people know (the answer card and the sell window use the same words)
export const ROUTE_NAMES = { 'Pump.fun Amm': 'the PumpSwap pool', 'Pump.fun': 'the Pump.fun bonding curve', Whirlpool: 'an Orca pool', 'Raydium CLMM': 'a Raydium pool', 'Raydium CP': 'a Raydium pool', Raydium: 'a Raydium pool', 'Meteora DLMM': 'a Meteora pool', Meteora: 'a Meteora pool' };
export const routeNames = list => [...new Set((list || []).map(l => ROUTE_NAMES[l] || l))].join(', then ');

export const cgLink = (text = 'Data from CoinGecko') => h('a', { class: 'cg-link', href: 'https://www.coingecko.com', target: '_blank', rel: 'noopener' }, text);

// Section: tooltips (one floating element for terms and chart marks)
const tipEl = () => document.getElementById('tip');
let tipOwner = null;
export function showTip(content, x, y, { owner = null, pin = false } = {}) {
  const el = tipEl();
  el.replaceChildren(...(Array.isArray(content) ? content : [content]).filter(x => x != null && x !== false));
  el.hidden = false;
  el.classList.toggle('pin', pin);
  tipOwner = owner;
  const r = el.getBoundingClientRect();
  const vw = document.documentElement.clientWidth, vh = window.innerHeight;
  let left = x - r.width / 2, top = y - r.height - 14;
  if (top < 8) top = y + 18;
  left = Math.max(8, Math.min(vw - r.width - 8, left));
  top = Math.max(8, Math.min(vh - r.height - 8, top));
  el.style.left = left + 'px';
  el.style.top = top + 'px';
}
export function hideTip(owner = null) {
  if (owner && tipOwner && owner !== tipOwner) return;
  const el = tipEl();
  if (el) el.hidden = true;
  tipOwner = null;
}
// a floating tooltip never stays behind over other content: it closes when the page scrolls or resizes
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('scroll', () => { const el = tipEl(); if (el && !el.hidden) hideTip(); }, { passive: true });
  window.addEventListener('resize', () => { const el = tipEl(); if (el && !el.hidden) hideTip(); });
}
export const tipAt = (el, content, opts) => { const r = el.getBoundingClientRect(); showTip(content, r.left + r.width / 2, r.top, opts); };

export const GLOSSARY = {
  pool: ['Pool', 'A pot of tokens and real money (SOL or USDC) that trades happen against. When you sell, your tokens go in and money comes out of the pool.'],
  impact: ['Price impact', 'How much your own sale pushes the price down. Big sales in small pools move it a lot.'],
  slippage: ['Slippage', 'The largest extra price drop you accept between the preview and the moment the trade lands. If the price moves more than that, the trade is cancelled and nothing is sold.'],
  profit: ['Holder in profit', "A top holder whose average buy price is below today's price. They can sell and still make money."],
  bot: ['Bot-like', 'A wallet with 60 or more trades in this token, or more than 20 in its first 10 minutes; one that sold the token in the window before its first buy there (it held tokens from before and traded both ways at once); one that bought twice or more and sold twice or more in its first 2 minutes; or one that only passed the token through: bought and sold it in the same transaction (an arbitrage or a routed swap), or within seconds through a pool of another token. We count these apart from people.'],
  launchpad: ['Moved from its launchpad', 'Many tokens start on a launchpad such as Pump.fun. Once enough is bought there, trading moves to a public pool (for example PumpSwap). We count the time from that move when the launchpad pool is not in the data.'],
  median: ['Median', 'The middle value: half the sellers did better than this, half did worse.'],
  bag: ['Bag', 'The tokens one wallet bought in this minute.'],
  launch: ['Minute after launch', "How long after the token's first pool opened the buy happened."],
  route: ['Route', 'The path of pools Jupiter uses to turn your tokens into SOL.'],
  multiple: ['Got back', 'What a seller got back for each dollar they put in. 0.50x means half, 2.00x means double.'],
  queue: ['Exit queue', 'The biggest holders, lined up as if they sold before you. Each sale drains the same pools, so whoever sells first gets the best price.'],
  window: ['Window', 'The stretch of time we treat as "the same minute". Wider windows find a bigger crowd.'],
  jupiter: ['Jupiter', 'The trading service most Solana wallets use to swap tokens. It looks at every pool and tells you how much SOL a sale would pay right now; we ask it for that price.'],
  pumpswap: ['PumpSwap', 'The public trading pool a Pump.fun token moves to once enough of it is bought on the launchpad. Most of its trading happens there.'],
};
let termSeq = 0;
// a word with a dotted underline and a "?" button; the tooltip opens on hover, focus and tap
export function term(text, key, own) {
  const [title, body] = own || GLOSSARY[key] || [text, ''];
  const id = 'term-' + (++termSeq);
  const btn = h('button', { type: 'button', class: 'q', 'aria-label': `What is "${title}"?`, 'aria-expanded': 'false', 'aria-describedby': id }, '?');
  const hidden = h('span', { id, class: 'sr-only' }, body);
  const content = () => [h('strong', {}, title), h('span', { class: 'row' }, body)];
  // a tap fires focus (or mouseenter) and then click at once: the click right after an open must not close it
  let openedAt = 0;
  const open = () => { if (btn.getAttribute('aria-expanded') !== 'true') openedAt = Date.now(); tipAt(btn, content(), { owner: btn }); btn.setAttribute('aria-expanded', 'true'); };
  const close = () => { hideTip(btn); btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('mouseenter', open);
  btn.addEventListener('mouseleave', close);
  btn.addEventListener('focus', open);
  btn.addEventListener('blur', close);
  btn.addEventListener('click', e => {
    e.preventDefault();
    if (btn.getAttribute('aria-expanded') !== 'true') return open();
    if (Date.now() - openedAt < 400) return;
    close();
  });
  btn.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  // the words may wrap in a narrow tile, but the "?" stays on the line of the last word
  const cut = typeof text === 'string' ? text.search(/\S+\s*$/) : -1;
  const head = cut > 0 ? text.slice(0, cut) : '';
  const tail = cut > 0 ? text.slice(cut) : text;
  return h('span', { class: 'term-wrap' }, head ? h('span', { class: 'term' }, head) : null, h('span', { class: 'term-end' }, h('span', { class: 'term' }, tail), btn), hidden);
}

// API wrapper: JSON in, JSON out, errors as { status, error, code }
export class ApiError extends Error {
  // an answer with no message of ours (a proxy error page, a crash) gets plain words, never a status code
  constructor(status, body) { super(body?.error || (status >= 500 || !status ? 'Our server had a problem. Please try again in a minute.' : status === 404 ? 'We could not find that. Check the link and try again.' : 'That request did not go through. Please try again.')); this.status = status; this.code = body?.code || null; this.body = body; }
}
// A lookup (GET) gives up after GET_TIMEOUT, so a slow upstream never leaves a spinner with no way out: the page
// then shows its usual error card with "Try again". Analyses run as jobs and are not cut.
export const GET_TIMEOUT = 120e3;
export async function api(path, { method = 'GET', body, signal, timeout = method === 'GET' ? GET_TIMEOUT : 0 } = {}) {
  let res;
  const limit = timeout ? AbortSignal.timeout(timeout) : null;
  const sig = limit && signal && AbortSignal.any ? AbortSignal.any([signal, limit]) : limit || signal;
  try {
    res = await fetch(path, { method, signal: sig, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    if (limit && limit.aborted && !(signal && signal.aborted)) throw new ApiError(0, { error: 'This is taking much longer than usual, so we stopped waiting. Please try again in a minute.', code: 'timeout' });
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, { error: 'We could not reach the server. Check your connection and try again.', code: 'offline' });
  }
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok && res.status !== 202) throw new ApiError(res.status, data || {});
  return { status: res.status, data };
}

export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
