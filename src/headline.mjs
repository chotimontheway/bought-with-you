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
export const fmtMultiple = x => (x == null || !isFinite(x) ? 'unknown' : (x >= 10 ? x.toFixed(1) : x.toFixed(2)) + 'x');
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

// r: the analysis result (see analyze.mjs). Returns { sentence, parts: [...] }.
export function headline(r) {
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
    if (c.bots) parts.push(`${followed} and left out ${botWords(c, sym)}.`);
    if (c.people) {
      const lead = c.bots ? `Of the ${plural(c.people, 'person', 'people')}, ` : `${followed}: `;
      const n = c.soldAll === c.people && c.people === 2 ? 'both' : c.soldAll === c.people && c.people > 1 ? `all ${c.soldAll.toLocaleString('en-US')}` : c.soldAll.toLocaleString('en-US');
      const partly = c.partlySeenSellers || 0;
      const more = partly ? `, and ${plural(partly, 'more holds', 'more hold')} nothing now but we saw only part of ${partly === 1 ? 'its' : 'their'} sales` : '';
      // one person: "it has sold everything" or "it has not sold everything", never "0 have"
      if (c.people === 1 && !partly) parts.push(c.bots ? `The one person ${c.soldAll ? 'has' : 'has not'} sold everything.` : `${followed}: it ${c.soldAll ? 'has' : 'has not'} sold everything.`);
      else parts.push(`${lead}${c.soldAll ? n : 'none'} ${c.soldAll === 1 ? 'has' : 'have'} sold everything${more}.`);
      if (c.medianMinutesToExit != null && c.soldAll) {
        // sellers whose sales we saw only in part are left out of the medians; say so when that changes the base
        const n = c.medianSellers ?? c.soldAll;
        if (n < c.soldAll) parts.push(n === 1
          ? `The one seller whose whole exit we saw was out ${durWith(c.medianMinutesToExit, 'after')} and got back ${fmtMultiple(c.medianExitMultiple)}.`
          : `Of the ${n.toLocaleString('en-US')} sellers whose whole exit we saw, the median was out ${durWith(c.medianMinutesToExit, 'after')} and got back ${fmtMultiple(c.medianExitMultiple)}.`);
        else parts.push(c.soldAll === 1
          ? `That seller was out ${durWith(c.medianMinutesToExit, 'after')} and got back ${fmtMultiple(c.medianExitMultiple)}.`
          : `The median seller was out ${durWith(c.medianMinutesToExit, 'after')} and got back ${fmtMultiple(c.medianExitMultiple)}.`);
      }
    } else if (c.followed) {
      parts.push('Every wallet we followed looks like a trading bot.');
    }
  }

  const y = r.you;
  if (y) {
    if (y.fate === 'sold_all') {
      parts.push(`You paid ${fmtUsd(y.usdIn)} and already sold this bag for ${fmtUsd(y.usdOut)}${y.minutesToExit != null ? `, ${durWith(y.minutesToExit, 'after')}` : ''}.`);
      if (y.timing === 'before') parts.push('You were out before most of the crowd.');
      else if (y.timing === 'after') parts.push('You held on longer than most of the crowd.');
      else if (y.timing === 'with') parts.push('You sold around the same time as the crowd.');
      if (y.ifYouHeld && y.ifYouHeld.usd != null) parts.push(`If you had held it, selling now would get you about ${fmtUsd(y.ifYouHeld.usd)}.`);
    } else if (y.fate === 'moved') {
      parts.push(`You paid ${fmtUsd(y.usdIn)}. The tokens from that buy left this wallet without a sale we can see.`);
    } else if (y.fate === 'unknown' && y.passedThrough) {
      parts.push(`Your buy of ${sym} in this window was resold in the same transaction, so it left no bag to follow.`);
      // the wallet can still hold the token from other buys (the exit queue below uses that)
      if (y.balance > 0) parts.push(`This wallet holds ${Math.round(y.balance).toLocaleString('en-US')} ${sym} now from other buys.`);
    } else if (y.fate === 'unknown') {
      parts.push(`You paid ${fmtUsd(r.buy.usd)}. We could not follow what happened to this bag.`);
    } else {
      const sp = y.fate === 'sold_part' ? ` You sold part of it for ${fmtUsd(y.usdOut)}.` : '';
      parts.push(`You paid ${fmtUsd(y.usdIn)}.${sp}`.trim());
      if (y.sellNow && y.sellNow.noMoney) parts.push('Right now it cannot be sold for anything: there is no money left in its pools.');
      else if (y.sellNow && y.sellNow.unknown) parts.push('We could not get a sell quote for it right now.');
      else if (y.sellNow && y.sellNow.usd != null) parts.push(`If you sell ${y.fate === 'sold_part' ? 'the rest ' : ''}now you get about ${fmtUsd(y.sellNow.usd)}${y.sellNow.estimate ? ' (rough estimate)' : ''}.`);
    }
  } else if (r.tokenOnly && r.tokenOnly.multipleNow != null) {
    parts.push(`A 100 USD buy from that minute is worth about ${fmtUsd(100 * r.tokenOnly.multipleNow)} at today's price.`);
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
  return q.you.bagFate === 'sold_all' ? `You sold the bag from that minute, but this wallet still holds ${held} from other buys. ` : `This wallet holds ${held} now. `;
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
  const sells = (b, verb, usd) => (above(usd) ? `${b} ${verb} for about ${fmtUsd(usd)}${aboveWords}` : `${b} (${spot}) ${verb} for about ${fmtUsd(usd)}`);
  if (q.you.hypothetical) {
    if (!s || !s.aheadCount) return `You sold this bag. Had you kept it (${spot}), no holder in the top 40 would be ahead of you in profit.`;
    if (s.you.emptyAfter) return `You sold this bag. Had you kept it (${spot}) and the ${plural(s.aheadCount, 'holder', 'holders')} in profit sold first, the pools would be ${s.you.usd > 0.005 ? `almost empty for you: it would sell for about ${fmtUsd(s.you.usd)}` : 'empty for you'}.`;
    return above(s.you.usd)
      ? `You sold this bag. Had you kept it and the ${plural(s.aheadCount, 'holder', 'holders')} in profit sold first, it would sell for about ${fmtUsd(s.you.usd)}${aboveWords}.`
      : `You sold this bag. Had you kept it (${spot}) and the ${plural(s.aheadCount, 'holder', 'holders')} in profit sold first, it would sell for about ${fmtUsd(s.you.usd)}.`;
  }
  if (!s || !s.aheadCount) return `${pre}No holder in the top 40 is in profit right now. If you sell first, ${sells(bag || 'your bag', bag ? 'sell' : 'sells', q.you.sellAlone?.usd)}.`;
  if (s.you.emptyAfter) return `${pre}If the ${plural(s.aheadCount, 'holder', 'holders')} in profit sell first, the pools are ${s.you.usd > 0.005 ? `almost empty for you: ${bag || 'your bag'} (${spot}) ${bag ? 'sell' : 'sells'} for about ${fmtUsd(s.you.usd)}` : 'empty for you'}.`;
  return `${pre}If the ${s.aheadCount === 1 ? 'holder' : plural(s.aheadCount, 'holder', 'holders')} in profit ${s.aheadCount === 1 ? 'sells' : 'sell'} first, ${sells(bag || `your bag of ${symbol}`, bag ? 'sell' : 'sells', s.you.usd)}.`;
}
