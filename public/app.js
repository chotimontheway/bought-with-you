// Bought With You: single page app. Routes: "/" home, "/?wallet=" pick a token, "/?wallet=&mint=" pick a buy,
// "/r/<wallet>/<mint>/<minute>?w=60" the result, "/how" how it works. All state that matters lives in the URL.
import {
  $, h, icon, api, ApiError, fmtUsd, fmtSol, fmtMultiple, fmtTokens, fmtDuration, durWith, fmtShortDur, fmtPct, fmtInt, fmtLocal, fmtUtc, fmtClock, timeWords,
  plural, timeEl, median, fmtPrice, zoneName, isAddr, addrEl, tokImg, cgLink, term, hideTip, announce, solscan, copyText, dexName, routeNames,
} from './ui.js';
import { Crowd, GROUPS, groupOf, fateWords, walletLine, miniCrowd, botWords, paidGot } from './crowd.js';
import { drawTimeline } from './timeline.js';
import { renderQueue, defaultScenario } from './queue.js';
import * as wallet from './wallet.js';
import { openShare, twoSellersWords } from './share.js';
import { openSell } from './sell.js';
import { mountReplay } from './replay.js';
import { exitAt } from './replay-model.js';
import { pulseCard, saveCrowd, yourCrowdsSection } from './pulse.js';

const app = $('#app');
let view = { n: 0, cleanup: [] };
let firstRoute = true;
function newView() {
  for (const f of view.cleanup) { try { f(); } catch { /* ignore */ } }
  view = { n: view.n + 1, cleanup: [] };
  hideTip();
  document.body.classList.remove('has-sticky');
  return view;
}
const alive = v => v === view;

// Section: theme
const root = document.documentElement;
const mq = window.matchMedia('(prefers-color-scheme: dark)');
const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : mq.matches);
function syncTheme() {
  root.classList.toggle('is-dark', isDark());
  $('#themeBtn').setAttribute('aria-label', isDark() ? 'Switch to light theme' : 'Switch to dark theme');
}
$('#themeBtn').addEventListener('click', () => {
  const next = isDark() ? 'light' : 'dark';
  root.dataset.theme = next;
  try { localStorage.setItem('bwy-theme', next); } catch { /* storage blocked */ }
  syncTheme();
  announce(next === 'dark' ? 'Dark theme' : 'Light theme');
});
mq.addEventListener('change', syncTheme);
syncTheme();

// Section: navigation
// run: this navigation is the visitor asking for a result (a button), so a crowd that is not stored yet may
// start at once. A result link opened any other way (shared, pasted, reloaded) asks for a click first.
export function go(url, { replace = false, run = false } = {}) {
  const state = run ? { run: true } : null;
  if (replace) history.replaceState(state, '', url); else history.pushState(state, '', url);
  route();
}
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-nav]');
  if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const u = new URL(a.href, location.href);
  if (u.origin !== location.origin) return;
  e.preventDefault();
  go(u.pathname + u.search);
});
window.addEventListener('popstate', route);

function setTitle(t) { document.title = t ? `${t} | Bought With You` : 'Bought With You: see who bought in the same minute as you'; }
function focusTop() {
  if (firstRoute) return;
  const h1 = app.querySelector('h1');
  if (h1) { h1.setAttribute('tabindex', '-1'); h1.focus({ preventScroll: true }); }
  window.scrollTo({ top: 0 });
}
function navCurrent(path) {
  for (const a of document.querySelectorAll('.top-nav a')) {
    if (new URL(a.href).pathname === path) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
}

function route() {
  const u = new URL(location.href);
  const p = u.pathname.replace(/\/+$/, '') || '/';
  navCurrent(p);
  closeMenu();
  let m;
  if (p === '/how') renderHow();
  else if (p === '/top') renderTop((u.searchParams.get('mint') || '').trim() || null);
  else if ((m = p.match(/^\/r\/([^/]+)\/([^/]+)\/(\d{9,11})$/))) {
    const w = [60, 300, 900].includes(+u.searchParams.get('w')) ? +u.searchParams.get('w') : 60;
    // ?tx= picks one buy when the wallet bought more than once in that minute
    const tx = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(u.searchParams.get('tx') || '') ? u.searchParams.get('tx') : null;
    renderResult({ wallet: m[1] === 'token' ? null : m[1], mint: m[2], minute: +m[3], w, tx, run: !!(history.state && history.state.run) });
  } else if (p === '/' && u.searchParams.get('wallet')) renderPicker(u.searchParams.get('wallet').trim(), (u.searchParams.get('mint') || '').trim() || null);
  else if (p === '/') renderHome();
  else renderNotFound();
  focusTop();
  firstRoute = false;
}

// Section: shared bits
const resultPath = (wal, mint, minute, w = 60, tx = null) => `/r/${wal || 'token'}/${mint}/${Math.floor(minute / 60) * 60}?w=${w}${wal && tx ? `&tx=${tx}` : ''}`;
function stateCard({ title, body, kind = 'info', actions = [] }) {
  return h('div', { class: `card state ${kind === 'err' ? 'err' : ''} rise` },
    h('span', { class: 'ico', 'aria-hidden': 'true' }, icon(kind === 'err' ? 'alert' : kind === 'empty' ? 'search' : 'clock')),
    h('div', {}, h('h2', {}, title), ...(Array.isArray(body) ? body : [body]).map(b => (b instanceof Node ? b : h('p', {}, b))), actions.length ? h('div', { class: 'row' }, ...actions) : null));
}
const linkBtn = (href, text, cls = 'btn btn-line') => h('a', { class: cls, href, 'data-nav': true }, text);
// A refused lookup or analysis (429): one title, how long to wait from the server's retryAfter, and "Try again"
// as a secondary button that unlocks when the wait is over. own: the server's own message is the body (an
// analysis refusal says which limit it hit and the wait).
function rateCard(e, retry, main, { own = false } = {}) {
  const wait = e.body && +e.body.retryAfter > 0 ? +e.body.retryAfter : null;
  const mins = wait ? Math.max(1, Math.ceil(wait / 60)) : null;
  const btn = h('button', { type: 'button', class: 'btn btn-line', onclick: retry }, 'Try again');
  if (wait) {
    btn.disabled = true;
    btn.textContent = `Try again in ${plural(mins, 'minute', 'minutes')}`;
    const t = setTimeout(() => { btn.disabled = false; btn.textContent = 'Try again'; }, wait * 1000);
    btn.addEventListener('click', () => clearTimeout(t));
  }
  // a site wide refusal says so itself (it is not about this visitor's address)
  if (/site is busy/i.test(e.message || '')) own = true;
  return stateCard({ title: 'Please wait a little', body: own && e.message ? e.message : wait ? `This site limits how many lookups one address can make, so the free data lasts for everyone. You can look again in about ${plural(mins, 'minute', 'minutes')}.` : (e.message || 'Too many lookups. Please wait a few minutes.'), kind: 'info', actions: [main, btn].filter(Boolean) });
}

// Section: wallet button and menu
const connectBtn = $('#connectBtn');
const menu = $('#walletMenu');
function closeMenu() { menu.hidden = true; connectBtn.setAttribute('aria-expanded', 'false'); }
function openMenu() {
  const st = wallet.state();
  menu.replaceChildren();
  if (st.address) {
    menu.append(h('h3', {}, `Connected with ${st.name}`), h('p', {}, 'We only read your address.'), addrEl(st.address, { label: 'your wallet address' }),
      h('div', { class: 'row' },
        h('a', { class: 'btn btn-sun btn-sm', href: `/?wallet=${st.address}`, 'data-nav': true }, 'Find my crowd'),
        h('button', { type: 'button', class: 'btn btn-line btn-sm', onclick: async () => { await wallet.disconnect(); closeMenu(); announce('Wallet disconnected'); } }, 'Disconnect')));
  } else if (!st.wallets.length) {
    menu.append(h('h3', {}, 'Connect a wallet'), h('p', {}, 'No Solana wallet found in this browser. You can still paste an address.'),
      h('p', {}, 'Phantom, Solflare and Backpack work here once installed.'));
  } else {
    menu.append(h('h3', {}, 'Connect a wallet'), h('p', {}, 'We only read your address. Nothing is signed unless you choose to sell, and your wallet asks you first.'));
    for (const w of st.wallets) {
      menu.append(h('button', { type: 'button', class: 'wallet-opt', onclick: () => doConnect(w) }, w.icon ? h('img', { src: w.icon, alt: '' }) : null, w.name));
    }
  }
  menu.hidden = false;
  connectBtn.setAttribute('aria-expanded', 'true');
  const f = menu.querySelector('button, a');
  if (f) f.focus();
}
async function doConnect(w) {
  try {
    const addr = await wallet.connect(w);
    closeMenu();
    announce('Wallet connected');
    const u = new URL(location.href);
    if (u.pathname === '/' && !u.searchParams.get('wallet')) go(`/?wallet=${addr}`);
  } catch (e) {
    menu.append(h('p', { class: 'field-err', role: 'alert' }, icon('alert'), e && e.message ? `The wallet said: ${e.message}` : 'The wallet did not connect.'));
  }
}
connectBtn.addEventListener('click', e => { e.stopPropagation(); menu.hidden ? openMenu() : closeMenu(); });
document.addEventListener('click', e => { if (!menu.hidden && !menu.contains(e.target) && e.target !== connectBtn) closeMenu(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !menu.hidden) { closeMenu(); connectBtn.focus(); } });
function syncWalletBtn() {
  const st = wallet.state();
  connectBtn.replaceChildren(h('span', { class: 'btn-long' }, st.address ? 'My wallet' : 'Connect wallet'), h('span', { class: 'btn-short' }, st.address ? 'Wallet' : 'Connect'));
  connectBtn.classList.toggle('btn-ink', !st.address);
  connectBtn.classList.toggle('btn-line', !!st.address);
  if (!menu.hidden) openMenu();
}
wallet.onChange(() => { syncWalletBtn(); document.dispatchEvent(new CustomEvent('bwy-wallet')); });
syncWalletBtn();
setTimeout(() => wallet.restore(), 300);

// Section: HOME
function walletForm({ big = true } = {}) {
  const input = h('input', { type: 'text', id: 'walletInput', name: 'wallet', inputmode: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', placeholder: 'Paste a Solana wallet address', 'aria-label': 'Solana wallet address', 'aria-describedby': 'walletErr' });
  const err = h('p', { class: 'field-err', id: 'walletErr', hidden: true });
  const form = h('form', { class: 'find', novalidate: true },
    h('div', { class: 'field' }, input),
    h('button', { type: 'submit', class: 'btn btn-sun' }, 'Find my crowd', icon('arrow')));
  form.addEventListener('submit', e => {
    e.preventDefault();
    const v = input.value.trim();
    if (!isAddr(v)) {
      err.replaceChildren(icon('alert'), v ? 'That does not look like a Solana wallet address. It should be 32 to 44 letters and numbers.' : 'Paste a wallet address first.');
      err.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      return;
    }
    go(`/?wallet=${v}`);
  });
  input.addEventListener('input', () => { err.hidden = true; input.removeAttribute('aria-invalid'); });
  return h('div', {}, form, err);
}

async function renderHome() {
  const v = newView();
  setTitle('');
  // while the examples load, placeholder clusters pulse where the crowd will be drawn
  const placeholder = h('div', { class: 'hero-sk', 'aria-hidden': 'true' }, ...['a', 'b', 'c', 'd'].map(k => h('span', { class: 'hero-sk-c c-' + k })));
  const stage = h('div', { class: 'hero-stage', id: 'heroStage' }, placeholder);
  const cap = h('figcaption', { role: 'status' }, h('span', {}, h('span', { class: 'spin', 'aria-hidden': 'true' }), ' Loading a real crowd...'));
  const replay = h('button', { type: 'button', class: 'linkish', hidden: true }, 'Play again');
  const fig = h('figure', { class: 'hero-figure rise d2' }, stage, cap);
  const exGrid = h('div', { class: 'ex-grid' }, ...[1, 2, 3].map(() => h('div', { class: 'sk', style: { height: '330px', 'border-radius': '20px' } })));
  // a section that has nothing to show (no saved crowds) is left out, never written as the text "null"
  app.replaceChildren(...[
    h('section', { class: 'hero' }, h('div', { class: 'wrap hero-grid' },
      h('div', { class: 'rise' },
        h('p', { class: 'kicker' }, 'For people who bought a Solana token'),
        h('h1', {}, 'See who bought in ', h('span', { class: 'mark' }, 'the same minute'), ' as you, and what they did next.'),
        h('p', { class: 'lede' }, 'Paste your wallet and pick a token. We find your buy, every other wallet that bought in that minute, who sold, who held, and the line of big holders ahead of you.'),
        walletForm(),
        h('p', { class: 'or-connect' }, h('span', { class: 'or-w' }, 'or '), h('button', { type: 'button', class: 'linkish', onclick: e => { e.stopPropagation(); openMenu(); } }, 'connect Phantom, Solflare or Backpack'), ' (read only: nothing is signed unless you sell)'),
        h('p', { class: 'or-top' }, icon('search'), 'No wallet? ', h('a', { href: '/top', 'data-nav': true }, 'See who bought the top of any token'))),
      h('div', { class: 'hero-viz' }, fig))),
    yourCrowdsSection(),
    h('section', { class: 'wrap' }, h('div', { class: 'steps-strip' },
      step(1, 'Your minute', 'We find the exact minute of your buy, on chain.'),
      step(2, 'Your crowd', 'Every other wallet that bought then, and what each one did next.'),
      step(3, 'The line ahead', 'The biggest holders in profit, and what your bag pays if they sell first.'))),
    h('section', { class: 'examples wrap', 'aria-labelledby': 'exH' },
      h('div', { class: 'sec-head' }, h('div', {}, h('p', { class: 'kicker' }, 'Real examples'), h('h2', { id: 'exH' }, 'Three real crowds, one click each'), h('p', {}, 'Each one ran through the same pipeline on live data. They open instantly from a saved snapshot, and you can refresh them.'))),
      exGrid,
      h('div', { class: 'attr' }, h('span', {}, 'Trades, holders and prices in these examples come from CoinGecko on-chain data.'), cgLink())),
  ].filter(Boolean));

  let list;
  try { ({ data: list } = await api('/api/examples')); } catch (e) {
    if (!alive(v)) return;
    // the error card takes the whole width of the grid
    exGrid.replaceChildren(h('div', { class: 'ex-wide' }, stateCard({ title: 'The examples could not load', body: e.status === 429 ? e.message : 'The saved examples did not load just now. You can still paste a wallet above, or try again in a moment.', kind: 'err', actions: [h('button', { type: 'button', class: 'btn btn-line', onclick: () => renderHome() }, 'Try again')] })));
    // no live crowd to draw: the placeholder clusters stay still in the hero, with one line and a retry inside
    placeholder.classList.add('still');
    cap.replaceChildren(h('span', {}, 'The example crowd did not load. '), h('button', { type: 'button', class: 'linkish', onclick: () => renderHome() }, 'Try again'));
    return;
  }
  if (!alive(v)) return;
  const home = list.filter(x => x.home !== false);
  exGrid.replaceChildren(...home.map((x, i) => exampleCard(x, i)));
  const lead = home[0];
  placeholder.remove();
  cap.removeAttribute('role');
  if (!lead) { fig.hidden = true; app.querySelector('.hero-grid')?.classList.add('solo'); }
  if (lead) {
    const crowd = new Crowd(stage, { interactive: false, hero: true, ariaLabel: `Example crowd: ${lead.symbol}, ${lead.line}` });
    v.cleanup.push(() => crowd.destroy());
    const p = lead.preview;
    const items = [];
    let k = 0;
    for (const [g, n] of [['ahead', p.ahead], ['loss', p.loss], ['holding', p.holding], ['neutral', p.neutral]]) for (let i = 0; i < n; i++) items.push({ id: `${g}${i}`, group: g, bot: false, order: k++ });
    const nf = Array.from({ length: p.notFollowed }, (_, i) => `nf${i}`);
    const youGroup = lead.youFate ? groupOf({ fate: lead.youFate, exitMultiple: lead.youResult }) : null;
    const play = () => {
      crowd.dots.forEach(d => d.el.remove()); crowd.dots.clear();
      crowd.set({ items, notFollowed: nf, you: youGroup ? { group: youGroup } : null, streaming: false }, { intro: true, introDelay: 900 });
    };
    play();
    replay.hidden = false;
    replay.onclick = play;
    cap.replaceChildren(
      h('span', {}, h('strong', {}, `${lead.symbol}, `, timeEl(lead.minute), '. '), `One real wallet and ${fmtInt(p.ahead + p.loss + p.holding + p.neutral + p.bots + p.notFollowed)} others bought in the same minute. Each dot is a wallet${p.bots ? `; the ${plural(p.bots, 'bot-like wallet', 'bot-like wallets')} we found ${p.bots === 1 ? 'is' : 'are'} left out` : ''}.`),
      h('span', { class: 'row' }, replay, ' ', h('a', { href: lead.path, 'data-nav': true, class: 'linkish' }, 'Open this crowd'), ' ', cgLink()));
  }
}
const step = (n, t, d) => h('div', { class: 'step-card' }, h('span', { class: 'n', 'aria-hidden': 'true' }, String(n)), h('div', {}, h('h3', {}, t), h('p', {}, d)));

function exampleCard(x, i) {
  const youGroup = x.youFate ? groupOf({ fate: x.youFate, exitMultiple: x.youResult }) : null;
  const p = x.preview;
  return h('article', { class: 'ex rise d' + Math.min(3, i + 1) },
    h('span', { class: 'ex-num', 'aria-hidden': 'true' }, String(i + 1).padStart(2, '0')),
    h('div', { class: 'ex-top' }, tokImg(x.image, x.symbol), h('div', {}, h('div', { class: 'ex-sym' }, x.symbol), h('div', { class: 'ex-when' }, timeEl(x.minute), h('span', { class: 'sep', 'aria-hidden': 'true' }, ' · '), h('span', {}, x.window === 60 ? '1 minute window' : `${x.window / 60} minute window`)))),
    h('h3', { class: 'ex-story' }, x.story),
    h('div', { class: 'ex-mini' }, miniCrowd(p, { you: youGroup }),
      h('div', { class: 'mini-legend' },
        h('span', { class: 'lg' }, h('i', { class: 'sw ahead' }), `${p.ahead} ahead`),
        h('span', { class: 'lg' }, h('i', { class: 'sw loss' }), `${p.loss} at a loss`),
        h('span', { class: 'lg' }, h('i', { class: 'sw holding' }), `${p.holding} holding`),
        h('span', { class: 'lg' }, h('i', { class: 'sw neutral' }), `${p.neutral} moved`),
        p.bots ? h('span', { class: 'lg' }, h('i', { class: 'sw bot' }), `${p.bots} bots`) : null)),
    h('p', { class: 'ex-line' }, x.line),
    h('a', { class: 'btn btn-line btn-sm', href: x.path, 'data-nav': true, 'aria-label': `Try this example: ${x.symbol}, ${x.story}` }, 'Try this example', icon('arrow')));
}

// Section: PICKER
async function renderPicker(wal, mint) {
  const v = newView();
  setTitle('Pick a token');
  const head = h('div', { class: 'page-head wrap rise' },
    h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' }, h('a', { href: '/', 'data-nav': true }, 'Home'), h('span', { 'aria-hidden': 'true' }, '/'), h('span', {}, mint ? 'Pick a buy' : 'Pick a token')),
    h('h1', {}, mint ? 'Which buy?' : 'Pick a token you bought'),
    h('div', { class: 'who' }, h('span', { class: 'muted' }, 'Wallet'), isAddr(wal) ? addrEl(wal, { label: 'wallet address' }) : h('code', {}, wal), h('a', { href: '/', 'data-nav': true, class: 'linkish' }, 'Change')));
  if (!isAddr(wal)) {
    app.replaceChildren(head, h('div', { class: 'wrap' }, stateCard({ title: 'That is not a Solana wallet address', body: 'A wallet address is 32 to 44 letters and numbers. Go back and paste it again.', kind: 'err', actions: [linkBtn('/', 'Back to the start', 'btn btn-sun')] })));
    return;
  }
  if (mint) return renderBuys(v, head, wal, mint);
  const main = h('div', {}, h('p', { class: 'load-note', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), "Reading this wallet's tokens from CoinGecko..."), ...[1, 2, 3, 4].map(() => h('div', { class: 'sk sk-row', style: { 'margin-bottom': '10px' } })));
  const side = pasteMintCard(wal);
  app.replaceChildren(head, h('div', { class: 'wrap pick-grid' }, h('div', { 'aria-busy': 'true', id: 'pickMain' }, main), side));
  let data;
  let failure = null;
  try { ({ data } = await api(`/api/wallet/${wal}/tokens`)); } catch (e) { failure = e; }
  // a token address pasted as a wallet: say so, and offer "Who bought the top" for that token
  if (!failure && data && data.isMint) {
    if (!alive(v)) return;
    const sym = data.token && data.token.symbol ? data.token.symbol : null;
    head.querySelector('h1').textContent = 'This is a token address';
    setTitle('This is a token address');
    const who = head.querySelector('.who');
    if (who) who.firstChild.textContent = 'Token';
    main.replaceWith(stateCard({
      title: `This is the address of ${sym ? 'the token ' + sym : 'a token'}, not a wallet`,
      body: 'A wallet lists the tokens it bought. For a token, we can show who bought at its highest price instead, no wallet needed. Or paste your wallet address to find your own buy of it.',
      kind: 'empty',
      actions: [linkBtn(`/top?mint=${wal}`, `Who bought the top of ${sym || 'this token'}`, 'btn btn-sun'), linkBtn('/', 'Paste a wallet instead')],
    }));
    side.hidden = true;
    $('#pickMain').removeAttribute('aria-busy');
    return;
  }
  // a wallet with nothing on record comes back as a normal answer marked empty (no console error)
  if (!failure && data && data.empty) failure = { code: 'empty' };
  if (failure) {
    const e = failure;
    if (!alive(v)) return;
    const empty = e.code === 'empty';
    if (!empty && (e.status === 429 || e.code === 'rate')) { main.replaceWith(rateCard(e, () => renderPicker(wal, null), linkBtn('/', 'See the examples', 'btn btn-sun'))); $('#pickMain')?.removeAttribute('aria-busy'); return; }
    main.replaceWith(stateCard({
      title: empty ? 'No token trades yet' : 'We could not read this wallet',
      body: empty ? 'This wallet has no token trades we can see yet. If you bought through an exchange account, the trade is not on chain.' : e.message,
      kind: empty ? 'empty' : 'err',
      actions: empty ? [linkBtn('/', 'Try another wallet', 'btn btn-sun')] : [h('button', { type: 'button', class: 'btn btn-sun', onclick: () => renderPicker(wal, null) }, 'Try again'), linkBtn('/', 'See the examples')],
    }));
    $('#pickMain').removeAttribute('aria-busy');
    return;
  }
  if (!alive(v)) return;
  main.replaceWith(h('div', {}, pickerList(data, wal), h('div', { class: 'attr' }, h('span', {}, 'Holdings and trade totals from CoinGecko. A token you hold whose pools have under 1,000 USD shows only if you bought it.'), cgLink())));
  $('#pickMain').removeAttribute('aria-busy');
}
// stablecoins and wrapped majors: a "crowd" means little for them, so they sit at the end, quieter
const QUIET_SYMBOLS = new Set(['USDC', 'USDT', 'USD1', 'PYUSD', 'USDS', 'USDE', 'USDG', 'FDUSD', 'DAI', 'EURC', 'CBBTC', 'WBTC', 'BTC', 'WETH', 'ETH', 'JITOSOL', 'MSOL', 'BSOL', 'JUPSOL', 'INF', 'XBTC', 'ZBTC']);
const isQuiet = t => QUIET_SYMBOLS.has(String(t.symbol || '').toUpperCase());
const noBuys = t => t.held && (t.buyCount == null || +t.buyCount === 0);
const spentOf = t => t.totalBuyUsd || 0;
// a token the wallet never bought, a stablecoin, or one where both the spend and today's value are under 1 USD
const isMinor = t => isQuiet(t) || noBuys(t) || (spentOf(t) < 1 && !((t.valueUsd || 0) >= 1));
const PICK_FIRST = 12;
// One list of the wallet's tokens, ranked by the money spent on them (what the user most likely wants to check),
// whether still held or not. Dust, stablecoins and tokens never bought sit in a folded group; a filter box finds
// any token by symbol, name or address. Only the first rows render until "Show all".
function pickerRows(data) {
  const all = [...(data.held || []).map(t => ({ ...t, held: true })), ...(data.bought || []).map(t => ({ ...t, held: false }))];
  const byMoney = (a, b) => spentOf(b) - spentOf(a) || (b.valueUsd || 0) - (a.valueUsd || 0);
  return { main: all.filter(t => !isMinor(t)).sort(byMoney), rest: all.filter(isMinor).sort((a, b) => (b.valueUsd || 0) + spentOf(b) - (a.valueUsd || 0) - spentOf(a)) };
}
function pickerList(data, wal) {
  const { main, rest } = pickerRows(data);
  const total = main.length + rest.length;
  const rowsList = (rows, cap) => {
    const ul = h('ul', { class: 'tok-list' });
    let shown = 0;
    const more = h('button', { type: 'button', class: 'btn btn-line btn-sm pick-more' });
    const fill = n => {
      ul.append(...rows.slice(shown, n).map(t => tokRow(t, wal)));
      shown = Math.min(n, rows.length);
      more.hidden = shown >= rows.length;
      more.textContent = `Show all ${rows.length}`;
    };
    more.addEventListener('click', () => { const at = shown; fill(rows.length); ul.children[at]?.querySelector('a')?.focus(); });
    fill(cap);
    return h('div', {}, ul, more);
  };
  const box = h('div', { class: 'pick-lists' });
  const input = h('input', { type: 'search', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', placeholder: 'Filter by symbol, name or address', 'aria-label': 'Filter your tokens by symbol, name or address' });
  const status = h('p', { class: 'small muted', role: 'status' });
  const restBlock = () => {
    if (!rest.length) return null;
    const d = h('details', { class: 'tbl-details pick-rest' }, h('summary', {}, h('span', {}, h('b', {}, `Other tokens (${rest.length})`), h('span', { class: 'small muted' }, ' Never bought from this wallet, stablecoins, or under 1 USD')), h('span', { class: 'chev', 'aria-hidden': 'true' }, icon('down'))));
    // rendered on first open: these rows are rarely wanted
    d.addEventListener('toggle', () => { if (d.open && d.children.length === 1) d.append(rowsList(rest, PICK_FIRST)); });
    return d;
  };
  const render = () => {
    const qy = input.value.trim().toLowerCase();
    if (!qy) {
      status.textContent = main.length ? `${plural(main.length, 'token', 'tokens')} you bought, most money spent first.` : 'No token here has a buy of 1 USD or more on record.';
      box.replaceChildren(main.length ? rowsList(main, PICK_FIRST) : null, restBlock());
      return;
    }
    const hits = [...main, ...rest].filter(t => [t.symbol, t.name, t.address].some(x => x && String(x).toLowerCase().includes(qy)));
    status.textContent = hits.length ? `${plural(hits.length, 'token matches', 'tokens match')} "${input.value.trim()}".` : `No token matches "${input.value.trim()}". You can paste its address in the box ${window.matchMedia('(max-width: 900px)').matches ? 'above' : 'on the right'}.`;
    box.replaceChildren(hits.length ? rowsList(hits, PICK_FIRST) : null);
  };
  input.addEventListener('input', render);
  render();
  return h('section', { 'aria-label': 'Your tokens' },
    h('div', { class: 'list-h' }, h('h2', {}, 'Your tokens'), h('span', { class: 'count' }, String(total))),
    total > PICK_FIRST ? h('div', { class: 'field pick-filter' }, input) : null,
    status, box);
}
function tokRow(t, wal) {
  const held = t.held;
  return h('li', { class: 'tok-row' + (isQuiet(t) || noBuys(t) ? ' quiet' : '') },
      tokImg(t.image, t.symbol),
      h('div', { class: 'main' },
        h('div', {}, h('span', { class: 'sym' }, t.symbol || 'Unknown'), ' ', h('span', { class: 'nm' }, t.name && t.name !== t.symbol ? t.name : '')),
        h('div', { class: 'facts' },
          t.buyCount != null && +t.buyCount > 0 ? h('span', {}, 'Bought ', h('b', {}, plural(+t.buyCount, 'time', 'times'))) : h('span', {}, t.buyCount != null && +t.buyCount === 0 ? 'Received, never bought' : 'No buy on record'),
          isQuiet(t) ? h('span', {}, 'Stablecoin or wrapped coin') : null,
          held ? h('span', {}, 'You still hold it') : h('span', {}, 'No longer held'),
          // the list is ranked by the money spent, so every row says it
          t.totalBuyUsd != null && (+t.buyCount || 0) > 0 ? h('span', {}, 'Spent ', h('b', {}, fmtUsd(t.totalBuyUsd))) : null,
          held && t.valueUsd != null ? h('span', {}, h('b', {}, fmtUsd(t.valueUsd)), " at today's price, before price impact") : null,
          held && t.thin ? h('span', { class: 'thin-tag', title: 'Its pools hold under 1,000 USD in all, counting both sides' }, 'Small pools') : null,
          !held && t.totalSellUsd ? h('span', {}, 'Sold for ', h('b', {}, fmtUsd(t.totalSellUsd))) : null)),
      noBuys(t)
        ? h('a', { class: 'btn btn-ghost btn-sm go', href: `/?wallet=${wal}&mint=${t.address}`, 'data-nav': true, 'aria-label': `Check ${t.symbol || t.address} anyway`, title: 'CoinGecko has no buy of this token from this wallet; we can still search its trades.' }, 'Check anyway')
        : h('a', { class: 'btn btn-line btn-sm go', href: `/?wallet=${wal}&mint=${t.address}`, 'data-nav': true, 'aria-label': `Find my crowd for ${t.symbol || t.address}` }, 'Find my crowd', icon('arrow')),
      h('div', { class: 'mint' }, addrEl(t.address, { kind: 'token', label: `${t.symbol || 'token'} address` })));
}
function pasteMintCard(wal) {
  const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', placeholder: 'Token address', 'aria-label': 'Token address', 'aria-describedby': 'mintErr' });
  const err = h('p', { class: 'field-err', id: 'mintErr', hidden: true });
  const form = h('form', { novalidate: true }, h('div', { class: 'field' }, input), err, h('button', { type: 'submit', class: 'btn btn-line' }, 'Use this token'));
  form.addEventListener('submit', e => {
    e.preventDefault();
    const v = input.value.trim();
    if (!isAddr(v)) { err.replaceChildren(icon('alert'), 'That does not look like a Solana token address.'); err.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
    go(`/?wallet=${wal}&mint=${v}`);
  });
  input.addEventListener('input', () => { err.hidden = true; input.removeAttribute('aria-invalid'); });
  return h('aside', { class: 'card side-card' }, h('h2', {}, 'Or paste a token address'), h('p', { class: 'muted small' }, 'Use this when the token is not in your lists, for example if you sold it long ago.'), form);
}

async function renderBuys(v, head, wal, mint) {
  const body = h('div', { class: 'wrap', 'aria-busy': 'true' }, ...[1, 2, 3].map(() => h('div', { class: 'sk', style: { height: '64px', 'margin-bottom': '8px', 'border-radius': '14px' } })));
  app.replaceChildren(head, body);
  if (!isAddr(mint)) { body.replaceChildren(stateCard({ title: 'That is not a token address', body: 'Go back and pick a token from the list.', kind: 'err', actions: [linkBtn(`/?wallet=${wal}`, 'Back to the list', 'btn btn-sun')] })); return; }
  let data;
  try { ({ data } = await api(`/api/wallet/${wal}/buys?mint=${mint}`)); } catch (e) {
    if (!alive(v)) return;
    body.removeAttribute('aria-busy');
    if (e.status === 429 || e.code === 'rate') { body.replaceChildren(rateCard(e, () => renderPicker(wal, mint), linkBtn(`/?wallet=${wal}`, 'Pick another token', 'btn btn-sun'))); return; }
    if (e.code === 'too_old') { body.replaceChildren(stateCard({ title: 'That buy is too old', body: e.message, kind: 'empty', actions: [linkBtn(`/?wallet=${wal}`, 'Pick another token', 'btn btn-sun')] })); return; }
    body.replaceChildren(stateCard({ title: e.code === 'no_buys' ? 'No buy found' : 'We could not read the buys', body: e.message, kind: e.code === 'no_buys' ? 'empty' : 'err', actions: [linkBtn(`/?wallet=${wal}`, 'Pick another token', 'btn btn-sun'), e.code === 'no_buys' ? null : h('button', { type: 'button', class: 'btn btn-line', onclick: () => renderPicker(wal, mint) }, 'Try again')].filter(Boolean) }));
    return;
  }
  if (!alive(v)) return;
  if (data.buys.length === 1) { go(resultPath(wal, mint, data.buys[0].t), { replace: true, run: true }); return; }
  body.removeAttribute('aria-busy');
  // name the token: its symbol (and image) from CoinGecko, in the heading and in every row
  const sym = data.token && data.token.symbol ? data.token.symbol : null;
  const h1 = head.querySelector('h1');
  if (sym) { h1.replaceChildren(`Which ${sym} buy?`); setTitle(`Pick a ${sym} buy`); }
  if (data.token && data.token.image) h1.prepend(tokImg(data.token.image, sym, 'tok-img h1-img'));
  const opts = h('ul', { class: 'buys', role: 'radiogroup', 'aria-label': `Your buys of ${sym || 'this token'}` });
  let chosen = data.buys.find(b => b.tx === data.defaultTx) || data.buys[0];
  const ordered = [chosen, ...data.buys.filter(b => b !== chosen)];
  // another buy in the same minute: the link names the transaction, so the analysis takes this exact buy
  const sameMinute = b => data.buys.some(o => o !== b && Math.floor(o.t / 60) === Math.floor(b.t / 60));
  const pools = b => (b.legs > 1 && b.dexes && b.dexes.length > 1 ? ` through ${b.dexes.map(dexName).join(' and ')}` : b.dex ? ` on ${dexName(b.dex)}` : '');
  ordered.forEach(b => {
    const inp = h('input', { type: 'radio', name: 'buy', value: b.tx, checked: b === chosen });
    inp.addEventListener('change', () => { chosen = b; });
    opts.append(h('li', {}, h('label', { class: 'buy-opt' }, inp, h('span', { class: 'box' },
      h('span', { class: 'radio', 'aria-hidden': 'true' }),
      h('span', {}, h('span', { class: 't' }, timeEl(b.t)), b === ordered[0] && b.tx === data.defaultTx ? h('span', { class: 'badge', style: { 'margin-left': '8px' } }, 'Largest') : null,
        h('span', { class: 'sub', style: { display: 'block' } }, fmtUtc(b.t)),
        h('span', { class: 'sub', style: { display: 'block' } }, `${fmtTokens(b.tokens)} ${sym || 'tokens'}${pools(b)}`)),
      h('span', { class: 'usd' }, fmtUsd(b.usd))))));
  });
  // the button sits above the list (the largest buy is already picked) and again below it
  const goBtn = () => { const b = h('button', { type: 'button', class: 'btn btn-sun' }, 'Find my crowd', icon('arrow')); b.addEventListener('click', () => go(resultPath(wal, mint, chosen.t, 60, sameMinute(chosen) ? chosen.tx : null), { run: true })); return b; };
  const legsNote = data.legs > data.found ? ` (from ${fmtInt(data.legs)} trades: a swap that went through two pools shows up as two trades, and we count it as one buy)` : '';
  const cgNote = data.expected && data.expected > (data.legs || data.found) ? `; CoinGecko counts ${plural(data.expected, 'buy trade', 'buy trades')} in all` : '';
  body.replaceChildren(
    h('p', { class: 'muted' }, `We found ${plural(data.found, 'buy', 'buys')}${legsNote}${cgNote}${data.found > data.buys.length ? `; here are ${data.buys.length}` : ''}. The largest is first and picked; the rest are newest first. Times are your local time, with UTC below each one.${data.capped ? ' This wallet trades this token a lot, so we read only part of its trades: some buys may be missing from this list.' : ''}`),
    h('p', { class: 'small muted' }, sym ? `${sym} token ` : 'Token ', addrEl(mint, { kind: 'token', label: 'token address' })),
    h('div', { class: 'actions', style: { margin: '4px 0 16px' } }, goBtn(), linkBtn(`/?wallet=${wal}`, 'Pick another token', 'btn btn-ghost')),
    opts, data.buys.length > 3 ? h('div', { class: 'actions' }, goBtn()) : null,
    h('div', { class: 'attr' }, h('span', {}, 'Your trades from CoinGecko.'), cgLink()));
}

// Section: RESULT
const STEPS = [['token', 'Reading the token'], ['buy', 'Finding your buy'], ['crowd', 'Finding your crowd'], ['follow', 'Following the crowd'], ['value', 'Checking what the bags pay now'], ['queue', 'Lining up the exit queue']];

async function renderResult(params) {
  const v = newView();
  const { wallet: wal, mint, minute, w } = params;
  setTitle('Your crowd');
  if ((wal && !isAddr(wal)) || !isAddr(mint)) {
    app.replaceChildren(h('div', { class: 'wrap', style: { 'padding-top': '32px' } }, h('h1', { class: 'sr-only' }, 'Not a valid link'), stateCard({ title: 'This link is not valid', body: 'The wallet or token address in it is not a Solana address.', kind: 'err', actions: [linkBtn('/', 'Back to the start', 'btn btn-sun')] })));
    return;
  }
  const shell = resultShell(params);
  app.replaceChildren(shell.el);
  const body = { mint, minute, window: w };
  if (wal) body.wallet = wal;
  if (wal && params.tx) body.buyTx = params.tx;
  // a link opened cold only opens what is stored; a new analysis needs a click (it spends live data calls)
  if (!params.run) body.peek = true;
  let res;
  try { res = await api('/api/analyze', { method: 'POST', body }); } catch (e) { if (alive(v)) shell.fail(e, params); return; }
  if (!alive(v)) return;
  if (res.data.needsRun) return shell.askRun(() => { history.replaceState({ run: true }, '', location.href); renderResult({ ...params, run: true }); }, res.data.token);
  if (res.data.done) return loadFinished(v, shell, res.data.id, params, { example: !!res.data.example });
  shell.setToken(res.data.token);
  stream(v, shell, res.data.id, params);
}

async function loadFinished(v, shell, id, params, opts = {}) {
  try {
    // an example is read from its saved snapshot, never from a live refresh stored under the same id
    const { data, status } = await api(`/api/analyze/${id}${opts.example ? '?example=1' : ''}`);
    if (!alive(v)) return;
    if (status === 202) return stream(v, shell, id, params);
    showResult(v, data, params, { ...opts, intro: true });
  } catch (e) { if (alive(v)) shell.fail(e, params); }
}

function resultShell(params) {
  // the first step is shown as working from the start, so a slow first answer never looks frozen
  const progress = h('ol', { class: 'progress', 'aria-label': 'Progress' }, ...STEPS.filter(([k]) => params.wallet || k !== 'buy').map(([k, t], i) => h('li', { 'data-k': k, class: i === 0 ? 'on' : null }, h('span', { class: 'st', 'aria-hidden': 'true' }), h('span', { class: 'lbl' }, t))));
  const stepLive = h('p', { class: 'sr-only', 'aria-live': 'polite' });
  const answer = h('section', { class: 'card answer rise', 'aria-busy': 'true', 'aria-labelledby': 'ansH' },
    h('p', { class: 'kicker' }, 'Working on it'),
    h('h2', { class: 'lead', id: 'ansH' }, params.wallet ? 'Finding the people who bought with you...' : 'Finding everyone who bought in that minute...'),
    h('p', { class: 'muted' }, 'This reads real trades from CoinGecko and balances from Solana. A fresh crowd takes about a minute; dots appear as each wallet is followed.'),
    progress, stepLive);
  const crowdHost = h('div', { class: 'crowd-stage' });
  const crowdCard = h('section', { class: 'card', hidden: true, 'aria-labelledby': 'crowdLiveH' },
    h('div', { class: 'sec-head' }, h('div', {}, h('p', { class: 'kicker' }, 'The crowd'), h('h2', { id: 'crowdLiveH' }, 'Following the crowd'), h('p', { class: 'crowd-live-sub' }, ''))),
    crowdHost,
    h('div', { class: 'attr' }, h('span', {}, 'Trades from CoinGecko, balances read from Solana.'), cgLink()));
  const chips = windowChips(params, true);
  const ph = h('span', { class: 'tok-img ph sk', 'aria-hidden': 'true' });
  // what the link names (the token, the wallet, the minute) shows from the start, before any result is known
  const h1 = h('h1', {}, params.wallet ? 'Crowd for this buy' : 'Crowd for this minute');
  const nm = h('div', { class: 'nm' }, 'Solana token');
  const head = h('div', { class: 'r-head' },
    h('div', { class: 'r-tok' }, ph, h('div', { style: { 'min-width': '0' } }, h1, nm)),
    chips);
  const meta = h('div', { class: 'r-meta' },
    h('span', {}, h('span', { class: 'lbl' }, 'Token '), addrEl(params.mint, { kind: 'token', label: 'token address' })),
    params.wallet ? h('span', {}, h('span', { class: 'lbl' }, 'Wallet '), addrEl(params.wallet, { label: 'wallet address' })) : h('span', {}, 'No wallet: everyone who bought in this window'),
    h('span', { class: 'r-when' }, params.wallet ? 'Buy minute ' : 'Minute ', h('b', {}, timeEl(params.minute)), h('span', { class: 'muted' }, ` (${fmtUtc(params.minute)})`)));
  const el = h('div', { class: 'wrap' }, head, meta, answer, h('div', { class: 'layout' }, crowdCard));
  return {
    el, answer, progress, stepLive, crowdCard, crowdHost,
    fail(e, p) {
      answer.removeAttribute('aria-busy');
      answer.replaceWith(errorState(e, p));
      crowdCard.hidden = true;
      // the other windows can still be tried from here; the token image stops pulsing
      chips.replaceWith(windowChips(p));
      ph.replaceWith(h('span', { class: 'tok-img ph-idle', 'aria-hidden': 'true' }, icon('coin')));
    },
    // the token by name and image when the server already knows it (never a new lookup), else the neutral heading
    setToken(token) {
      const sym = token && token.symbol ? token.symbol : null;
      if (sym) { h1.textContent = `${sym} crowd`; setTitle(`${sym} crowd`); }
      if (token && token.name && token.name !== sym) nm.textContent = token.name;
      if (token && token.image && ph.isConnected) ph.replaceWith(tokImg(token.image, sym));
    },
    askRun(run, token = null) {
      answer.removeAttribute('aria-busy');
      const btn = h('button', { type: 'button', class: 'btn btn-sun', onclick: run }, 'Run this crowd', icon('arrow'));
      const sym = token && token.symbol ? token.symbol : null;
      this.setToken(token);
      const span = params.w === 60 ? 'minute' : `${params.w / 60} minutes`;
      answer.replaceChildren(
        h('p', { class: 'kicker' }, 'Not run yet'),
        h('h2', { class: 'lead', id: 'ansH' }, params.wallet ? 'Nobody has looked at this buy on this server yet.' : 'Nobody has looked at this minute on this server yet.'),
        h('ul', { class: 'run-what', 'aria-label': 'What will be analysed' },
          params.wallet ? h('li', {}, h('span', { class: 'lbl' }, 'Wallet'), addrEl(params.wallet, { label: 'wallet address' })) : null,
          h('li', {}, h('span', { class: 'lbl' }, 'Token'), h('span', {}, sym ? h('b', { class: 'run-sym' }, sym) : null, addrEl(params.mint, { kind: 'token', label: 'token address' }))),
          h('li', {}, h('span', { class: 'lbl' }, params.wallet ? 'Buy minute' : 'Minute'), h('span', {}, h('b', {}, timeEl(params.minute)), h('span', { class: 'muted' }, ` (${fmtUtc(params.minute)})`))),
          h('li', {}, h('span', { class: 'lbl' }, 'Crowd'), h('span', {}, params.wallet ? `everyone else who bought ${sym || 'this token'} in the same ${span}` : `everyone who bought ${sym || 'this token'} in ${params.w === 60 ? 'this minute' : `these ${params.w / 60} minutes`}`)),
          params.wallet && params.tx ? h('li', {}, h('span', { class: 'lbl' }, 'Buy'), addrEl(params.tx, { kind: 'tx', label: 'buy transaction' })) : null),
        h('p', { class: 'muted' }, 'Running it reads live trades from CoinGecko and balances from Solana, and takes about a minute. Results you run stay open from this link afterwards.'),
        h('div', { class: 'actions' }, btn, linkBtn('/', 'See the examples')));
      chips.replaceWith(windowChips(params));
      if (ph.isConnected) ph.replaceWith(h('span', { class: 'tok-img ph-idle', 'aria-hidden': 'true' }, icon('coin')));
      btn.focus({ preventScroll: true });
    },
  };
}

function windowChips(params, disabled = false) {
  const box = h('div', { class: 'win' }, h('span', { class: 'lbl', id: 'winLbl' }, 'Same minute means', term('', 'window')));
  const chips = h('div', { class: 'chips', role: 'radiogroup', 'aria-labelledby': 'winLbl' });
  for (const [sec, t] of [[60, '1 min'], [300, '5 min'], [900, '15 min']]) {
    const inp = h('input', { type: 'radio', name: 'win', value: String(sec), checked: sec === params.w, disabled });
    // another window opens what is stored, or asks before a live run (it spends live data calls)
    inp.addEventListener('change', () => go(resultPath(params.wallet, params.mint, params.minute, sec, params.tx)));
    chips.append(h('label', { class: 'chip' }, inp, h('span', {}, t)));
  }
  box.append(chips);
  return box;
}

function errorState(e, p) {
  const code = e.code;
  const picker = p.wallet ? linkBtn(`/?wallet=${p.wallet}`, 'Pick another token', 'btn btn-sun') : linkBtn('/', 'Back to the start', 'btn btn-sun');
  const examples = linkBtn('/', 'See the examples');
  const retry = h('button', { type: 'button', class: 'btn btn-line', onclick: () => route() }, 'Try again');
  if (code === 'bad_mint' || code === 'bad_wallet' || code === 'bad_tx') return stateCard({ title: 'This link is not valid', body: code === 'bad_tx' ? 'The transaction in it is not a Solana transaction signature.' : 'The wallet or token address in it is not a Solana address. Check that the link was copied in full.', kind: 'err', actions: [linkBtn('/', 'Back to the start', 'btn btn-sun')] });
  if (code === 'no_buys' || code === 'buy_not_found') return stateCard({ title: 'No buy found', body: e.message, kind: 'empty', actions: [picker, examples] });
  if (code === 'not_tracked') return stateCard({ title: 'Token not tracked', body: e.message, kind: 'empty', actions: [picker, examples] });
  if (code === 'too_old') return stateCard({ title: 'That buy is too old', body: e.message, kind: 'empty', actions: [picker] });
  if (code === 'rate' || e.status === 429) return rateCard(e, () => route(), examples, { own: true });
  if (code === 'nokey') return stateCard({ title: 'Live data is off on this server', body: e.message, kind: 'info', actions: [examples] });
  if (code === 'budget' || code === 'busy') return stateCard({ title: code === 'budget' ? 'Data budget used up' : 'Busy right now', body: e.message, kind: 'info', actions: [examples, retry] });
  return stateCard({ title: 'Something went wrong', body: e.message || 'The analysis could not finish.', kind: 'err', actions: [retry, examples] });
}

function stream(v, shell, id, params) {
  const es = new EventSource(`/api/analyze/${id}/events`);
  v.cleanup.push(() => es.close());
  const items = new Map();
  let crowd = null, followed = 0, nf = [], finished = false, lastStep = null;
  const crowdSub = shell.crowdCard.querySelector('.crowd-live-sub');
  const setStep = (key, label, extra) => {
    const lis = [...shell.progress.children];
    const idx = lis.findIndex(li => li.dataset.k === key);
    if (idx < 0) { if (key === 'busy') shell.stepLive.textContent = label; return; }
    lis.forEach((li, i) => { li.classList.toggle('ok', i < idx); li.classList.toggle('on', i === idx); });
    const li = lis[idx];
    const lbl = li.querySelector('.lbl');
    if (key === 'follow' && extra && extra.total) {
      lbl.replaceChildren(`Following ${extra.total} wallets `, h('span', { class: 'muted' }, `${extra.done}/${extra.total}`), h('span', { class: 'bar', 'aria-hidden': 'true' }, h('i', { style: { width: `${Math.round(100 * extra.done / extra.total)}%` } })));
    } else lbl.textContent = label;
    if (key !== lastStep) { shell.stepLive.textContent = label; lastStep = key; }
  };
  const draw = () => {
    if (!crowd) return;
    const list = [...items.values()];
    const pending = Math.max(0, followed - list.length);
    const all = [...list, ...Array.from({ length: pending }, (_, i) => ({ id: 'pending' + i, group: 'pending', bot: false }))];
    crowd.set({ items: all, notFollowed: nf, streaming: pending > 0, showBots: false, subs: {}, clock: fmtClock(params.minute) });
    crowdSub.textContent = `${list.length} of ${followed} followed so far. Bots stay hidden until the end.`;
  };
  es.addEventListener('step', e => { const d = JSON.parse(e.data); setStep(d.key, d.label, d); });
  es.addEventListener('crowd', e => {
    const d = JSON.parse(e.data);
    followed = d.followed; nf = d.notFollowed || [];
    shell.crowdCard.hidden = false;
    shell.crowdCard.querySelector('h2').textContent = d.size ? `${plural(d.size, 'wallet', 'wallets')} bought in this window` : 'Nobody else bought in this window';
    if (!crowd && d.size) { crowd = new Crowd(shell.crowdHost, { interactive: false, ariaLabel: 'The crowd, filling in as each wallet is followed' }); v.cleanup.push(() => crowd.destroy()); }
    draw();
  });
  es.addEventListener('dot', e => {
    const d = JSON.parse(e.data);
    for (const w of d.wallets) items.set(w.address, { id: w.address, group: groupOf(w), bot: w.botLike, w, order: items.size });
    draw();
  });
  es.addEventListener('done', e => {
    finished = true; es.close();
    const r = JSON.parse(e.data);
    if (alive(v)) showResult(v, r, params, { intro: false });
  });
  es.addEventListener('error', e => {
    if (finished) return;
    if (e.data) {
      finished = true; es.close();
      let d = {};
      try { d = JSON.parse(e.data); } catch { /* not JSON */ }
      if (alive(v)) shell.fail(new ApiError(d.status || 502, d), params);
      return;
    }
    // connection dropped: the browser retries; if it gave up, ask for the result directly
    if (es.readyState === EventSource.CLOSED && alive(v)) setTimeout(() => { if (alive(v) && !finished) loadFinished(v, shell, id, params); }, 1500);
  });
}

// Section: the finished result
function splitHeadline(text) {
  const parts = String(text || '').split(/(?<=[.!?])\s+(?=[A-Z])/);
  let lead = parts.shift() || '';
  lead = lead.replace(/\s*\([^)]*\)(?=\.$)/, '');
  return { lead, rest: parts };
}
function markNumbers(text, unitsOnly = false) {
  const re = unitsOnly ? /(\d[\d,]*(?:\.\d+)?(?:x| USD| SOL))/g : /(\d[\d,]*(?:\.\d+)?(?:x| USD| SOL|%)?)/g;
  const out = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(h('mark', {}, m[0]));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}
// "made 12.00 USD already cashed out", "lost 137.95 USD on paper for what it still holds"
const pnlWords = (x, what) => (x == null || !isFinite(x) ? `unknown ${what}` : `${x < 0 ? 'lost' : 'made'} ${fmtUsd(Math.abs(x))} ${what}`);
// the realized part, then the paper part only for a wallet that still holds some (or whose balance is unknown);
// an unknown figure is said plainly, never "unknown on paper"
function unrealWords(y, tw = timeWords(null)) {
  const p = y.pnl;
  const real = p.realizedUsd == null || !isFinite(p.realizedUsd) ? 'the amount already cashed out is unknown' : pnlWords(p.realizedUsd, 'already cashed out');
  if (y.balance === 0) return tw.saved ? `${real}, and it held none at the save` : `${real}, and it holds none now`;
  if (p.unrealizedUsd == null || !isFinite(p.unrealizedUsd)) return `${real}; the result on paper for what it ${tw.saved ? 'held at the save' : 'still holds'} is unknown`;
  return `${real}, and ${pnlWords(p.unrealizedUsd, tw.saved ? 'on paper for what it held at the save' : 'on paper for what it still holds')}`;
}
const canSell = r => { const st = wallet.state(); return !!(st.address && r.wallet && st.address === r.wallet && r.you && r.you.balanceRaw && BigInt(r.you.balanceRaw) > 0n); };

function showResult(v, r, params, { example = false, intro = true } = {}) {
  const sym = r.token.symbol || 'this token';
  setTitle(`${sym} crowd`);
  const u = new URL(location.href);
  // the queue opens on the first scenario with someone in it (nobody in profit: every bigger holder)
  const scDefault = defaultScenario(r.queue);
  const st = { showBots: u.searchParams.get('bots') === '1', scenario: ['profit', 'bigger', 'first'].includes(u.searchParams.get('queue')) ? u.searchParams.get('queue') : scDefault };
  // ?check=1 (from "Your crowds" on the home page) runs the check-in once; the URL drops it right after
  const autoCheck = u.searchParams.get('check') === '1';
  const writeUrl = () => {
    const q = new URLSearchParams({ w: String(params.w) });
    if (st.showBots) q.set('bots', '1');
    if (st.scenario !== scDefault) q.set('queue', st.scenario);
    // the buy picked among several in the same minute stays in the link, or a reload opens another analysis
    if (r.wallet && params.tx) q.set('tx', params.tx);
    history.replaceState(null, '', `${location.pathname}?${q}`);
  };
  const url = () => location.origin + resultPath(r.wallet, r.mint, r.buy.minute, r.window.seconds, params.tx);
  const dlgShare = $('#shareDlg'), dlgSell = $('#sellDlg');
  const share = () => openShare(dlgShare, r, { url: url() });
  const sell = () => openSell(dlgSell, r, { onDone: () => {} });

  // header
  const head = h('div', { class: 'r-head rise' },
    h('div', { class: 'r-tok' }, tokImg(r.token.image, sym),
      h('div', { style: { 'min-width': '0' } }, h('h1', {}, `${sym} crowd`), h('div', { class: 'nm' }, r.token.name && r.token.name !== sym ? r.token.name : 'Solana token'))),
    windowChips(params));
  const meta = h('div', { class: 'r-meta' },
      h('span', {}, h('span', { class: 'lbl' }, 'Token '), addrEl(r.mint, { kind: 'token', label: 'token address' })),
      r.wallet ? h('span', {}, h('span', { class: 'lbl' }, 'Wallet '), addrEl(r.wallet, { label: 'wallet address' })) : h('span', {}, 'No wallet: everyone who bought in this window'));

  // examples, and results stored more than 10 minutes ago, can be run again on live data
  const old = Date.now() / 1000 - (r.asOf || 0) > 600;
  // "now" for a fresh result; "at the save" (with its date) for an example or a result saved a while ago
  const tw = timeWords(r, example);
  const answer = answerCard(r, { example, canRefresh: example || old, share, sell, refresh: () => refreshExample(v, params), tw });
  const crowdSec = crowdSection(v, r, st, writeUrl, intro, tw);
  const tlSec = h('section', { class: 'card', 'aria-labelledby': 'tlH' });
  const drawTl = () => {
    tlSec.replaceChildren(
      h('div', { class: 'sec-head' }, h('div', {}, h('p', { class: 'kicker' }, 'Exit timeline'), h('h2', { id: 'tlH' }, 'When they sold, and for how much'),
        h('p', {}, `The line is the price since ${r.wallet ? 'your buy' : 'that minute'}, as a multiple of ${r.wallet ? 'what you paid per token' : 'the price then'}. Each dot is a person who sold everything: how long they waited, and the average price they sold at on the same scale. Hover or tap a dot for what they got back.`))),
      h('div', { class: 'legend', style: { 'margin-bottom': '10px' } },
        h('span', { class: 'lg' }, h('i', { class: 'sw line' }), r.wallet ? 'Price, times your buy price' : 'Price, times the price that minute'),
        h('span', { class: 'lg' }, h('i', { class: 'sw ahead' }), 'Sold, came out ahead'),
        h('span', { class: 'lg' }, h('i', { class: 'sw loss' }), 'Sold at a loss'),
        h('span', { class: 'lg' }, h('i', { class: 'sw you' }), r.wallet ? 'You' : 'The minute')));
    const t = drawTimeline(tlSec, r, { showBots: st.showBots, tw });
    v.cleanup.push(() => t.destroy());
    tlSec.append(h('div', { class: 'tl-foot' },
      h('button', { type: 'button', class: 'linkish', onclick: () => openTable() }, 'See every seller in the table'),
      h('div', { class: 'attr', style: { margin: '0' } }, h('span', {}, 'Price candles from the most traded pool. '), cgLink())));
  };
  drawTl();
  crowdSec.onBots = () => drawTl();

  const qSec = h('section', { class: 'card', 'aria-labelledby': 'qH' });
  const qBody = h('div', {});
  const hasBag = !!(r.queue && r.queue.you && r.queue.scenarios && r.queue.scenarios.length);
  qSec.append(h('div', { class: 'sec-head' }, h('div', {}, h('p', { class: 'kicker' }, 'Exit queue'), h('h2', { id: 'qH' }, hasBag ? 'The line ahead of you ' : 'The biggest holders ', term('', 'queue')),
    h('p', {}, r.queue && r.queue.you ? 'If the biggest holders sell before you, this is what your bag gets. Every sale drains the same pools.' : 'The biggest holders of this token and who is in profit.'))), qBody);
  const drawQ = () => renderQueue(qBody, r, { tw, scenario: st.scenario, onScenario: k => { st.scenario = k; writeUrl(); drawQ(); qBody.querySelector(`input[value="${k}"]`)?.focus(); } });
  drawQ();

  const tableSec = crowdTable(r, tw);
  const openTable = () => { const d = tableSec.querySelector('details'); d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); d.querySelector('summary').focus({ preventScroll: true }); };

  // the check-in comes first for a result saved a while ago (someone coming back), else after the exit queue
  const pulse = pulseCard(r, { example, auto: autoCheck });
  const returning = autoCheck || (!example && Date.now() / 1000 - (r.asOf || 0) > 3600);
  const layout = h('div', { class: 'layout' }, ...(returning ? [pulse, crowdSec.el, tlSec, qSec] : [crowdSec.el, tlSec, qSec, pulse]), tradeSection(r, tw), tableSec, methodSection(r, example));
  if (!example) saveCrowd(r, resultPath(r.wallet, r.mint, r.buy.minute, r.window.seconds, params.tx));
  const sticky = h('div', { class: 'sticky on', role: 'region', 'aria-label': 'Quick actions' },
    h('button', { type: 'button', class: 'btn btn-line', onclick: share }, icon('share'), 'Share'));
  const sellSticky = h('button', { type: 'button', class: 'btn btn-sun', onclick: sell, hidden: !canSell(r) }, 'Sell now');
  sticky.append(sellSticky);
  app.replaceChildren(h('div', { class: 'wrap' }, h('div', { class: 'r-top' }, head, meta, answer), layout), sticky);
  document.body.classList.add('has-sticky');
  v.cleanup.push(() => sticky.remove());
  const onWallet = () => {
    const ok = canSell(r); sellSticky.hidden = !ok; const b = answer.querySelector('.sell-btn'); if (b) b.hidden = !ok; const hint = answer.querySelector('.sell-hint'); if (hint) hint.hidden = ok;
    // the sale is built for the analysed wallet: if another account is connected now, the open dialog closes
    if (!ok && dlgSell.open) { dlgSell.close(); announce('The connected wallet changed, so the sell window closed.'); }
  };
  document.addEventListener('bwy-wallet', onWallet);
  v.cleanup.push(() => document.removeEventListener('bwy-wallet', onWallet));
  writeUrl();
  announce(`Result ready. ${r.headline || ''}`);
}

async function refreshExample(v, params) {
  const body = { mint: params.mint, minute: params.minute, window: params.w, refresh: true };
  if (params.wallet) body.wallet = params.wallet;
  if (params.wallet && params.tx) body.buyTx = params.tx;
  const nv = newView();
  const shell = resultShell(params);
  app.replaceChildren(shell.el);
  try {
    const { data } = await api('/api/analyze', { method: 'POST', body });
    if (!alive(nv)) return;
    if (data.done) return loadFinished(nv, shell, data.id, params);
    shell.setToken(data.token);
    stream(nv, shell, data.id, params);
  } catch (e) { if (alive(nv)) shell.fail(e, params); }
}

function answerCard(r, { example, canRefresh = example, share, sell, refresh, tw = timeWords(r, example) }) {
  const sym = r.token.symbol || 'this token';
  const { lead, rest } = splitHeadline(r.headline);
  const c = r.crowd, y = r.you;
  const when = h('div', { class: 'when' },
    h('span', { class: 'badge ink' }, icon('clock'), ' ', timeEl(r.buy.t, { seconds: true })),
    r.buy.minutesAfterLaunch != null && r.buy.minutesAfterLaunch >= 0 ? h('span', { class: 'badge' }, `${fmtDuration(r.buy.minutesAfterLaunch)} after ${r.buy.since || 'launch'}`) : null,
    h('span', { class: 'badge' }, r.window.seconds === 60 ? '1 minute window' : `${r.window.seconds / 60} minute window`),
    c.smallCrowd && c.size ? h('span', { class: 'badge' }, 'Small crowd') : null);
  const tiles = [];
  const tile = (label, val, unit, ctx, cls = '') => h('div', { class: 'tile ' + cls }, h('span', { class: 'lbl' }, label), h('span', { class: 'val' }, val, unit ? h('small', {}, unit) : null), ctx ? h('span', { class: 'ctx' }, ctx) : null);
  const usd = x => fmtUsd(x, { bare: true });
  const crowdTile = (cls = '') => {
    if (c.medianExitMultiple == null) return tile("The crowd's median result", 'None sold', '', c.people ? 'Nobody we followed has sold everything yet.' : 'No people to compare with, only bots or nobody.', cls);
    const n = c.medianSellers ?? c.soldAll;
    // two sellers: a median would describe neither, so each one's own result
    const two = n === 2 ? twoSellersWords(c.sellerResults) : '';
    if (two) return tile('What the 2 sellers got back', c.sellerResults.map(x => fmtMultiple(x.multiple)).join(' and '), '', `${two[0].toUpperCase() + two.slice(1)}. Two sellers are too few for a median.`, cls + ' tile-two');
    const ctx = [n < c.soldAll ? `Median of the ${plural(n, 'seller', 'sellers')} whose whole exit we saw; half were out ${durWith(c.medianMinutesToExit, 'within')}.` : `Half the sellers were out ${durWith(c.medianMinutesToExit, 'within')}.`];
    if (y && y.ifYouSoldWithThem && y.ifYouSoldWithThem.usd != null) ctx.push(` At that result your ${fmtUsd(y.usdIn)} would have come back as about ${fmtUsd(y.ifYouSoldWithThem.usd)}.`);
    return tile("The crowd's median result", fmtMultiple(c.medianExitMultiple), 'back', ctx.join(''), cls);
  };
  if (y) {
    const paid = tile('You paid', usd(y.usdIn || r.buy.usd), 'USD', y.tokIn ? `for ${fmtTokens(y.tokIn)} ${sym}${r.window.seconds === 60 ? ' in this minute' : ' in this window'}` : null);
    if (y.fate === 'sold_all') {
      tiles.push(paid,
        tile('You sold for', usd(y.usdOut), 'USD', `${y.minutesToExit != null ? durWith(y.minutesToExit, 'after') : ''}${y.timing === 'before' ? ', before most of the crowd' : y.timing === 'after' ? ', after most of the crowd' : y.timing === 'with' ? ', with the crowd' : ''}${y.mixedSales ? `${y.minutesToExit != null || y.timing ? '. ' : ''}One sale also included tokens from another buy, so this figure is our estimate` : ''}`),
        y.ifYouHeld ? tile(`${tw.saved ? 'Held to the save' : 'Held to now'}${y.ifYouHeld.capped ? ', at most' : ''}`, usd(y.ifYouHeld.usd), 'USD', `${tw.saved ? `What that bag would have sold for ${tw.when}` : 'What that bag would sell for today'}: ${fmtSol(y.ifYouHeld.sol)}${y.ifYouHeld.capped ? ', all the real money in the pool (Jupiter could not quote it)' : y.ifYouHeld.estimate ? ' (rough estimate)' : ''}.`, 'hl') : tile(tw.saved ? 'Held to the save' : 'Held to now', 'unknown', '', tw.saved ? 'We could not price that bag at the save.' : 'We could not price that bag today.', 'hl'),
        crowdTile());
    } else if (y.fate === 'holding' || y.fate === 'sold_part') {
      const sn = y.sellNow;
      let t2;
      // an example or a saved result shows the sale as it was quoted then, under a label that says so
      const worth = tw.saved ? (tw.date ? `Sell value on ${tw.date.replace(/,.*$/, '')}` : 'Sell value at the save') : 'Worth if you sell now';
      if (sn && sn.noMoney) t2 = tile(worth, '0', 'USD', tw.saved ? `There was no money left in its pools ${tw.when}, so it could not be sold.` : 'There is no money left in its pools, so it cannot be sold right now.', 'hl');
      else if (sn && sn.unknown) t2 = tile(worth, 'unknown', '', tw.saved ? `We could not get a quote ${tw.when}.` : sn.reason === 'no route' ? 'Jupiter found no route to sell it right now, and there is no SOL, USDC or USDT pool to estimate from.' : 'We could not get a quote right now. Try again in a minute.', 'hl');
      else if (sn && sn.usd != null) {
        const ch = y.usdIn ? (sn.usd / y.usdIn - 1) * 100 : null;
        const chWords = ch == null ? '' : ` ${ch < 0 ? 'Down' : 'Up'} ${fmtPct(Math.abs(ch), { sign: false })} from what you paid.`;
        // one short line in the tile; where the number comes from sits behind a single "?"
        const when = tw.when;
        const via = sn.route && sn.route.length ? ` The sale goes through ${routeNames(sn.route)}.` : '';
        const src = sn.estimate
          ? (sn.capped ? term(`${fmtSol(sn.sol)}, all the pool has`, null, ['At most', `${fmtSol(sn.sol)} is all the real ${sn.poolQuote || 'SOL'} in the pool, the most it could ever pay. ${sn.reason === 'no route' ? 'Jupiter could not route this sale' : 'Jupiter did not answer'}, so the sale may pay much less or not go through.`])
            : term(`${fmtSol(sn.sol)}, rough estimate`, null, ['Rough estimate', sn.reason === 'no route' ? `${fmtSol(sn.sol)} is a rough estimate from the pool. Jupiter found no route for this sale, so it may not go through.` : `${fmtSol(sn.sol)} is a rough estimate from the pool, likely low. Jupiter did not answer.`]))
          : term(`${fmtSol(sn.sol)} from Jupiter`, null, ['Jupiter sell quote', `${fmtSol(sn.sol)} is what Jupiter, the trading service most Solana wallets use, quoted for this bag ${when}.${via}`]);
        t2 = tile(`${y.fate === 'sold_part' ? (tw.saved ? 'The rest, at the save' : 'The rest, if you sell now') : worth}${sn.capped ? ', at most' : ''}`, usd(sn.usd), 'USD', [chWords.trim(), chWords ? ' ' : '', src], 'hl');
      }
      else t2 = tile(worth, 'unknown', '', tw.saved ? `We could not get a quote ${tw.when}.` : 'We could not get a quote right now.', 'hl');
      tiles.push(paid, t2, crowdTile('wide'));
    } else {
      const how = y.fate === 'moved' ? ['Where the bag went', 'Moved', 'The tokens left this wallet without a sale we can see.']
        : y.passedThrough ? ['This buy', 'Resold at once', `It was resold in the same transaction, so it left no bag.${y.balance > 0 ? ` ${tw.saved ? 'The wallet held' : 'The wallet holds'} ${fmtTokens(y.balance)} ${sym} ${tw.saved ? 'at the save' : 'now'} from other buys; the exit queue below uses that.` : ''}`]
        : ['Your bag', 'Unclear', 'We could not follow this bag.'];
      tiles.push(paid, tile(how[0], how[1], '', how[2]), crowdTile('wide'));
    }
  } else {
    const mult = r.tokenOnly && r.tokenOnly.multipleNow;
    tiles.push(tile(tw.saved ? '100 USD from that minute, at the save' : '100 USD from that minute is now', mult != null ? usd(100 * mult) : 'unknown', mult != null ? 'USD' : '', mult == null ? 'No CoinGecko price covers that minute and it had no buys to price it from.' : r.price && r.price.basis === 'window_trades' ? `At the average price of the buys in that minute (no CoinGecko candle covers it), valued at ${tw.price}.` : `At the price that minute, valued at ${tw.price}.`, 'hl'), tile('Wallets in the window', fmtInt(c.size), '', `We followed ${fmtInt(c.followed)}.`), crowdTile('wide'));
  }
  const holdsButNotConnected = y && y.balanceRaw && BigInt(y.balanceRaw) > 0n;
  const actions = h('div', { class: 'actions' },
    holdsButNotConnected ? h('button', { type: 'button', class: 'btn btn-sun sell-btn', hidden: !canSell(r), onclick: sell }, icon('sell'), 'Sell now') : null,
    h('button', { type: 'button', class: 'btn btn-line share-inline', onclick: share }, icon('share'), 'Share'),
    canRefresh ? h('button', { type: 'button', class: 'btn btn-ghost', onclick: refresh, title: 'Runs the analysis again on live data' }, icon('refresh'), 'Refresh with live data') : null,
    holdsButNotConnected ? h('span', { class: 'hint sell-hint', hidden: canSell(r) }, 'Connect this wallet to sell from here.') : null);
  return h('section', { class: 'card answer rise d1', 'aria-labelledby': 'ansH' },
    h('div', { class: 'answer-grid' },
      h('div', { class: 'ans-text' },
        h('p', { class: 'kicker' }, example ? 'Example, from a saved snapshot' : canRefresh ? 'Saved result' : 'Your answer'),
        h('h2', { class: 'lead', id: 'ansH' }, ...markNumbers(lead)),
        when,
        h('p', { class: 'rest' }, ...rest.map(sn => h('span', { class: 's' }, ...markNumbers(sn, true), ' '))),
        actions),
      h('div', { class: 'tiles' }, ...tiles)),
    h('div', { class: 'attr' }, h('span', {}, 'As of ', timeEl(r.asOf), '. Sell values are Jupiter quotes, or estimates where marked. Not advice.'), cgLink()));
}

// scrolls just enough that the element's bottom clears the sticky action bar (and its top stays on screen)
function revealAboveSticky(el) {
  if (!el) return;
  const rect = el.getBoundingClientRect();
  const bar = document.querySelector('.sticky.on');
  const limit = window.innerHeight - (bar ? bar.offsetHeight : 0) - 12;
  const by = Math.min(rect.bottom - limit, rect.top - 72);
  if (rect.bottom > limit && by > 0) window.scrollBy({ top: by, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function crowdSection(v, r, st, writeUrl, intro, tw = timeWords(r)) {
  const c = r.crowd;
  const sym = r.token.symbol || 'this token';
  const youGroup = r.you ? groupOf(r.you) : null;
  const items = c.wallets.map((w, i) => ({ id: w.address, group: groupOf(w), bot: w.botLike, w, order: w.fate === 'sold_all' ? (w.minutesToExit ?? 0) : i }));
  const legend = h('div', { class: 'legend', 'aria-live': 'polite' });
  const host = h('div', { class: 'crowd-stage' });
  const pin = h('div', { 'aria-live': 'polite' });
  const youLine = r.you ? `${fateWords({ ...r.you, result: r.you.exitMultiple })}. ${walletLine({ ...r.you, sellNowUsd: r.you.sellNow?.usd, sellNowEstimate: r.you.sellNow?.estimate }, tw)}` : '';
  const out = { el: null, onBots: null };
  const crowd = new Crowd(host, {
    tw, interactive: true, ariaLabel: `The crowd: ${plural(c.size, 'wallet', 'wallets')} bought ${sym} in this window, grouped by what they did next.`,
    onPin: (it, opts = {}) => {
      if (!it) { pin.replaceChildren(); return; }
      // after a tap the card can sit below the screen or behind the sticky bar: bring it into view
      if (opts.touch) requestAnimationFrame(() => revealAboveSticky(pin.firstElementChild));
      if (it.you) { pin.replaceChildren(h('div', { class: 'pin-card' }, h('div', { class: 'top-row' }, h('span', { class: 'fate' }, h('i', { class: 'sw you' }), 'You'), closeBtn()), h('p', { style: { margin: '0' } }, youLine))); return; }
      const w = it.w;
      pin.replaceChildren(h('div', { class: 'pin-card' },
        h('div', { class: 'top-row' }, h('span', { class: 'fate' }, h('i', { class: `sw ${groupOf(w)}${w.botLike ? ' sq' : ''}` }), fateWords(w, tw)), closeBtn()),
        addrEl(w.address, { label: 'wallet address' }),
        h('dl', {},
          h('div', {}, h('dt', {}, 'Paid'), h('dd', {}, paidGot(w)[0])),
          h('div', {}, h('dt', {}, 'Got back'), h('dd', {}, (w.exitSeenPartly && w.fate === 'sold_all' ? 'at least ' : '') + paidGot(w)[1])),
          h('div', {}, h('dt', {}, tw.saved ? 'Left, sell value at the save' : 'Left now sells for'), h('dd', {}, w.fate === 'unknown' ? 'unknown' : w.left > 0 ? fmtUsd(w.sellNowUsd) : 'nothing left')),
          h('div', {}, h('dt', {}, 'Out after'), h('dd', {}, w.fate === 'sold_all' && w.minutesToExit != null ? fmtDuration(Math.max(0, w.minutesToExit)) : w.fate === 'unknown' ? 'unknown' : 'not out')),
          h('div', {}, h('dt', {}, 'Trades in this token'), h('dd', {}, fmtInt(w.trades) + (w.capped ? '+' : '')))),
        w.capped ? h('p', { class: 'small muted', style: { margin: '0' } }, 'More trades than we read, so we could not see the bag it bought here.') : null,
        w.botLike ? h('p', { class: 'small muted', style: { margin: '0' } }, 'Bot-like: counted apart from people.') : null,
        w.exitSeenPartly ? h('p', { class: 'small muted', style: { margin: '0' } }, tw.saved ? 'Held nothing at the save, but we saw only part of the sales; counted as sold.' : 'Holds nothing now, but we saw only part of the sales; counted as sold.') : null));
    },
  });
  const closeBtn = () => h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close details', onclick: () => { crowd.pin(null); crowd.setHot(null); } }, icon('close'));
  v.cleanup.push(() => crowd.destroy());
  const subsFor = list => {
    const subs = {};
    for (const g of ['ahead', 'loss']) {
      const L = list.filter(i => i.group === g).map(i => i.w);
      subs[g] = L.length ? `median ${fmtShortDur(Math.max(0, median(L.map(w => w.minutesToExit))) * 60)}, ${fmtMultiple(median(L.map(w => w.exitMultiple)))} back` : '';
    }
    const H = list.filter(i => i.group === 'holding').map(i => i.w);
    const val = H.reduce((a, w) => a + (w.sellNowUsd || 0), 0);
    const estN = H.filter(w => w.sellNowEstimate).length;
    // with You in this cluster the sum is the others' bags only, and says so (your own bag is in the answer card)
    const est = estN ? (estN === H.length ? ' (estimated)' : ' (partly estimated)') : '';
    subs.holding = H.length ? (youGroup === 'holding' ? `the other ${fmtInt(H.length)} hold about ${fmtUsd(val)}${est}` : `worth about ${fmtUsd(val)} ${tw.at}${est}`) : '';
    const N = list.filter(i => i.group === 'neutral').map(i => i.w);
    const moved = N.filter(w => w.fate === 'moved').length, partSeen = N.filter(w => w.fate === 'sold_all' && w.exitSeenPartly).length;
    subs.neutral = N.length ? [moved ? `${moved} moved` : '', partSeen ? `${partSeen} sold, but we saw only part of it` : '', N.length - moved - partSeen ? `${N.length - moved - partSeen} unclear` : ''].filter(Boolean).join(', ') : '';
    return subs;
  };
  const drawLegend = list => {
    const n = g => list.filter(i => i.group === g).length;
    legend.replaceChildren(...[
      ...GROUPS.map(g => h('span', { class: 'lg' }, h('i', { class: `sw ${g.key}` }), g.name, ' ', h('b', {}, String(n(g.key))))),
      c.notFollowed.length ? h('span', { class: 'lg' }, h('i', { class: 'sw nf' }), 'Not followed ', h('b', {}, String(c.notFollowed.length))) : null,
      c.bots ? h('span', { class: 'lg' }, h('i', { class: 'sw bot' }), st.showBots ? 'Bots shown as squares ' : 'Bots hidden ', h('b', {}, String(c.bots))) : null,
      r.you ? h('span', { class: 'lg' }, h('i', { class: 'sw you' }), 'You') : null].filter(Boolean));
  };
  const apply = (opts = {}) => {
    const list = items.filter(i => st.showBots || !i.bot);
    drawLegend(list);
    crowd.set({ items, notFollowed: c.notFollowed, you: youGroup ? { group: youGroup } : null, showBots: st.showBots, streaming: false, subs: subsFor(list), youLine }, opts);
  };
  // the replay moves the same dots through time; it shows only when at least one seller's exit moment is known
  const canReplay = c.size && items.some(i => (i.group === 'ahead' || i.group === 'loss') && exitAt(i.w, r.buy.minute) != null);
  const replay = canReplay ? mountReplay({ r, tw, items, crowd, st, youFinal: youGroup, applyFinal: apply, sym, onGroups: list => drawLegend(list.filter(i => st.showBots || !i.bot)) }) : null;
  if (replay) v.cleanup.push(() => replay.destroy());
  const bots = h('input', { type: 'checkbox', checked: st.showBots });
  bots.addEventListener('change', () => { st.showBots = bots.checked; writeUrl(); if (replay) replay.refresh(); else apply({ animate: true }); if (out.onBots) out.onBots(); });
  // one sentence, so a count never starts a sentence right after another number ("all 33. 9 bots" read as 33.9)
  const followedWords = c.sampled ? `We followed ${fmtInt(c.followed)} of ${fmtInt(c.size)}, picked at random so the mix is fair` : `We followed all ${fmtInt(c.followed)}`;
  const sub = c.size
    ? `Each dot is a wallet that bought ${sym} ${r.window.seconds === 60 ? 'in the same minute' : `within the same ${r.window.seconds / 60} minutes`}${r.wallet ? ' as you' : ''}. ${followedWords}${c.bots ? `, and set apart ${botWords(c, sym)}.` : '.'}`
    : 'Nobody else bought in this window.';
  out.el = h('section', { class: 'card rise d2', 'aria-labelledby': 'crowdH' },
    h('div', { class: 'sec-head' }, h('div', {}, h('p', { class: 'kicker' }, 'The crowd'), h('h2', { id: 'crowdH' }, r.wallet ? 'Who bought with you, and what they did next' : 'Who bought in that minute, and what they did next'), h('p', {}, sub))),
    c.size ? h('div', { class: 'crowd-tools' }, legend, c.bots ? h('label', { class: 'switch' }, bots, h('span', { class: 'tr' }), 'Show bots', term('', 'bot')) : null) : null,
    replay ? replay.el : null,
    c.size ? host : h('div', { class: 'notice' }, 'Nobody else bought in that minute. Try a 5 or 15 minute window with the buttons at the top.'),
    pin,
    replay ? replay.noteEl : null,
    c.size ? h('p', { class: 'kbd-hint' }, 'Hover or tap a dot for details. With a keyboard: Tab to a group, then use the arrow keys.') : null,
    c.smallCrowd && c.size ? h('p', { class: 'notice small' }, 'Small crowd: treat these as a story, not a statistic.') : null,
    h('div', { class: 'attr' }, h('span', {}, `Trades from CoinGecko, balances read from Solana. ${fmtInt(c.trades)} trades in the window, ${fmtInt(c.sellsInWindow)} of them sells.`), cgLink()));
  if (c.size) requestAnimationFrame(() => apply({ intro, introDelay: 250 }));
  return out;
}

function tradeSection(r, tw = timeWords(r)) {
  const y = r.you;
  const sym = r.token.symbol || 'tokens';
  const sec = h('section', { class: 'card', 'aria-labelledby': 'tradeH' }, h('p', { class: 'kicker' }, 'Step by step'), h('h2', { id: 'tradeH', style: { 'margin-bottom': '16px' } }, r.wallet ? 'Your trade, step by step' : 'The minute'));
  if (!y) {
    sec.append(h('p', { class: 'muted' }, 'This view looks at a minute without a wallet. Paste a wallet on the home page to see your own trade.'));
    return sec;
  }
  const list = h('ol', { class: 'tsteps' });
  list.append(h('li', { class: 'buy' },
    h('span', { class: 'h' }, `Bought ${fmtTokens(r.buy.tokens)} ${sym} for ${fmtUsd(r.buy.usd)}`),
    h('span', { class: 'meta' }, timeEl(r.buy.t, { seconds: true }), r.buy.dex ? ` on ${dexName(r.buy.dex)}` : '', r.buy.minutesAfterLaunch != null && r.buy.minutesAfterLaunch >= 0 ? `, ${fmtDuration(r.buy.minutesAfterLaunch)} after ${r.buy.since || 'launch'}` : ''),
    r.buy.tx ? addrEl(r.buy.tx, { kind: 'tx', label: 'buy transaction' }) : null,
    y.buys > 1 ? h('span', { class: 'meta' }, `${y.buysAreLegs ? `CoinGecko counts ${plural(y.buys, 'buy trade', 'buy trades')} of ${sym} for this wallet (a swap routed through two pools counts twice)` : `This wallet has ${plural(y.buys, 'buy', 'buys')} of ${sym}${y.buysInWindowOnly ? ' in this window' : ''}`}; this page follows the bag bought in this window${y.tokIn > r.buy.tokens * 1.0001 ? `, ${fmtTokens(y.tokIn)} ${sym} for ${fmtUsd(y.usdIn)} in all` : ''}. Later buys are a new bag.`) : null));
  const sells = y.sells || [];
  if (sells.length) {
    const first = sells.slice(0, 4);
    const more = sells.slice(4);
    const ul = h('ul', { class: 'mini-list' }, ...first.map(sellRow));
    const li = h('li', { class: 'sell' }, h('span', { class: 'h' }, `Sold ${plural(sells.length, 'time', 'times')} until this bag was ${y.fate === 'sold_all' ? 'gone' : tw.saved ? 'as it was at the save' : 'as it is now'}`), h('span', { class: 'meta' }, 'Each sale, newest first (a sale can include tokens bought later):'), ul);
    if (more.length) {
      const b = h('button', { type: 'button', class: 'linkish' }, `Show all ${sells.length} sales`);
      b.addEventListener('click', () => { more.forEach(s => ul.append(sellRow(s))); b.remove(); });
      li.append(b);
    }
    list.append(li);
  }
  if (y.transfers && y.transfers.length) {
    list.append(h('li', {}, h('span', { class: 'h' }, 'Moved'), h('ul', { class: 'mini-list' }, ...y.transfers.map(t => h('li', {},
      h('span', { class: 'meta' }, timeEl(t.t), `: ${t.direction === 'out' ? 'sent' : 'received'} ${fmtTokens(t.amount)} ${sym} ${t.direction === 'out' ? 'to' : 'from'}`),
      addrEl(t.direction === 'out' ? t.to : t.from, { label: 'other wallet' }))))));
  }
  const nowLine = y.balance == null ? 'We could not read the balance on Solana.' : tw.saved ? `This wallet held ${fmtTokens(y.balance)} ${sym} on chain ${tw.when}.` : `This wallet holds ${fmtTokens(y.balance)} ${sym} on chain right now.`;
  list.append(h('li', { class: 'now' }, h('span', { class: 'h' }, tw.Now), h('span', { class: 'meta' }, nowLine),
    y.activeTrader ? h('span', { class: 'meta' }, `This wallet trades ${sym} a lot (${plural(y.trades, 'trade', 'trades')}), so we call it an active trader.`) : null,
    y.pnl ? h('span', { class: 'meta' }, `CoinGecko profit and loss over all its ${sym} trades (${plural(y.pnl.buyCount || 0, 'buy', 'buys')} and ${plural(y.pnl.sellCount || 0, 'sell', 'sells')}): ${unrealWords(y, tw)}.`) : null));
  sec.append(list, h('div', { class: 'attr' }, h('span', {}, 'Trades and profit and loss from CoinGecko.'), cgLink()));
  return sec;
  function sellRow(s) { return h('li', {}, h('span', { class: 'meta' }, timeEl(s.t), `: ${fmtTokens(s.tokens)} ${sym} for ${fmtUsd(s.usd)}`), addrEl(s.tx, { kind: 'tx', label: 'sell transaction' })); }
}

function methodSection(r, example) {
  const c = r.crowd;
  const dl = h('dl', {},
    // your local time first (as in the answer card), UTC in brackets unless the local time already is UTC
    h('dt', {}, 'Window'), h('dd', {}, new Date(r.window.from * 1000).getTimezoneOffset() === 0 && new Date(r.window.to * 1000).getTimezoneOffset() === 0
      ? `${fmtUtc(r.window.from, { seconds: true })} to ${fmtUtc(r.window.to, { seconds: true }).replace(/^.*?, \d{4}, /, '')}, ${r.window.seconds} seconds`
      : `${fmtLocal(r.window.from, { seconds: true, year: true })} to ${fmtLocal(r.window.to, { seconds: true }).replace(/^.*?, /, '')} ${zoneName(r.window.from)} (${fmtUtc(r.window.from, { seconds: true })} to ${fmtUtc(r.window.to, { seconds: true }).replace(/^.*?, \d{4}, /, '')}), ${r.window.seconds} seconds`),
    h('dt', {}, 'Crowd'), h('dd', {}, `${plural(c.size, 'wallet', 'wallets')} bought besides ${r.wallet ? 'you' : 'nobody else'}`.replace(' besides nobody else', '') + `. Followed ${fmtInt(c.followed)}${c.sampled ? ', a fixed random sample' : ''}: ${plural(c.people, 'person', 'people')} and ${plural(c.bots, 'bot-like wallet', 'bot-like wallets')}${c.routers ? ` (${c.routers} of them only passed the token through within seconds)` : ''}.`),
    h('dt', {}, 'Data as of'), h('dd', {}, timeEl(r.asOf), example ? ' (saved snapshot)' : ''),
    r.queue?.lastUpdatedAt ? h('dt', {}, 'Holder list') : null, r.queue?.lastUpdatedAt ? h('dd', {}, 'updated ', timeEl(Date.parse(r.queue.lastUpdatedAt) / 1000)) : null,
    r.usage ? h('dt', {}, 'This run used') : null, r.usage ? h('dd', {}, `${fmtInt(r.usage.cgCalls)} new CoinGecko calls (${fmtInt(r.usage.cached)} answered from cache), ${fmtInt(r.usage.heliusCalls)} Solana reads, ${fmtInt(r.usage.jupiterCalls || 0)} Jupiter quotes`) : null,
    h('dt', {}, 'Pools'), h('dd', {}, r.pools.length ? r.pools.filter(p => (p.quote === 'SOL' ? p.quoteBalance >= 0.00005 : p.quoteBalance >= 0.005)).map(p => `${p.name || p.dex}: ${p.quote === 'SOL' ? fmtSol(p.quoteBalance) : fmtUsd(p.quoteBalance)}`).join('; ') || 'no money left in its pools' : 'no SOL, USDC or USDT pool'));
  const rules = h('ul', {},
    h('li', {}, 'The bag is what a wallet bought in this window. It "sold everything" when its sales took at least 98% of that bag; a later buy counts as a new bag and is ignored. Every sale after the buy is credited to this bag first, before any tokens the wallet held from older buys or bought again later, so when a sale mixes them the figures are our count, not the only possible one.'),
    h('li', {}, '"Out after" runs from the wallet\'s own first buy in this window to the sale that closed its bag. Medians leave out sellers whose sales we saw only in part.'),
    h('li', {}, '"Came out ahead" means what it got back, plus what it still holds at a live sell quote (or, for the smaller bags beyond the 12 largest, an estimate marked as one), is more than it paid. A seller whose sales we saw only in part is put with "moved or unclear".'),
    h('li', {}, 'Bot-like wallets are counted apart from people: 60 or more trades in this token, more than 20 in their first 10 minutes, a sale of the token in the window before their first buy there (tokens held from before, traded both ways at once), or two or more buys and two or more sales inside the window or its first 2 minutes. So are wallets that only passed the token through: they bought and sold it in the same transaction (an arbitrage between two pools, or a swap routed through this token), or within seconds through a pool of another token, so their "paid" would count the same tokens twice.'),
    h('li', {}, 'Sell values come from Jupiter quotes: only real SOL and USDC in the pools can come out. Never from market cap. In the exit queue, what your bag gets after others sell is modelled on one pool curve fitted to live quotes past the holders ahead. When those quotes are too noisy to fit (selling more pays less), it comes from a rough model of the money in each pool and is marked as a rough estimate. It is never more than the real money left in the pools after them, and the pools are called empty for you only when they keep under 2 percent of that money.'),
    h('li', {}, 'Tokens held outside a wallet\'s main token account read as zero, so some "moved or unclear" wallets may still hold.'),
    ...(r.notes || []).map(n => h('li', {}, n)));
  return h('section', { class: 'card method', 'aria-labelledby': 'methodH' },
    h('p', { class: 'kicker' }, 'Method and limits'), h('h2', { id: 'methodH', style: { 'margin-bottom': '14px' } }, 'How we got these numbers'),
    dl, rules,
    h('div', { class: 'attr' }, h('span', {}, h('a', { href: '/how', 'data-nav': true }, 'How it works'), ' in plain words.'), cgLink()));
}

function crowdTable(r, tw = timeWords(r)) {
  const rows = r.crowd.wallets.slice();
  const leftLabel = tw.saved ? 'Left at the save' : 'Left now';
  const COLS = [
    ['address', 'Wallet', w => w.address, false],
    ['fate', 'What they did', w => ['ahead', 'loss', 'holding', 'neutral'].indexOf(groupOf(w)), false],
    ['usdIn', 'Paid', w => w.usdIn ?? -1, true],
    ['usdOut', 'Got back', w => w.usdOut ?? -1, true],
    ['left', leftLabel, w => (w.left > 0 ? w.sellNowUsd ?? 0 : 0), true],
    ['exit', 'Out after', w => (w.fate === 'sold_all' && w.minutesToExit != null ? w.minutesToExit : Infinity), true],
    ['trades', 'Trades', w => w.trades ?? 0, true],
  ];
  const sort = { key: 'fate', dir: 1 };
  const PAGE = 10;
  const tbody = h('tbody');
  const ths = COLS.map(([k, t, , num]) => {
    const b = h('button', { type: 'button' }, t, h('span', { class: 'ar', 'aria-hidden': 'true' }));
    const th = h('th', { scope: 'col', class: num ? 'num' : '' }, b);
    b.addEventListener('click', () => { if (sort.key === k) sort.dir *= -1; else { sort.key = k; sort.dir = num ? -1 : 1; } draw(); sel.value = sort.key; });
    return th;
  });
  const short = w => {
    const g = groupOf(w);
    const base = w.fate === 'sold_part' ? 'Sold part' : w.fate === 'unknown' ? (w.capped ? 'Too many trades to follow' : w.router ? 'Only passed it through' : 'Could not follow') : w.fate === 'moved' ? 'Moved or unclear' : w.fate === 'sold_all' && w.exitSeenPartly ? 'Sold, part of it unseen' : g === 'ahead' ? 'Came out ahead' : g === 'loss' ? 'Sold at a loss' : 'Still holding';
    return base + (w.botLike ? ' (bot)' : '');
  };
  const draw = () => {
    const col = COLS.find(cc => cc[0] === sort.key);
    rows.sort((a, b) => { const x = col[2](a), y = col[2](b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
    ths.forEach((th, i) => {
      const k = COLS[i][0];
      if (k === sort.key) { th.setAttribute('aria-sort', sort.dir > 0 ? 'ascending' : 'descending'); th.querySelector('.ar').textContent = sort.dir > 0 ? '↑' : '↓'; }
      else { th.removeAttribute('aria-sort'); th.querySelector('.ar').textContent = ''; }
    });
    // on a phone the cards past the first 10 wait behind "Show all" (styles.css .ct.paged)
    tbody.replaceChildren(...rows.map((w, i) => h('tr', { class: i >= PAGE ? 'more' : null },
      h('td', { class: 'w', 'data-label': 'Wallet' }, addrEl(w.address, { label: 'wallet address' })),
      h('td', { 'data-label': 'What they did' }, h('span', { class: 'fate-cell' }, h('i', { class: `sw ${groupOf(w)}${w.botLike ? ' sq' : ''}` }), short(w))),
      h('td', { class: 'num', 'data-label': 'Paid' }, paidGot(w)[0]),
      h('td', { class: 'num', 'data-label': 'Got back' }, (w.exitSeenPartly && w.fate === 'sold_all' ? 'at least ' : '') + paidGot(w)[1]),
      h('td', { class: 'num', 'data-label': leftLabel }, w.fate === 'unknown' ? 'unknown' : w.left > 0 ? fmtUsd(w.sellNowUsd) + (w.sellNowEstimate ? ' (est.)' : '') : 'nothing'),
      h('td', { class: 'num', 'data-label': 'Out after' }, w.fate === 'sold_all' && w.minutesToExit != null ? fmtShortDur(Math.max(0, w.minutesToExit) * 60) : w.fate === 'unknown' ? 'unknown' : 'not out'),
      h('td', { class: 'num', 'data-label': 'Trades' }, fmtInt(w.trades) + (w.capped ? '+' : '')))));
  };
  const sel = h('select', { 'aria-label': 'Sort the wallets by' }, ...COLS.map(([k, t]) => h('option', { value: k }, t)));
  sel.value = sort.key;
  sel.addEventListener('change', () => { const col = COLS.find(cc => cc[0] === sel.value); sort.key = sel.value; sort.dir = col[3] ? -1 : 1; draw(); });
  draw();
  const table = h('table', { class: 'ct' + (rows.length > PAGE ? ' paged' : ''), 'aria-labelledby': 'tblH' }, h('caption', { class: 'sr-only' }, 'Every followed wallet. Column headers sort the table.'), h('thead', {}, h('tr', {}, ...ths)), tbody);
  const showAll = h('button', { type: 'button', class: 'btn btn-line show-all', onclick: () => { table.classList.remove('paged'); showAll.remove(); } }, `Show all ${rows.length}`);
  const details = h('details', { class: 'tbl-details' },
    h('summary', {}, h('div', {}, h('p', { class: 'kicker' }, 'Every wallet'), h('h2', { id: 'tblH' }, `The crowd as a table (${rows.length})`)), h('span', { class: 'chev', 'aria-hidden': 'true' }, icon('down'))),
    h('div', { class: 'tbl-wrap' },
      h('div', { class: 'mobile-sort' }, h('span', {}, 'Sort by'), sel),
      table,
      rows.length > PAGE ? showAll : null,
      h('div', { class: 'attr' }, h('span', {}, `Wallets not followed (${r.crowd.notFollowed.length}) are left out of this table. Values in USD.`), cgLink())));
  return h('section', { class: 'card', 'aria-labelledby': 'tblH' }, details);
}

// Section: WHO BOUGHT THE TOP (a token's highest minute, opened as a crowd without a wallet)
async function renderTop(mint) {
  const v = newView();
  setTitle('Who bought the top');
  const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', placeholder: 'Paste a Solana token address', 'aria-label': 'Solana token address', 'aria-describedby': 'topErr', value: mint || '' });
  const err = h('p', { class: 'field-err', id: 'topErr', hidden: true });
  const form = h('form', { class: 'find', novalidate: true }, h('div', { class: 'field' }, input), h('button', { type: 'submit', class: 'btn btn-sun' }, 'Find the top', icon('arrow')));
  form.addEventListener('submit', e => {
    e.preventDefault();
    const val = input.value.trim();
    if (!isAddr(val)) { err.replaceChildren(icon('alert'), val ? 'That does not look like a Solana token address.' : 'Paste a token address first.'); err.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
    go(`/top?mint=${val}`);
  });
  input.addEventListener('input', () => { err.hidden = true; input.removeAttribute('aria-invalid'); });
  const body = h('div', { class: 'top-body' });
  app.replaceChildren(h('div', { class: 'wrap top-page' },
    h('div', { class: 'page-head rise' },
      h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' }, h('a', { href: '/', 'data-nav': true }, 'Home'), h('span', { 'aria-hidden': 'true' }, '/'), h('span', {}, 'Who bought the top')),
      h('p', { class: 'kicker' }, 'No wallet needed'),
      h('h1', {}, 'Who bought the top?'),
      h('p', { class: 'lede' }, 'Paste a Solana token. We find the minute it traded at its highest price, then show everyone who bought in that minute and what each one did next.')),
    h('div', { class: 'top-form' }, form, err),
    body));
  if (!mint) {
    // one click to try it: the tokens of the examples on the home page
    let list = [];
    try { ({ data: list } = await api('/api/examples')); } catch { list = []; }
    if (!alive(v)) return;
    const seen = new Set();
    const toks = (list || []).filter(e => e.mint && !seen.has(e.mint) && seen.add(e.mint));
    if (toks.length) body.replaceChildren(h('div', { class: 'top-try' }, h('p', { class: 'muted' }, 'Or try one of the tokens from the examples:'),
      h('div', { class: 'top-try-list' }, ...toks.map(e => h('a', { class: 'btn btn-line', href: `/top?mint=${e.mint}`, 'data-nav': true }, tokImg(e.image, e.symbol, 'tok-img sm'), `Who bought the top of ${e.symbol || 'this token'}`)))));
    return;
  }
  if (!isAddr(mint)) { body.replaceChildren(stateCard({ title: 'That is not a token address', body: 'A Solana token address is 32 to 44 letters and numbers.', kind: 'err' })); return; }
  body.replaceChildren(h('p', { class: 'load-note', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), 'Reading its price candles from CoinGecko...'), h('div', { class: 'sk', style: { height: '220px', 'border-radius': '20px' } }));
  let d;
  try { ({ data: d } = await api(`/api/token/${mint}/peak`)); } catch (e) {
    if (!alive(v)) return;
    // a refused lookup gets the same clock card and timed "Try again" as the picker
    if (e.status === 429 || e.code === 'rate') { body.replaceChildren(rateCard(e, () => renderTop(mint), linkBtn('/', 'See the examples', 'btn btn-sun'))); return; }
    body.replaceChildren(stateCard({ title: e.code === 'not_tracked' ? 'Token not tracked' : e.code === 'no_candles' ? 'No price history' : 'We could not find the top', body: e.message, kind: e.code === 'not_tracked' || e.code === 'no_candles' ? 'empty' : 'err', actions: [linkBtn('/', 'See the examples')] }));
    return;
  }
  if (!alive(v)) return;
  const sym = d.token.symbol || 'this token';
  setTitle(`Who bought the top of ${sym}`);
  const pk = d.peak;
  const open = (w, cls, text) => { const b = h('button', { type: 'button', class: cls }, text, icon('arrow')); b.addEventListener('click', () => go(resultPath(null, mint, pk.minute, w), { run: true })); return b; };
  // a price is its number with the unit beside it, never wrapped onto a line of its own
  const priceVal = x => { const t = fmtPrice(x); return t.endsWith(' USD') ? [h('span', { class: 'num' }, t.slice(0, -4)), h('small', {}, 'USD')] : [t]; };
  const tile = (label, val, ctx, cls = '') => h('div', { class: 'tile ' + cls }, h('span', { class: 'lbl' }, label), h('span', { class: 'val' }, ...val), ctx ? h('span', { class: 'ctx' }, ctx) : null);
  const drop = pk.multipleNow != null ? (1 - pk.multipleNow) * 100 : null;
  body.replaceChildren(h('section', { class: 'card answer top-card rise', 'aria-labelledby': 'topH' },
    h('div', { class: 'answer-grid' },
      h('div', { class: 'top-text' },
        h('div', { class: 'r-tok' }, tokImg(d.token.image, sym), h('div', { style: { 'min-width': '0' } }, h('h2', { id: 'topH' }, sym), h('div', { class: 'nm' }, d.token.name && d.token.name !== sym ? d.token.name : 'Solana token'))),
        h('p', { class: 'lead top-lead' }, `${sym} traded at its highest price in the minute of `, timeEl(pk.minute), '.', pk.multipleNow != null ? ` A 100 USD buy at that minute's close is worth about ${fmtUsd(100 * pk.multipleNow)} at today's price.` : ''),
        h('div', { class: 'actions' }, open(60, 'btn btn-sun', 'See who bought the top'), open(300, 'btn btn-line', 'Use the 5 minutes around it')),
        h('p', { class: 'small muted top-help' }, 'Running it reads live trades from CoinGecko and balances from Solana, and takes about a minute.')),
      h('div', { class: 'tiles price-tiles' },
        tile('Highest price', priceVal(pk.high), `Close of that minute: ${fmtPrice(pk.close)}.`),
        tile('Price today', priceVal(d.token.priceUsd), pk.multipleNow != null ? `${fmtMultiple(pk.multipleNow)} of that close${drop != null && drop > 0 ? `, down ${fmtPct(drop, { sign: false })}` : ''}.` : null, 'hl'))),
    h('div', { class: 'attr' }, h('span', {}, 'Candles of its most traded pool, searched back to ', timeEl(d.firstTradeHour), ' (up to 180 days), then the minutes of the highest hour. Address: '), addrEl(mint, { kind: 'token', label: 'token address' }), cgLink())));
}

// Section: HOW IT WORKS
function renderHow() {
  newView();
  setTitle('How it works');
  const ep = (path, doc) => h('p', {}, h('code', {}, path), ' ', h('a', { href: `https://docs.coingecko.com/reference/${doc}`, target: '_blank', rel: 'noopener' }, 'CoinGecko docs'));
  app.replaceChildren(h('div', { class: 'wrap how' },
    h('div', { class: 'page-head rise' }, h('p', { class: 'kicker' }, 'How it works'), h('h1', {}, 'Five steps from your wallet to your crowd'),
      h('p', { class: 'lede' }, 'Everything comes from public on-chain data. We read; we never move funds. The only transaction is an optional sell that you preview and sign in your own wallet.')),
    h('ol', { class: 'how-steps' },
      h('li', {}, h('div', {}, h('h3', {}, 'Find your buy'), h('p', {}, 'We list the tokens your wallet holds and has traded, then find each buy of the token you pick, walking back 30 days at a time for up to 180 days.'),
        ep('GET /onchain/wallets/{wallet}/balances', 'wallet-token-balances'), ep('GET /onchain/wallets/{wallet}/pnl', 'wallet-pnl'), ep('GET /onchain/networks/solana/wallets/{wallet}/trades?token=', 'wallet-trades'))),
      h('li', {}, h('div', {}, h('h3', {}, 'Find your crowd'), h('p', {}, 'We read every trade of the token in the minute of your buy (or 5 or 15 minutes around it). Every other wallet that bought then is your crowd.'),
        ep('GET /onchain/networks/solana/tokens/{mint}/trades/range', 'token-trades-contract-address-range'))),
      h('li', {}, h('div', {}, h('h3', {}, 'Follow each wallet'), h('p', {}, 'For each crowd wallet (a fixed random sample when the crowd is big) we read its later trades in the token and its balance on Solana, then decide: sold everything, sold part, still holding, or moved.'),
        ep('GET /onchain/networks/solana/wallets/{wallet}/trades?token=', 'wallet-trades'), h('p', {}, 'Balances: one Solana RPC call per 100 wallets, reading each wallet\'s main token account.'))),
      h('li', {}, h('div', {}, h('h3', {}, 'Price what a bag pays now'), h('p', {}, 'A bag is worth only what the pools can pay in real SOL or USDC. We ask Jupiter for a live sell quote; if it has no route, we estimate from the pool reserves and say so.'),
        ep('GET /onchain/networks/solana/tokens/{mint}?include=top_pools', 'token-data-contract-address'), ep('GET /onchain/networks/solana/pools/multi/{pools}?include_composition=true', 'pools-addresses'), ep('GET /onchain/networks/solana/tokens/{mint}/ohlcv/{timeframe}', 'token-ohlcv-token-address'))),
      h('li', {}, h('div', {}, h('h3', {}, 'Line up the exit queue'), h('p', {}, 'We take the top 40 holders, decide who is in profit (today\'s price above their average buy price), and quote what is left for your bag if they sell first.'),
        ep('GET /onchain/networks/solana/tokens/{mint}/top_holders?include_pnl_details=true', 'top-token-holders-token-address')))),
    h('h2', {}, 'Three more ways to look'),
    h('ul', { class: 'how-more' },
      h('li', {}, h('strong', {}, 'Replay the crowd. '), 'Press Replay under the crowd to watch it from the buy minute to now: each seller moves at the moment its last sale landed, next to the price line. It uses the result already on the page, no new data.'),
      h('li', {}, h('strong', {}, 'Check on your crowd. '), "Come back any time: we read every followed wallet's balance on Solana again (one call per 100 wallets) and tell you who kept their bag, who left and which sellers hold the token again. Crowds you open are listed under Your crowds on the home page, saved in your browser only."),
      h('li', {}, h('strong', {}, 'Who bought the top. '), 'No wallet needed: paste a token and we find the minute it traded at its highest price from CoinGecko candles (hour candles, then the minutes of the highest hour), then open everyone who bought in that minute.', ' ', h('a', { href: '/top', 'data-nav': true }, 'Try it'))),
    h('h2', {}, 'Words we use'),
    h('dl', { class: 'gloss' }, ...Object.entries({
      Pool: 'A pot of tokens and real money (SOL or USDC) that trades happen against. When you sell, your tokens go in and money comes out.',
      'Price impact': 'How much your own sale pushes the price down. Big sales in small pools move it a lot.',
      Slippage: 'The largest extra price drop you accept between the preview and the moment the trade lands.',
      'Holder in profit': "A top holder whose average buy price is below today's price.",
      'Bot-like': 'A wallet that trades this token far more often than a person would, or that only passed it through within seconds. Counted apart from people. The exact rule is under "How we got these numbers" on every result.',
      Median: 'The middle value: half did better, half did worse.',
      Bag: 'The tokens one wallet bought in this minute.',
      'Minute after launch': "How long after the token's first pool opened the buy happened.",
      Route: 'The path of pools Jupiter uses to turn your tokens into SOL.',
    }).map(([k, d]) => h('div', {}, h('dt', {}, k), h('dd', {}, d)))),
    h('h2', {}, 'Limits, said plainly'),
    h('ul', { class: 'muted' },
      h('li', {}, 'Big crowds are sampled at random with a fixed seed; the page always says how many we followed.'),
      h('li', {}, 'The holder list is CoinGecko beta data, top 40 only, updated about every 30 minutes.'),
      h('li', {}, 'Buys older than 180 days are not supported yet.'),
      h('li', {}, 'Sales are credited to the bag from your minute before any older tokens of the same wallet, so a sale that mixes them is split by our count.'),
      h('li', {}, 'The bot rule is a heuristic based on how often and how fast a wallet trades; a busy human can look like a bot.'),
      h('li', {}, 'Trades are credited to the wallet that signed them. Aggregators and smart wallets can make a bag look "moved".')),
    h('p', { class: 'attr' }, h('span', {}, 'Not financial advice.'), cgLink())));
}

function renderNotFound() {
  newView();
  setTitle('Not found');
  app.replaceChildren(h('div', { class: 'wrap', style: { 'padding-top': '40px' } }, h('h1', { class: 'sr-only' }, 'Page not found'), stateCard({ title: 'This page does not exist', body: 'The link may be old or mistyped.', kind: 'empty', actions: [linkBtn('/', 'Back to the start', 'btn btn-sun')] })));
}

route();
