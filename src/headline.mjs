// Plain words for the answer card and the share text. Second person, numbers first, honest "about".
// No advice, no blame words, no dash punctuation.

export function fmtUsd(x) {
  if (x == null || !isFinite(x)) return 'unknown';
  const a = Math.abs(x);
  const s = a >= 1000 ? Math.round(a).toLocaleString('en-US') : a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (x < 0 ? '-' : '') + s + ' USD';
}
export function fmtSol(x) {
  if (x == null || !isFinite(x)) return 'unknown';
  const a = Math.abs(x);
  const s = a < 1 ? a.toFixed(4) : a.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return s + ' SOL';
}
// small multiples keep their digits (0.0031x, never 0.00x for a seller who got 0.3 percent back)
export const fmtMultiple = x => {
  if (x == null || !isFinite(x)) return 'unknown';
  if (x >= 10) return x.toFixed(1) + 'x';
  if (x >= 0.01 || x <= 0) return x.toFixed(2) + 'x';
  return x >= 0.0001 ? x.toFixed(4) + 'x' : 'under 0.0001x';
};
// two sellers: "one sold after 20 minutes at 1.16x, the other after 6 hours at 0.0031x" (soonest first)
export function twoSellersWords(list, { verb = true } = {}) {
  if (!list || list.length !== 2) return '';
  const one = s => `${s.minutes != null ? durWith(s.minutes, 'after') : 'at a time we could not see'} at ${fmtMultiple(s.multiple)}`;
  return `one${verb ? ' sold' : ''} ${one(list[0])}, the other ${one(list[1])}`;
}
export const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function fmtDuration(minutes) {
  if (minutes == null || !isFinite(minutes)) return 'unknown';
  if (minutes < 1) return 'under a minute';
  if (minutes < 120) { const m = Math.round(minutes); return plural(m, 'minute', 'minutes'); }
  const h = minutes / 60;
  if (h < 48) { const r = Math.round(h); return plural(r, 'hour', 'hours'); }
  return plural(Math.round(h / 24), 'day', 'days');
}
// 'after 5 minutes', but 'within a minute' when it was quicker than that
export const durWith = (minutes, prep) => (minutes != null && isFinite(minutes) && minutes < 1 ? 'within a minute' : `${prep} ${fmtDuration(minutes)}`);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtUtc(t) {
  const d = new Date(t * 1000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
}

// "6 trading bots", or "9 trading bots and 10 wallets that bought and resold Pois within seconds"
export function botWords(c, sym) {
  const routers = c.routers || 0, bots = (c.bots || 0) - routers;
  const r = routers ? plural(routers, `wallet that bought and resold ${sym} within seconds`, `wallets that bought and resold ${sym} within seconds`) : '';
  if (!bots) return r;
  return plural(bots, 'trading bot', 'trading bots') + (r ? ` and ${r}` : '');
}

const windowWords = s => (s === 60 ? 'in the same minute' : s === 300 ? 'within the same 5 minutes' : 'within the same 15 minutes');

// r: the analysis result (see analyze.mjs). Returns { sentence, parts: [...] }. With savedAt (unix seconds, the
// result's asOf) the values that change over time are said as of that moment, never as "now": for examples,
// results opened again later, link previews and the share card.
export function headline(r, { savedAt = null } = {}) {
  const at = savedAt ? `at the save (${fmtUtc(savedAt)})` : null;
  const sym = r.token.symbol || 'this token';
  const c = r.crowd;
  const when = [fmtUtc(r.buy.t)];
  if (r.buy.minutesAfterLaunch != null && r.buy.minutesAfterLaunch >= 0) when.push(`${fmtDuration(r.buy.minutesAfterLaunch)} after ${r.buy.since || 'launch'}`);
  const ww = windowWords(r.window.seconds);
  const parts = [];

  if (!c.size) {
    parts.push(r.wallet ? `Nobody else bought ${sym} ${ww} as you (${when.join(', ')}).` : `Nobody bought ${sym} ${ww} (${when.join(', ')}).`);
    if (r.window.seconds < 900) parts.push(`Try a ${r.window.seconds === 60 ? 5 : 15} minute window.`);
  } else {
    // a capped window read only the latest trades, so the count is a lower bound
    const atLeast = c.capped ? 'at least ' : '';
    parts.push(r.wallet
      ? `You and ${atLeast}${plural(c.size, 'other', 'others')} bought ${sym} ${ww} (${when.join(', ')}).`
      : `${c.capped ? 'At least ' : ''}${plural(c.size, 'wallet', 'wallets')} bought ${sym} ${ww} (${when.join(', ')}).`);
    const followed = c.followed === 1 && c.size === 1 ? 'We followed it' : c.followed === c.size ? `We followed all ${c.followed.toLocaleString('en-US')}` : `We followed ${c.followed.toLocaleString('en-US')} of them`;
    // the headline keeps one plain count; the crowd section and the method box say which kinds of bots they were
    if (c.bots) parts.push(`${followed} and left out ${c.routers ? plural(c.bots, 'bot-like wallet', 'bot-like wallets') : botWords(c, sym)}.`);
    if (c.people) {
      const lead = c.bots ? `Of the ${plural(c.people, 'person', 'people')}, ` : `${followed}: `;
      const n = c.soldAll === c.people && c.people === 2 ? 'both' : c.soldAll === c.people && c.people > 1 ? `all ${c.soldAll.toLocaleString('en-US')}` : c.soldAll.toLocaleString('en-US');
      const partly = c.partlySeenSellers || 0;
      // (the method box says why they are told apart: we saw only part of their sales)
      const more = partly ? ` and ${plural(partly, 'more has', 'more have')} nothing left` : '';
      // one person: "it has sold everything" or "it has not sold everything", never "0 have"
      // two people who both sold, each seen whole: one sentence names both, instead of "both have sold
      // everything. Of the 2 sellers, ..."
      const bothSeen = c.people === 2 && c.soldAll === 2 && !partly && (c.medianSellers ?? c.soldAll) === 2 && c.medianMinutesToExit != null;
      const bothWords = bothSeen ? twoSellersWords(c.sellerResults, { verb: false }) : '';
      if (bothWords) parts.push(`${c.bots ? 'Both people' : `${followed}. Both`} sold everything: ${bothWords}.`);
      else if (c.people === 1 && !partly) parts.push(c.bots ? `The one person ${c.soldAll ? 'has' : 'has not'} sold everything.` : `${followed}: it ${c.soldAll ? 'has' : 'has not'} sold everything.`);
      else parts.push(`${lead}${c.soldAll ? n : 'none'} ${c.soldAll === 1 ? 'has' : 'have'} sold everything${more}.`);
      if (c.medianMinutesToExit != null && c.soldAll && !bothWords) {
        // sellers whose sales we saw only in part are left out of the medians; say so when that changes the base
        const n = c.medianSellers ?? c.soldAll;
        const two = n === 2 ? twoSellersWords(c.sellerResults) : '';
        if (two) parts.push(n < c.soldAll ? `Of the 2 sellers whose whole exit we saw, ${two}.` : `Of the 2 sellers, ${two}.`);
        else if (n < c.soldAll) parts.push(n === 1
          ? `The one seller whose whole exit we saw was out ${durWith(c.medianMinutesToExit, 'after')} and got back ${fmtMultiple(c.medianExitMultiple)}.`
          // the median time and the median result come from two different orderings of the sellers, so they are
          // two facts: no one seller has both
          : `Of the ${n.toLocaleString('en-US')} sellers whose whole exit we saw, half were out ${durWith(c.medianMinutesToExit, 'within')}; the median result was ${fmtMultiple(c.medianExitMultiple)} back.`);
        else parts.push(c.soldAll === 1
          ? `That seller was out ${durWith(c.medianMinutesToExit, 'after')} and got back ${fmtMultiple(c.medianExitMultiple)}.`
          : `Half the sellers were out ${durWith(c.medianMinutesToExit, 'within')}; the median result was ${fmtMultiple(c.medianExitMultiple)} back.`);
      }
    } else if (c.followed) {
      parts.push('Every wallet we followed looks like a trading bot.');
    }
  }

  const y = r.you;
  if (y) {
    if (y.fate === 'sold_all') {
      // a sale that also took older tokens (or a buy again before the bag closed): the split is our count
      parts.push(y.mixedSales
        ? `You paid ${fmtUsd(y.usdIn)} and, by our count, already sold this bag for about ${fmtUsd(y.usdOut)}${y.minutesToExit != null ? `, ${durWith(y.minutesToExit, 'after')}` : ''}.`
        : `You paid ${fmtUsd(y.usdIn)} and already sold this bag for ${fmtUsd(y.usdOut)}${y.minutesToExit != null ? `, ${durWith(y.minutesToExit, 'after')}` : ''}.`);
      if (y.timing === 'before') parts.push('You were out before most of the crowd.');
      else if (y.timing === 'after') parts.push('You held on longer than most of the crowd.');
      else if (y.timing === 'with') parts.push('You sold around the same time as the crowd.');
      if (y.ifYouHeld && y.ifYouHeld.usd != null) parts.push(at
        ? `If you had held it, selling ${at} would have got you ${y.ifYouHeld.capped ? 'at most' : 'about'} ${fmtUsd(y.ifYouHeld.usd)}${y.ifYouHeld.capped ? ', all the real money in the pool' : ''}.`
        : `If you had held it, selling now would get you ${y.ifYouHeld.capped ? 'at most' : 'about'} ${fmtUsd(y.ifYouHeld.usd)}${y.ifYouHeld.capped ? ', all the real money in the pool' : ''}.`);
    } else if (y.fate === 'moved') {
      parts.push(`You paid ${fmtUsd(y.usdIn)}. The tokens from that buy left this wallet without a sale we can see.`);
    } else if (y.fate === 'unknown' && y.passedThrough) {
      parts.push(`Your buy of ${sym} in this window was resold in the same transaction, so it left no bag to follow.`);
      // the wallet can still hold the token from other buys (the exit queue below uses that)
      if (y.balance > 0) parts.push(at ? `This wallet held ${Math.round(y.balance).toLocaleString('en-US')} ${sym} from other buys ${at}.` : `This wallet holds ${Math.round(y.balance).toLocaleString('en-US')} ${sym} now from other buys.`);
    } else if (y.fate === 'unknown') {
      parts.push(`You paid ${fmtUsd(r.buy.usd)}. We could not follow what happened to this bag.`);
    } else {
      const sp = y.fate === 'sold_part' ? ` You sold part of it for ${y.mixedSales ? 'about ' : ''}${fmtUsd(y.usdOut)}${y.mixedSales ? ' by our count' : ''}.` : '';
      parts.push(`You paid ${fmtUsd(y.usdIn)}.${sp}`.trim());
      const tail = y.sellNow ? `${y.sellNow.capped ? ', all the real money in the pool' : y.sellNow.estimate ? ' (rough estimate)' : ''}.` : '';
      if (y.sellNow && y.sellNow.noMoney) parts.push(at ? `${at[0].toUpperCase() + at.slice(1)} it could not be sold for anything: there was no money left in its pools.` : 'Right now it cannot be sold for anything: there is no money left in its pools.');
      else if (y.sellNow && y.sellNow.unknown) parts.push(at ? `We could not get a sell quote for it ${at}.` : 'We could not get a sell quote for it right now.');
      else if (y.sellNow && y.sellNow.usd != null) parts.push(at
        ? `Selling ${y.fate === 'sold_part' ? 'the rest ' : 'it '}${at} would have got you ${y.sellNow.capped ? 'at most' : 'about'} ${fmtUsd(y.sellNow.usd)}${tail}`
        : `If you sell ${y.fate === 'sold_part' ? 'the rest ' : ''}now you get ${y.sellNow.capped ? 'at most' : 'about'} ${fmtUsd(y.sellNow.usd)}${tail}`);
    }
  } else if (r.tokenOnly && r.tokenOnly.multipleNow != null) {
    parts.push(at ? `A 100 USD buy from that minute was worth about ${fmtUsd(100 * r.tokenOnly.multipleNow)} ${at}.` : `A 100 USD buy from that minute is worth about ${fmtUsd(100 * r.tokenOnly.multipleNow)} at today's price.`);
  }
  return { sentence: parts.join(' '), parts };
}

// The bag's spot value (amount times today's price) is labelled as such, because the sell figures next to it
// are Jupiter quotes and differ from it.
// tokens as plain text: 33,790,000 or 1.25 (no exponent, no dash)
const fmtAmount = x => (x == null || !isFinite(x) ? 'unknown' : x >= 1 ? Math.round(x).toLocaleString('en-US') : x.toLocaleString('en-US', { maximumSignificantDigits: 4 }));
// When the bag from that minute is gone but the wallet still holds the token, the line uses what it holds now.
export function otherBuysWords(q, symbol) {
  if (!q || !q.you || !q.you.otherBuys) return '';
  const held = `${fmtAmount(q.you.amount)} ${symbol || 'tokens'}`;
  return q.you.bagFate === 'sold_all' ? `You sold the bag from that minute, but this wallet still holds ${held} from other buys. ` : q.you.bagFate === 'holding' || q.you.bagFate === 'sold_part' ? `This wallet holds ${held} now, more than the bag from that minute (it bought more later), and the line uses all of it. ` : `This wallet holds ${held} now. `;
}
export function queueSentence(q, symbol) {
  if (!q || !q.you || !q.scenarios.length) return null;
  const s = q.scenarios.find(x => x.key === 'profit');
  if (s && s.you.unknown) return null;
  const pre = otherBuysWords(q, symbol);
  const bag = pre ? 'those tokens' : null;
  const spot = `${fmtUsd(q.you.valueUsd)} at today's price`;
  // a live quote at or above the value at CoinGecko's last price (read at another moment) is said as "about the
  // same as today's price", never as a sale paying more than the bag is worth
  const above = usd => usd != null && q.you.valueUsd > 0 && usd >= q.you.valueUsd;
  const aboveWords = `, about the same as its value at today's price (${fmtUsd(q.you.valueUsd)}; the price moved a little between that read and the live quote)`;
  // "at most about" when the share after the holders ahead is only an upper bound (Jupiter's routes drained)
  const ab = s && s.you.atMost ? 'at most about' : 'about';
  // a share from noisy quotes or the rough pool model says so where the number is
  const re = s && s.aheadCount && s.you.estimate ? ' (rough estimate)' : '';
  const sells = (b, verb, usd, a = 'about') => (above(usd) ? `${b} ${verb} for ${a} ${fmtUsd(usd)}${aboveWords}` : `${b} (${spot}) ${verb} for ${a} ${fmtUsd(usd)}`);
  if (q.you.hypothetical) {
    if (!s || !s.aheadCount) return `You sold this bag. Had you kept it (${spot}), no holder in the top 40 would be ahead of you in profit.`;
    if (s.you.emptyAfter) return `You sold this bag. Had you kept it (${spot}) and the ${plural(s.aheadCount, 'holder', 'holders')} in profit sold first, the pools would be ${s.you.usd > 0.005 ? `almost empty for you: it would sell for ${ab} ${fmtUsd(s.you.usd)}${re}` : 'empty for you'}.`;
    return above(s.you.usd)
      ? `You sold this bag. Had you kept it and the ${plural(s.aheadCount, 'holder', 'holders')} in profit sold first, it would sell for ${ab} ${fmtUsd(s.you.usd)}${re}${aboveWords}.`
      : `You sold this bag. Had you kept it (${spot}) and the ${plural(s.aheadCount, 'holder', 'holders')} in profit sold first, it would sell for ${ab} ${fmtUsd(s.you.usd)}${re}.`;
  }
  if (!s || !s.aheadCount) return `${pre}No holder in the top 40 is in profit right now. If you sell first, ${sells(bag || 'your bag', bag ? 'sell' : 'sells', q.you.sellAlone?.usd)}.`;
  if (s.you.emptyAfter) return `${pre}If the ${plural(s.aheadCount, 'holder', 'holders')} in profit sell first, the pools are ${s.you.usd > 0.005 ? `almost empty for you: ${bag || 'your bag'} (${spot}) ${bag ? 'sell' : 'sells'} for ${ab} ${fmtUsd(s.you.usd)}${re}` : 'empty for you'}.`;
  return `${pre}If the ${s.aheadCount === 1 ? 'holder' : plural(s.aheadCount, 'holder', 'holders')} in profit ${s.aheadCount === 1 ? 'sells' : 'sell'} first, ${sells(bag || `your bag of ${symbol}`, bag ? 'sell' : 'sells', s.you.usd, ab)}${re}.`;
}
