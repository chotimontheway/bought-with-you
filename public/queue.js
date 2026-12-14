// The Exit Queue: the top holders lined up ahead of you (as if they sold first), your place in line, and how
// much of the real money in the pools is left for your bag. Numbers come from Jupiter quotes on the server.
import { h, icon, fmtUsd, fmtSol, fmtTokens, fmtPct, fmtPrice, plural, showTip, hideTip, tipAt, timeEl, cgLink, term, addrEl } from './ui.js';

export const SCENARIO_KEYS = ['profit', 'bigger', 'first'];
// the scenario the queue opens on: holders in profit, but every bigger holder when nobody is in profit (an
// empty line tells nothing)
export function defaultScenario(q) {
  const sc = k => (q && q.scenarios ? q.scenarios.find(x => x.key === k) : null);
  const p = sc('profit'), b = sc('bigger');
  return p && !p.aheadCount && b && b.aheadCount ? 'bigger' : 'profit';
}
const est = x => (x && x.estimate ? ' (rough estimate)' : '');
// width of the faded edge of the line, in px (styles.css .q-line.over)
const FADE = 40;

// The bag's value at today's price is labelled as such: the sell figures are Jupiter quotes and differ from it.
// When the bag from that minute is gone but the wallet still holds the token, the line uses what it holds now.
// tw: timeWords of the result (ui.js). An example or a saved result says what the wallet held at the save.
export function otherBuysWords(q, sym, tw = null) {
  if (!q.you || !q.you.otherBuys) return '';
  const held = `${fmtTokens(q.you.amount)} ${sym}`;
  if (tw && tw.saved) return q.you.bagFate === 'sold_all' ? `You sold the bag from that minute, but this wallet still held ${held} from other buys at the save. ` : q.you.bagFate === 'holding' || q.you.bagFate === 'sold_part' ? `This wallet held ${held} at the save, more than the bag from that minute (it bought more later), and the line uses all of it. ` : `This wallet held ${held} at the save. `;
  return q.you.bagFate === 'sold_all' ? `You sold the bag from that minute, but this wallet still holds ${held} from other buys. ` : q.you.bagFate === 'holding' || q.you.bagFate === 'sold_part' ? `This wallet holds ${held} now, more than the bag from that minute (it bought more later), and the line uses all of it. ` : `This wallet holds ${held} now. `;
}
export function scenarioSentence(q, sc, sym, tw = null) {
  const saved = !!(tw && tw.saved);
  const pre = otherBuysWords(q, sym, tw);
  if (sc.you.unknown) return saved ? `${pre}We could not get a sell quote ${tw.when}, so this line has no numbers.` : `${pre}We could not get a sell quote right now, so this line has no numbers. Try again in a minute.`;
  if (sc.you.noMoney) return saved ? `There was no money left in any pool for this token ${tw.when}. It could not be sold for anything.` : 'There is no money left in any pool for this token. Right now it cannot be sold for anything.';
  // the server's sentence says "today's price" and "right now": a saved result says its own time instead
  if (sc.key === 'profit' && q.sentence && !sc.you.estimate && !saved) return q.sentence;
  return pre + scenarioCore(q, sc, sym, !!pre, tw);
}
// A live quote can come in at or above the bag's value at CoinGecko's last price (the two are read at different
// moments). Then the sentence says "about the same as today's price" instead of putting a lower spot value in
// front of a higher sale, which would read as if selling paid more than the bag is worth.
export function quoteAboveSpot(q, usd) {
  return usd != null && q.you && q.you.valueUsd > 0 && usd >= q.you.valueUsd;
}
const priceWords = tw => (tw && tw.saved ? 'the price at the save' : "today's price");
const aboveWords = (q, tw) => `, about the same as its value at ${priceWords(tw)} (${fmtUsd(q.you.valueUsd)}; the price moved a little between that read and the ${tw && tw.saved ? 'quote' : 'live quote'})`;
function scenarioCore(q, sc, sym, other, tw = null) {
  const spot = `${fmtUsd(q.you.valueUsd)} at ${priceWords(tw)}`;
  const hyp = q.you.hypothetical;
  // "at most about" when the share after others is only an upper bound (Jupiter's routes drained past them)
  const got = fmtUsd(sc.you.usd) + est(sc.you);
  const about = sc.you.atMost ? 'at most about' : 'about';
  const bag = other ? 'those tokens' : `your bag of ${sym}`, bagShort = other ? 'those tokens' : 'your bag', verbS = other ? 'sell' : 'sells';
  const above = quoteAboveSpot(q, sc.you.usd);
  // "your bag (spot) sells for about X", or "your bag sells for about X, about the same as ..."
  const sells = b => (above ? `${b} ${verbS} for ${about} ${got}${aboveWords(q, tw)}` : `${b} (${spot}) ${verbS} for ${about} ${got}`);
  const kept = above ? 'Had you kept it' : `Had you kept it (${spot})`;
  const would = above ? `it would sell for ${about} ${got}${aboveWords(q, tw)}` : `it would sell for ${about} ${got}`;
  if (sc.key === 'first') return hyp ? `You sold this bag. ${kept} and sold first, ${would}.` : `If you sell first, ${sells(bag)}.`;
  if (!sc.aheadCount) {
    if (sc.key === 'profit') return hyp ? `You sold this bag. Had you kept it (${spot}), no holder in the top 40 would be ahead of you in profit.` : `${tw && tw.saved ? 'No holder in the top 40 was in profit at the save.' : 'No holder in the top 40 is in profit right now.'} If you sell first, ${sells(bagShort)}.`;
    return `No holder in the top 40 holds more than you, so nobody bigger is ahead. ${sells(other ? 'Those tokens' : 'Your bag')}.`;
  }
  const who = sc.key === 'profit' ? (sc.aheadCount === 1 ? 'the 1 holder in profit' : `the ${plural(sc.aheadCount, 'holder', 'holders')} in profit`) : (sc.aheadCount === 1 ? 'the 1 bigger holder' : `all ${plural(sc.aheadCount, 'bigger holder', 'bigger holders')}`);
  const verb = sc.aheadCount === 1 ? 'sells' : 'sell';
  if (sc.you.emptyAfter) return sc.you.usd > 0.005 ? `If ${who} ${verb} first, the pools are almost empty for you: ${bag} (${spot}) ${verbS} for ${about} ${got}.` : `If ${who} ${verb} first, the pools are empty for you.`;
  return hyp ? `You sold this bag. ${kept} and ${who} sold first, ${would}.` : `If ${who} ${verb} first, ${sells(bag)}.`;
}

function holderTip(hd, sym, ahead, pinned) {
  const rows = [h('strong', {}, `${fmtTokens(hd.amount)} ${sym}`), addrEl(hd.address, { label: 'holder address' })];
  rows.push(h('span', { class: 'row' }, `Number ${hd.rank} of the top holders, worth about ${fmtUsd(hd.valueUsd)}.`));
  if (hd.costKnown) rows.push(h('span', { class: 'row' }, `Average buy price ${fmtPrice(hd.averageBuyPriceUsd)}: ${hd.inProfit ? `in profit by ${fmtPct(Math.abs(hd.profitPct), { sign: false })}` : `at a loss of ${fmtPct(Math.abs(hd.profitPct), { sign: false })}`}.`));
  else rows.push(h('span', { class: 'row' }, 'Cost unknown: CoinGecko has no buy price for this holder (tokens received, not bought).'));
  if (ahead) rows.push(h('span', { class: 'row' }, 'Ahead of you in this scenario.'));
  if (!pinned) rows.push(h('span', { class: 'row tip-hint' }, 'Click or tap the circle to keep this open and copy the address.'));
  return rows;
}

// A clicked holder keeps its tooltip open (pinned) so the address can be copied or opened on Solscan; it closes
// on a click elsewhere, on Escape, or on a second click of the same holder. One listener for the whole page.
let pinned = null;
const tipBox = () => document.getElementById('tip');
const isPinned = b => pinned === b && b.isConnected && tipBox() && !tipBox().hidden;
function unpin() { if (!pinned) return; const p = pinned; pinned = null; p.classList.remove('hot'); hideTip(p); }
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', e => { if (pinned && !pinned.contains(e.target) && !(tipBox() && tipBox().contains(e.target))) unpin(); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') unpin(); });
}
// Percent tags only at the front of the line and on the extremes (the tooltip gives every holder's figure)
export function tagIndexes(items, front = 3) {
  const keep = new Set();
  const tagged = items.map((o, i) => ({ o, i })).filter(({ o }) => o.tagged);
  tagged.slice(0, front).forEach(({ i }) => keep.add(i));
  const known = tagged.filter(({ o }) => o.pct != null && isFinite(o.pct));
  if (known.length) {
    keep.add(known.reduce((a, b) => (b.o.pct > a.o.pct ? b : a)).i);
    keep.add(known.reduce((a, b) => (b.o.pct < a.o.pct ? b : a)).i);
  }
  return keep;
}

export function renderQueue(host, r, { scenario = 'profit', onScenario, tw = null } = {}) {
  const saved = !!(tw && tw.saved);
  const q = r.queue;
  const sym = r.token.symbol || 'this token';
  host.replaceChildren();
  if (!q) {
    host.append(h('p', { class: 'notice' }, r.queueHidden || 'The exit queue could not be built for this token.'));
    return;
  }
  const line = q.holders.filter(x => !x.excluded);
  const sc = q.scenarios.find(x => x.key === scenario) || q.scenarios[0] || null;

  // scenario chips
  if (sc) {
    const chips = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': 'Who sells first' });
    for (const x of q.scenarios) {
      const inp = h('input', { type: 'radio', name: 'scenario', value: x.key, checked: x.key === sc.key });
      inp.addEventListener('change', () => onScenario && onScenario(x.key));
      chips.append(h('label', { class: 'chip' }, inp, h('span', {}, x.label)));
    }
    host.append(chips);
    host.append(h('p', { class: 'q-sentence', 'aria-live': 'polite' }, scenarioSentence(q, sc, sym, tw)));
  } else {
    host.append(h('p', { class: 'q-sentence' }, `${plural(q.counts.inProfit, 'holder', 'holders')} in the top 40 ${saved ? (q.counts.inProfit === 1 ? 'was' : 'were') : q.counts.inProfit === 1 ? 'is' : 'are'} in profit ${saved ? 'at the save' : 'right now'}.`));
    host.append(h('p', { class: 'muted' }, r.wallet ? (saved ? 'This wallet held none of this bag at the save, so there is nothing of yours to put in the line.' : 'This wallet holds none of this bag now, so there is nothing of yours to put in the line.') : 'This view has no wallet, so there is no bag of yours to put in the line.'));
  }

  // the line
  const ahead = sc ? sc.aheadAddresses : [];
  const aheadSet = new Set(ahead);
  const byAddr = new Map(line.map(x => [x.address, x]));
  // with no bag of yours there is no "ahead" or "behind": the biggest holders, coloured by profit
  const profitCls = x => (!x.costKnown ? 'unknown' : x.inProfit ? 'ahead' : 'rest');
  const order = sc ? [
    ...ahead.map(a => byAddr.get(a)).filter(Boolean).map(x => ({ x, cls: x.costKnown ? 'ahead' : 'unknown', ahead: true })),
    ...(q.you ? [{ you: true }] : []),
    ...line.filter(x => !aheadSet.has(x.address)).sort((a, b) => b.amount - a.amount).map(x => ({ x, cls: 'rest', ahead: false })),
  ] : line.slice().sort((a, b) => b.amount - a.amount).map(x => ({ x, cls: profitCls(x), ahead: false, plain: true }));
  const maxAmt = Math.max(1e-12, ...line.map(x => x.amount), q.you ? q.you.amount : 0);
  const dia = a => Math.round(12 + 30 * Math.sqrt(Math.max(0, a) / maxAmt));
  const lineEl = h('div', { class: 'q-line', role: 'group', 'aria-label': sc ? `The line: ${order.length} holders${q.you ? ' including you' : ''}, front of the line first. Use the arrow keys to move along it.` : `The ${order.length} biggest holders, biggest first. Use the arrow keys to move along them.` });
  const toks = [];
  const showTag = tagIndexes(order.map(o => (o.you ? {} : { tagged: !!(o.ahead || o.plain), pct: o.x.costKnown ? o.x.profitPct : null })));
  order.forEach((o, i) => {
    let b;
    if (o.you) {
      const dd = dia(q.you.amount);
      b = h('button', { type: 'button', class: 'q-tok you', tabindex: '-1', 'aria-label': `You, number ${sc.place} in line, ${fmtTokens(q.you.amount)} ${sym}, worth about ${fmtUsd(q.you.valueUsd)}` },
        h('span', { class: 'q-you-label' }, `You are number ${sc.place} in line`),
        h('span', { class: 'q-you-stem', 'aria-hidden': 'true' }),
        h('span', { class: 'c', style: { width: dd + 'px', height: dd + 'px' } }),
        h('span', { class: 'tag' }, 'You'));
      b._tip = () => [h('strong', {}, q.you.hypothetical ? 'Your bag, had you kept it' : 'Your bag'), h('span', { class: 'row' }, `${fmtTokens(q.you.amount)} ${sym}, worth about ${fmtUsd(q.you.valueUsd)} at ${priceWords(tw)}. Number ${sc.place} in line.`)];
    } else {
      const x = o.x, dd = dia(x.amount);
      const tag = (o.ahead || o.plain) && showTag.has(i) ? (x.costKnown ? fmtPct(x.profitPct) : 'cost unknown') : '';
      const where = o.plain ? (!x.costKnown ? 'Cost unknown' : x.inProfit ? 'In profit' : 'At a loss') : o.ahead ? 'Ahead of you' : 'Behind you';
      b = h('button', { type: 'button', class: `q-tok ${o.cls}`, tabindex: '-1', 'aria-label': `${where}: holder number ${x.rank}, ${fmtTokens(x.amount)} ${sym}, worth about ${fmtUsd(x.valueUsd)}${x.costKnown ? `, ${x.inProfit ? 'in profit' : 'at a loss'} ${fmtPct(x.profitPct)}` : ', cost unknown'}` },
        h('span', { class: 'c', style: { width: dd + 'px', height: dd + 'px' } }),
        h('span', { class: 'tag' }, tag));
      b._tip = pin => holderTip(x, sym, o.ahead, pin);
    }
    const open = () => { if (pinned && isPinned(pinned)) return; pinned = null; b.classList.add('hot'); tipAt(b.querySelector('.c'), b._tip(false), { owner: b }); };
    const close = () => { if (isPinned(b)) return; b.classList.remove('hot'); hideTip(b); };
    b.addEventListener('mouseenter', open);
    b.addEventListener('mouseleave', close);
    b.addEventListener('focus', open);
    b.addEventListener('blur', close);
    b.addEventListener('click', () => {
      if (isPinned(b)) { unpin(); return; }
      if (pinned) unpin();
      pinned = b; b.classList.add('hot');
      tipAt(b.querySelector('.c'), b._tip(true), { owner: b, pin: true });
    });
    b.addEventListener('keydown', e => {
      let j = toks.indexOf(b);
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j++; else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j--;
      else if (e.key === 'Home') j = 0; else if (e.key === 'End') j = toks.length - 1; else if (e.key === 'Escape') { unpin(); hideTip(b); return; } else return;
      e.preventDefault();
      j = Math.max(0, Math.min(toks.length - 1, j));
      toks.forEach(t => t.setAttribute('tabindex', '-1'));
      toks[j].setAttribute('tabindex', '0');
      toks[j].focus();
    });
    toks.push(b);
    lineEl.append(b);
  });
  const youIdx = order.findIndex(o => o.you);
  if (toks.length) toks[Math.max(0, youIdx)].setAttribute('tabindex', '0');
  const hint = h('p', { class: 'q-hint' }, icon('swipe'), sc ? 'Scroll the line sideways to see everyone.' : 'Scroll sideways to see every holder.');
  // previous and next buttons (wide screens; phones swipe), one view at a time, starting on a whole token
  const step = dir => {
    const viewW = lineEl.clientWidth - 2 * FADE;
    const target = lineEl.scrollLeft + dir * Math.max(80, viewW * 0.8);
    const t = dir > 0 ? toks.find(k => k.offsetLeft - FADE >= target - 1) : [...toks].reverse().find(k => k.offsetLeft - FADE <= target + 1);
    lineEl.scrollTo({ left: t ? Math.max(0, t.offsetLeft - FADE) : dir > 0 ? lineEl.scrollWidth : 0, behavior: 'smooth' });
  };
  const prev = h('button', { type: 'button', class: 'icon-btn q-nav-b prev', 'aria-label': sc ? 'Earlier in the line' : 'Bigger holders', onclick: () => step(-1) }, icon('arrow'));
  const next = h('button', { type: 'button', class: 'icon-btn q-nav-b', 'aria-label': sc ? 'Later in the line' : 'Smaller holders', onclick: () => step(1) }, icon('arrow'));
  const nav = h('div', { class: 'q-nav' }, hint, h('span', { class: 'q-nav-btns' }, prev, next));
  host.append(h('div', { class: 'q-line-wrap' }, lineEl), nav);
  // the legend names only the kinds of token drawn in this line
  const drawn = new Set(order.filter(o => !o.you).map(o => o.cls));
  const tagNote = 'Percent tags mark the front and the extremes; every holder\'s figure is in its tooltip.';
  const legend = sc
    ? h('div', { class: 'legend', 'aria-label': 'Legend for the line' },
      drawn.has('ahead') ? h('span', { class: 'lg' }, h('i', { class: 'sw ink' }), sc.key === 'bigger' ? 'Ahead of you, cost known (% is their gain or loss so far)' : 'Ahead of you, in profit (+% is their gain so far)') : null,
      drawn.has('unknown') ? h('span', { class: 'lg' }, h('i', { class: 'sw grey' }), 'Ahead of you, cost unknown') : null,
      drawn.has('rest') ? h('span', { class: 'lg' }, h('i', { class: 'sw ring' }), 'Behind you') : null,
      q.you ? h('span', { class: 'lg' }, h('i', { class: 'sw you' }), 'You') : null,
      h('span', { class: 'lg muted' }, `Size shows the bag. The front of the line, who sells first, is on the left.${sc.aheadCount > 3 ? ` ${tagNote}` : ''}`))
    : h('div', { class: 'legend', 'aria-label': 'Legend for the holders' },
      drawn.has('ahead') ? h('span', { class: 'lg' }, h('i', { class: 'sw ink' }), 'In profit (+% is their gain so far)') : null,
      drawn.has('rest') ? h('span', { class: 'lg' }, h('i', { class: 'sw ring' }), 'At a loss') : null,
      drawn.has('unknown') ? h('span', { class: 'lg' }, h('i', { class: 'sw grey' }), 'Cost unknown') : null,
      h('span', { class: 'lg muted' }, `Size shows the bag. The biggest holder is on the left. ${tagNote}`));
  host.append(legend);
  // the "You are number N in line" label stays inside the clear part of the line and inside the card's content
  // box (the line reaches into the card's padding): centred on You, else moved just enough to stay inside
  const youLabel = youIdx >= 0 ? toks[youIdx].querySelector('.q-you-label') : null;
  const wrapEl = () => lineEl.parentElement;
  const placeYou = (atStart, atEnd) => {
    if (!youLabel) return;
    const you = toks[youIdx];
    const youLeft = you.offsetLeft - lineEl.scrollLeft;
    const mid = youLeft + you.offsetWidth / 2;
    const w = youLabel.offsetWidth;
    // the card padding the line reaches into (its negative margin)
    const pad = Math.max(0, -parseFloat(getComputedStyle(wrapEl()).marginLeft) || 0);
    const lo = Math.max(atStart ? 0 : FADE, pad), hi = lineEl.clientWidth - Math.max(atEnd ? 0 : FADE, pad);
    const left = Math.max(lo, Math.min(hi - w, mid - w / 2));
    youLabel.classList.remove('start', 'end');
    youLabel.style.left = `${Math.round(left - youLeft)}px`;
    youLabel.style.transform = 'none';
  };
  // fade the edges that have more to scroll to
  const edges = () => {
    const over = lineEl.scrollWidth > lineEl.clientWidth + 4;
    const atStart = lineEl.scrollLeft <= 2, atEnd = lineEl.scrollLeft + lineEl.clientWidth >= lineEl.scrollWidth - 2;
    lineEl.classList.toggle('over', over);
    lineEl.classList.toggle('at-start', atStart);
    lineEl.classList.toggle('at-end', atEnd);
    nav.classList.toggle('on', over);
    prev.disabled = !over || atStart; next.disabled = !over || atEnd;
    placeYou(atStart, atEnd);
    return over;
  };
  lineEl.addEventListener('scroll', edges, { passive: true });
  requestAnimationFrame(() => {
    const over = edges();
    hint.classList.toggle('on', over);
    if (over && youIdx > 0) {
      // put You near the middle, starting the view on a whole token just past the faded edge
      const you = toks[youIdx];
      const want = Math.max(0, you.offsetLeft + you.offsetWidth / 2 - lineEl.clientWidth / 2);
      const first = toks.find(t => t.offsetLeft - FADE >= want) || you;
      let left = Math.max(0, first.offsetLeft - FADE);
      // and never with You under the right fade
      const youRight = you.offsetLeft + you.offsetWidth;
      if (youRight > left + lineEl.clientWidth - FADE) left = youRight - lineEl.clientWidth + FADE;
      lineEl.scrollLeft = left;
      edges();
    }
  });

  // the pool tank
  if (sc) {
    const pm = q.poolMoney;
    const total = pm.usd || 0;
    const aheadUsd = sc.ahead?.usd || 0, youUsd = Math.max(0, sc.you.usd || 0);
    const left = Math.max(0, total - aheadUsd - youUsd);
    const money = pm.usdStable > 0 && pm.sol > 0 ? `${fmtSol(pm.sol)} and ${fmtUsd(pm.usdStable)} in stablecoins (about ${fmtUsd(total)})` : pm.sol > 0 ? `${fmtSol(pm.sol)} (about ${fmtUsd(total)})` : fmtUsd(pm.usdStable);
    const tank = h('div', { class: 'tank' },
      h('div', { class: 'tank-h' }, h('span', {}, h('strong', {}, 'The ', term('pools', 'pool'), ' hold '), money, ' of real money. That is all that can ever come out.')));
    if (total > 0) {
      const bar = h('div', { class: 'tank-bar', role: 'img', 'aria-label': `Pool money: ahead of you take about ${fmtUsd(aheadUsd)}, you get about ${fmtUsd(youUsd)}, about ${fmtUsd(left)} stays in the pools.` });
      const seg = (cls, v) => { if (v > 0) bar.append(h('span', { class: cls, style: { 'flex-grow': String(v), 'flex-basis': '0' } })); };
      seg('t-ahead', aheadUsd); seg('t-you', youUsd); seg('t-left', left);
      tank.append(bar, h('div', { class: 'tank-legend' },
        aheadUsd > 0 ? h('span', { class: 'lg' }, h('i', { class: 'sw ink' }), 'They take about ', h('b', {}, fmtUsd(aheadUsd))) : null,
        h('span', { class: 'lg' }, h('i', { class: 'sw t-you' }), sc.you.atMost ? 'You get at most about ' : 'You get about ', h('b', {}, fmtUsd(youUsd))),
        h('span', { class: 'lg' }, h('i', { class: 'sw t-left' }), 'Stays in the pools about ', h('b', {}, fmtUsd(left)))));
    } else tank.append(h('p', { class: 'notice' }, 'There is no money left in the pools for this token.'));
    host.append(tank);

    const alone = q.you.sellAlone;
    const aloneKnown = alone && !alone.unknown && alone.sol != null;
    const aloneTile = h('div', { class: 'tile' + (sc.aheadCount ? '' : ' hl') }, h('span', { class: 'lbl' }, saved ? (sc.aheadCount ? 'Sell alone, at the save' : sc.key === 'first' ? 'You sell first, at the save' : 'Sell at the save, nobody ahead') : sc.aheadCount ? 'Sell alone now' : sc.key === 'first' ? 'You sell first, now' : 'Sell now, nobody ahead'), h('span', { class: 'val' }, aloneKnown ? fmtSol(alone.sol, { bare: true }) : 'unknown', aloneKnown ? h('small', {}, 'SOL') : null), h('span', { class: 'ctx' }, aloneKnown ? `About ${fmtUsd(alone.usd)}${est(alone)}${alone.priceImpactPct ? `, price impact ${fmtPct(alone.priceImpactPct, { sign: false })}` : ''}` : (saved ? 'We could not get a quote at the save.' : 'We could not get a quote right now.')));
    // with nobody ahead both numbers are the same sale, so one tile says it
    host.append(h('div', { class: 'q-tiles' + (sc.aheadCount ? '' : ' one') }, aloneTile,
      sc.aheadCount ? h('div', { class: 'tile hl' }, h('span', { class: 'lbl' }, 'After them'), h('span', { class: 'val' }, sc.you.unknown ? 'unknown' : fmtSol(sc.you.sol, { bare: true }), sc.you.unknown ? null : h('small', {}, 'SOL')), h('span', { class: 'ctx' }, sc.you.unknown ? (saved ? 'We could not get a quote at the save.' : 'We could not get a quote right now.') : `${sc.you.atMost ? 'At most about' : 'About'} ${fmtUsd(sc.you.usd)}${est(sc.you)}, after ${plural(sc.aheadCount, 'holder', 'holders')} ${sc.aheadCount === 1 ? 'sells' : 'sell'}${sc.you.fromPools ? '. Quotes from Jupiter this deep in the line are too noisy, so this comes from a rough model of the money in each pool' : sc.you.modelled ? '. Modelled from live Jupiter quotes past the holders ahead' : ''}`)) : null));
  }

  const c = q.counts;
  host.append(h('div', { class: 'q-explain' },
    h('p', {}, h('strong', {}, 'Each sale pushes the price down, so whoever sells first gets the best price.'), ' The queue shows what is left for you if others go before you.'),
    h('p', {}, `${plural(c.inLine, 'holder', 'holders')} in line: ${c.priced} with a known cost, ${c.inProfit} in profit, ${c.costUnknown} with cost unknown. ${c.excluded ? `${plural(c.excluded, 'account', 'accounts')} left out (pools${q.you && q.holders.some(x => x.excluded === 'you') ? ' and you' : ''}).` : ''}`),
    h('p', { class: 'small' }, 'Top 40 holders only, from CoinGecko (beta, updated about every 30 minutes). Real sellers may come in any order.')));
  host.append(h('div', { class: 'attr' }, h('span', {}, 'Holder list updated ', q.lastUpdatedAt ? timeEl(Date.parse(q.lastUpdatedAt) / 1000) : 'at an unknown time', sc ? '. Quotes from Jupiter; the share after others sell is modelled from them.' : '.'), cgLink()));
}
