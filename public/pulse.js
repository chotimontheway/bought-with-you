// "Check on your crowd": re-reads a saved crowd on Solana (balances now against the saved bags) and shows what
// changed, plus "Your crowds", the results this browser opened, kept in localStorage only, so a visitor who comes
// back next week finds them on the home page with one click to check.
import { h, icon, api, fmtUsd, fmtSol, fmtMultiple, fmtTokens, fmtDuration, fmtPct, fmtInt, plural, timeEl, addrEl, tokImg, cgLink, announce, routeNames } from './ui.js';

// Section: saved crowds (this browser only)
const KEY = 'bwy-crowds';
const MAX = 12;
export function savedCrowds() {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v.filter(x => x && typeof x.path === 'string' && x.path.startsWith('/r/') && typeof x.id === 'string') : [];
  } catch { return []; }
}
function writeCrowds(list) { try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); return true; } catch { return false; } }
export function saveCrowd(r, path) {
  const c = r.crowd || {};
  const entry = {
    id: r.id, path, symbol: r.token?.symbol || null, image: r.token?.image || null, wallet: r.wallet || null, mint: r.mint,
    minute: r.buy?.minute, asOf: r.asOf, openedAt: Math.floor(Date.now() / 1000),
    people: c.people ?? null, soldAll: c.soldAll ?? null, holding: (c.holding || 0) + (c.soldPart || 0), youFate: r.you?.fate ?? null,
  };
  return writeCrowds([entry, ...savedCrowds().filter(x => x.path !== path)]);
}
export function forgetCrowd(path) { writeCrowds(savedCrowds().filter(x => x.path !== path)); }

// the home page section; returns null when nothing is saved
export function yourCrowdsSection() {
  const list = savedCrowds();
  if (!list.length) return null;
  const ul = h('ul', { class: 'yc-list' });
  const sec = h('section', { class: 'wrap yc', 'aria-labelledby': 'ycH' },
    h('div', { class: 'sec-head' }, h('div', {},
      h('p', { class: 'kicker' }, 'Welcome back'),
      h('h2', { id: 'ycH' }, 'Your crowds'),
      h('p', {}, 'Crowds you opened before, saved in this browser only. Open one to see what those wallets did since, read live from Solana.'))),
    ul);
  const draw = () => {
    const now = savedCrowds();
    if (!now.length) { sec.remove(); announce('Your saved crowds are cleared.'); return; }
    ul.replaceChildren(...now.map(x => h('li', { class: 'yc-row' },
      tokImg(x.image, x.symbol),
      h('div', { class: 'yc-main' },
        h('div', { class: 'yc-sym' }, x.symbol || 'Token', x.wallet ? null : h('span', { class: 'badge yc-badge' }, 'No wallet')),
        h('div', { class: 'yc-facts' },
          x.minute ? h('span', {}, 'Bought ', timeEl(x.minute)) : null,
          x.people != null ? h('span', {}, `${fmtInt(x.soldAll)} of ${fmtInt(x.people)} people had sold everything`) : null,
          x.asOf ? h('span', {}, 'saved ', ago(x.asOf)) : null)),
      h('a', { class: 'btn btn-line btn-sm yc-go', href: x.path + (x.path.includes('?') ? '&' : '?') + 'check=1', 'data-nav': true, 'aria-label': `Open and check the ${x.symbol || 'token'} crowd` }, icon('pulse'), 'Check now'),
      h('button', { type: 'button', class: 'icon-btn yc-x', 'aria-label': `Forget the ${x.symbol || 'token'} crowd`, title: 'Forget', onclick: () => { forgetCrowd(x.path); draw(); } }, icon('close')))));
  };
  draw();
  return sec;
}
const ago = t => { const m = (Date.now() / 1000 - t) / 60; return m < 1 ? 'just now' : `${fmtDuration(m)} ago`; };

// Section: the check-in card on a result
const CHANGE_WORDS = {
  gone: (x, sym) => `Held ${fmtTokens(x.then)} ${sym}, holds none now: sold or moved it all`,
  part: (x, sym) => `Held ${fmtTokens(x.then)} ${sym}, holds ${fmtTokens(x.now)} now`,
  back: (x, sym) => `Had sold or moved its bag, holds ${fmtTokens(x.now)} ${sym} now`,
};
const BADGE = { gone: 'Left', part: 'Trimmed', back: 'Back in' };

export function pulseCard(r, { example = false, auto = false } = {}) {
  const sym = r.token?.symbol || 'tokens';
  const age = Date.now() / 1000 - (r.asOf || 0);
  const holdersThen = (r.crowd?.wallets || []).filter(w => (+w.left || 0) > 0 && !w.botLike).length;
  const body = h('div', { class: 'pulse-body', 'aria-live': 'polite' });
  const btn = h('button', { type: 'button', class: 'btn btn-sun' }, icon('pulse'), age > 600 ? 'Check on them now' : 'Check now');
  const intro = h('div', { class: 'pulse-intro' },
    h('div', {},
      h('p', { class: 'kicker' }, 'Check on your crowd'),
      h('h2', { id: 'pulseH' }, age > 600 ? `Saved ${fmtDuration(age / 60)} ago. What did they do since?` : 'Come back later and see what they did next'),
      h('p', { class: 'muted' }, `We read every followed wallet's ${sym} balance on Solana right now and compare it with this result: who kept their bag, who left, and which sellers hold ${sym} again. ${holdersThen ? `${plural(holdersThen, 'person was', 'people were')} still holding when it was saved.` : 'Nobody we followed was still holding when it was saved, so this mostly shows sellers who came back.'}`)),
    h('div', { class: 'pulse-cta' }, btn, h('span', { class: 'hint' }, example ? 'Works on this example too.' : 'Saved in this browser under Your crowds.')));
  const sec = h('section', { class: 'card pulse', 'aria-labelledby': 'pulseH' }, intro, body);
  const run = async () => {
    btn.disabled = true;
    body.replaceChildren(h('p', { class: 'load-note', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), `Reading ${plural(r.crowd?.wallets?.length || 0, 'wallet', 'wallets')} on Solana...`));
    try {
      const { data } = await api(`/api/analyze/${r.id}/pulse${example ? '?example=1' : ''}`);
      body.replaceChildren(pulseView(r, data, sym));
      btn.replaceChildren(icon('refresh'), 'Check again');
      announce(pulseSentence(data, sym));
    } catch (e) {
      body.replaceChildren(h('p', { class: 'field-err', role: 'alert' }, icon('alert'), e.message || 'The check did not finish. Please try again.'));
      // a refused check-in says how long to wait: the button stays locked until then
      const wait = e.body && +e.body.retryAfter > 0 ? +e.body.retryAfter : 0;
      if (wait) { setTimeout(() => { btn.disabled = false; }, wait * 1000); return; }
    }
    btn.disabled = false;
  };
  btn.addEventListener('click', run);
  if (auto) requestAnimationFrame(run);
  return sec;
}

// one sentence for screen readers and the summary line
export function pulseSentence(p, sym) {
  const parts = [];
  const n = p.holdersThen, { kept, part, gone } = p.people;
  if (!n) parts.push('Nobody we followed was still holding at the save.');
  // "Both people" for two, "All N people" from three on
  else if (kept === n) parts.push(n === 1 ? 'The 1 person still holding at the save kept the bag.' : `${n === 2 ? 'Both' : `All ${n}`} people still holding at the save kept their bag.`);
  else if (gone === n) parts.push(n === 1 ? 'The 1 person still holding at the save holds none now.' : `${n === 2 ? 'Both' : `All ${n}`} people still holding at the save hold none now.`);
  else {
    const bits = [kept ? `${kept} kept the bag` : '', part ? `${part} sold or moved part` : '', gone ? `${gone} ${gone === 1 ? 'holds' : 'hold'} none now` : ''].filter(Boolean);
    const unread = n - kept - part - gone;
    if (unread > 0) bits.push(`${unread} could not be read`);
    parts.push(`Of the ${plural(n, 'person', 'people')} still holding at the save, ${bits.length > 1 ? bits.slice(0, -1).join(', ') + ' and ' + bits[bits.length - 1] : bits[0]}.`);
  }
  if (p.people.back) parts.push(`${plural(p.people.back, 'person who had sold or moved the bag holds', 'people who had sold or moved the bag hold')} ${sym} again.`);
  const ch = p.price?.changeSinceSaved;
  if (ch != null) parts.push(Math.abs(ch - 1) < 0.01 ? 'The price is about where it was.' : `The price is ${ch > 1 ? 'up' : 'down'} ${fmtPct(Math.abs(ch - 1) * 100, { sign: false })} since then.`);
  return parts.join(' ');
}

function pulseView(r, p, sym) {
  const tile = (label, val, ctx, cls = '') => h('div', { class: 'tile ' + cls }, h('span', { class: 'lbl' }, label), h('span', { class: 'val' }, val), ctx ? h('span', { class: 'ctx' }, ctx) : null);
  const ch = p.price?.changeSinceSaved;
  const tiles = [
    tile('Kept their bag', p.holdersThen ? `${p.people.kept} of ${p.holdersThen}` : 'none held', p.holdersThen ? `People still holding at the save who hold at least 98% of that bag now.${p.people.part ? ` ${plural(p.people.part, 'more sold or moved', 'more sold or moved')} part.` : ''}` : 'Nobody we followed was still holding at the save.'),
    tile('Hold none now', String(p.people.gone), p.holdersThen ? 'Holders at the save whose balance is now under 2% of the bag: sold or moved.' : 'Only counts wallets that were holding at the save.'),
    tile('Back in', String(p.people.back), `People who had sold or moved their bag and hold ${sym} now (a later buy or a transfer in).`),
    tile('Price since the save', ch != null ? fmtMultiple(ch) : 'unknown', ch != null ? `${ch >= 1 ? 'Up' : 'Down'} ${fmtPct(Math.abs(ch - 1) * 100, { sign: false })}. ${p.price.multipleOfBuy != null ? `Now ${fmtMultiple(p.price.multipleOfBuy)} ${r.wallet ? 'your buy price' : 'the price that minute'}.` : ''}` : 'CoinGecko did not give a price just now.', 'hl'),
  ];
  const out = [h('p', { class: 'pulse-since' }, 'Since ', timeEl(p.savedAt), ` (${fmtDuration((p.checkedAt - p.savedAt) / 60)} ago), checked `, timeEl(p.checkedAt), '.'),
    h('p', { class: 'pulse-lead' }, pulseSentence(p, sym)),
    h('div', { class: 'tiles pulse-tiles' }, ...tiles)];
  if (p.you) {
    const y = p.you;
    const words = { same: 'unchanged', less: 'lower', more: 'higher', gone: 'down to zero', none: 'still zero', unknown: 'unknown' }[y.change] || 'unknown';
    const parts = [h('b', {}, 'Your wallet: '), y.now != null ? `holds ${fmtTokens(y.now)} ${sym} now` : 'balance could not be read', y.then != null ? `, ${words} since the save (${fmtTokens(y.then)} then).` : '.'];
    if (y.sellNow) parts.push(` Sells now for about ${y.sellNow.usd != null ? fmtUsd(y.sellNow.usd) : fmtSol(y.sellNow.sol)} (${fmtSol(y.sellNow.sol)}, live Jupiter quote${y.sellNow.route?.length ? ` through ${routeNames(y.sellNow.route)}` : ''}).`);
    out.push(h('p', { class: 'pulse-you' }, ...parts));
  }
  const changed = p.changed || [];
  const people = changed.filter(x => !x.botLike), bots = changed.filter(x => x.botLike);
  if (people.length) {
    const first = people.slice(0, 8);
    const ul = h('ul', { class: 'pulse-list' }, ...first.map(x => row(x, sym)));
    out.push(h('h3', { class: 'pulse-h3' }, `What changed (${people.length})`), ul);
    if (people.length > first.length) {
      const more = h('button', { type: 'button', class: 'linkish' }, `Show all ${people.length}`);
      more.addEventListener('click', () => { people.slice(first.length).forEach(x => ul.append(row(x, sym))); more.remove(); });
      out.push(more);
    }
  } else out.push(h('p', { class: 'notice small' }, p.holdersThen ? 'No person in this crowd changed their bag since the save.' : `No seller in this crowd holds ${sym} again.`));
  if (bots.length) out.push(h('p', { class: 'small muted' }, `${plural(bots.length, 'bot-like wallet', 'bot-like wallets')} also changed; ${bots.length === 1 ? 'it is' : 'they are'} left out above.`));
  for (const n of p.notes || []) out.push(h('p', { class: 'small muted' }, n));
  out.push(h('div', { class: 'attr' }, h('span', {}, 'Balances read just now from Solana (each wallet\'s main token account). Price from CoinGecko. A wallet can hold tokens in other accounts we do not read.'), cgLink()));
  return h('div', { class: 'pulse-result rise' }, ...out);
}
function row(x, sym) {
  return h('li', { class: 'pulse-row' },
    h('span', { class: `badge pulse-${x.change}` }, BADGE[x.change]),
    h('span', { class: 'pulse-words' }, CHANGE_WORDS[x.change](x, sym)),
    addrEl(x.address, { label: 'wallet address' }));
}
