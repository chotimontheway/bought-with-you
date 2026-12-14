// Solana Action (Blink) for a crowd result, built to the Actions spec 2.4 as linked actions of type
// "external-link": they open our pages and never carry a transaction (a sell inside a Blink would skip the
// preview step). Unfurling in X or a Blink client needs a public HTTPS origin, which a local run does not have.
import { config } from './config.mjs';
import { isAddress } from './util.mjs';
import { isPubkey } from './solana.mjs';
import { fmtDuration, twoSellersWords, fmtUtc } from './headline.mjs';

export const ACTION_VERSION = '2.4';
export const BLOCKCHAIN_IDS = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
export const ACTIONS_CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
  'access-control-allow-headers': 'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids',
  'access-control-expose-headers': 'X-Action-Version, X-Blockchain-Ids',
  'x-action-version': ACTION_VERSION,
  'x-blockchain-ids': BLOCKCHAIN_IDS,
};

export const actionsJson = () => ({
  rules: [
    { pathPattern: '/r/**', apiPath: '/api/actions/crowd?ref=/r/**' },
    { pathPattern: '/api/actions/**', apiPath: '/api/actions/**' },
  ],
});

export const resultPath = r => `/r/${r.wallet || 'token'}/${r.mint}/${r.buy.minute}?w=${r.window.seconds}`;

// /r/<wallet or "token">/<mint>/<minute>?w=60 to its parts, or null
export function parseRef(ref) {
  const m = /^\/r\/([^/?#]+)\/([^/?#]+)\/(\d{9,11})(?:\?w=(\d+))?$/.exec(String(ref || ''));
  if (!m) return null;
  const wallet = m[1] === 'token' ? null : m[1];
  if ((wallet && !isAddress(wallet)) || !isAddress(m[2])) return null;
  return { wallet, mint: m[2], minute: +m[3], window: [60, 300, 900].includes(+m[4]) ? +m[4] : 60 };
}

// the median covers only the sellers whose whole exit we saw; say so when that is fewer than all sellers
function medianWords(c) {
  if (c.medianMinutesToExit == null || !c.soldAll) return '';
  const n = c.medianSellers ?? c.soldAll;
  const t = c.medianMinutesToExit < 1 ? 'within a minute' : `within ${fmtDuration(c.medianMinutesToExit)}`;
  // two sellers: their own results, not a median that describes neither
  const two = n === 2 ? twoSellersWords(c.sellerResults) : '';
  if (two) return n < c.soldAll ? ` Of the 2 sellers whose whole exit we saw, ${two}.` : ` Of the 2 sellers, ${two}.`;
  if (n < c.soldAll) return n === 1 ? ` The one seller whose whole exit we saw was out ${t}.` : ` Of the ${n} sellers whose whole exit we saw, half were out ${t}.`;
  return ` Half of them were out ${t}.`;
}

export function actionGet(r) {
  const o = config.publicOrigin;
  const sym = r.token.symbol || 'this token';
  const c = r.crowd;
  const total = c.size + (r.wallet ? 1 : 0);
  // a capped window read only the latest trades: the count is a lower bound (as in the headline)
  let description = `${c.capped ? 'At least ' : ''}${total.toLocaleString('en-US')} ${total === 1 ? 'wallet' : 'wallets'} bought ${sym} in the same ${r.window.seconds === 60 ? 'minute' : `${r.window.seconds / 60} minutes`}.`;
  if (c.people) description += ` ${c.soldAll} of the ${c.people} people we followed sold everything.${medianWords(c)}`;
  // the counts change over time and a Blink is read long after: say when they are from
  if (r.asOf) description += ` As of ${fmtUtc(r.asOf)}.`;
  description += ' Data from CoinGecko.';
  return {
    type: 'action',
    icon: `${o}/api/card/${r.id}.svg`,
    title: `Bought With You: ${sym}`,
    description,
    label: 'See the crowd',
    links: {
      actions: [
        { type: 'external-link', label: 'See this crowd', href: `/api/actions/crowd/open?id=${r.id}` },
        { type: 'external-link', label: 'Find my own crowd', href: `/api/actions/crowd/mine?mint=${r.mint}` },
      ],
    },
  };
}

// when the result is not known: a plain action that only offers the user's own crowd for the token
export function actionGetForMint(mint) {
  const o = config.publicOrigin;
  return {
    type: 'action',
    icon: `${o}/api/card/default.svg`,
    title: 'Bought With You',
    description: 'See who bought this token in the same minute as you, and what they did next. Data from CoinGecko.',
    label: 'Find my crowd',
    links: { actions: [{ type: 'external-link', label: 'Find my own crowd', href: `/api/actions/crowd/mine?mint=${mint}` }] },
  };
}

export const actionOpen = r => ({ type: 'external-link', externalLink: config.publicOrigin + resultPath(r), message: `Opening the crowd for ${r.token.symbol || 'this token'}.` });

export function actionMine(mint, account) {
  if (!isPubkey(account)) return null;
  return { type: 'external-link', externalLink: `${config.publicOrigin}/?wallet=${account}&mint=${mint}`, message: 'Opening your own crowd for this token.' };
}
