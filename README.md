# Bought With You

**See who bought a Solana token in the same minute as you, and what they did next.**

Live demo: https://bought-with-you.vercel.app

Demo video (2 min 19 s): https://youtu.be/X1z0QZZbq8I

Hosted on Vercel as one Node function (the same request handler as `npm start`) with its static files on the CDN and shared state in a private Vercel Blob store; see [Deploying on Vercel](#deploying-on-vercel). The three examples open from a saved snapshot and cost no API calls; a pasted wallet runs a live analysis within the demo's rate limits and daily CoinGecko cap.

![Home page](docs/screenshots/home.png)

## Why it matters

Most people who lose money on a new Solana token never find out what the wallets around them did. They see a chart and a balance, not the crowd. Bought With You shows that crowd with real on-chain data. The three examples in the app are real wallets, read through the same pipeline a visitor uses (snapshot of 2026-12-07, 16:46 UTC):

- **Left holding the bag (Blep).** The wallet paid 141.44 USD on Dec 5 at 17:09 UTC, 32 minutes after launch. 125 other wallets bought in that same minute. We followed 60 of them, picked at random, and set apart 7 trading bots. Of the 53 people left, 49 have sold everything; the median seller was out after 11 minutes with 0.77x of their money back. The wallet still holds, and a live Jupiter quote says its bag sells for about 3.26 USD now (0.0540 SOL), 97.7% less than it paid. Had it sold with the median seller it would have kept about 108.33 USD.
- **Sold a day in, then it ran (Pois).** 33 other wallets bought in the same minute on Nov 17; 20 of them were bot-like (9 trading bots and 11 wallets that bought and resold within seconds). The wallet paid 48.63 USD and, by our count, sold this bag for about 36.13 USD after 25 hours (the sale that closed it also sold tokens from its other buys, and sales are credited to this bag first). Held to today, the same bag would sell for about 499.60 USD. The exit queue shows why that number is fragile: 37 of the top holders are in profit, and if they sold first the same bag would get about 10.36 USD (a rough estimate: Jupiter's quotes that deep in the line are too noisy to use, so it comes from a model of the money in each pool).
- **Your crowd was bots (PMC).** 16 other wallets bought in the same minute on Dec 6, and 14 of them are bot-like. Both people sold: one after 20 minutes at 1.16x, the other after 6 hours at 0.0031x. The wallet paid 2,389 USD and its bag sells for about 6.28 USD now.

These numbers are the ones saved in `data/examples` (a test checks that this list matches them); the live numbers move with prices, and the app always shows its "as of" time.

## Features

- **Find my crowd.** Paste a wallet (or connect Phantom, Solflare or Backpack through Wallet Standard, read only) and pick a token from what you hold or bought before. The app finds your buy, then every other wallet that bought in the same minute, or in a 5 or 15 minute window around it.
- **What they did next.** Each followed wallet gets a fate: sold everything (came out ahead or at a loss), sold part, still holding, or moved the tokens away. Trading bots and pass through wallets are counted apart, never mixed into the people numbers. Big crowds are sampled at random with a fixed seed and the page says so.
- **The crowd as a picture.** One dot per wallet, packed in sunflower spiral clusters by fate, with you marked, a legend with counts, tooltips with the full address, keyboard navigation and a table view.
- **Replay.** A play button and scrubber run the crowd from the buy minute to now on a log time scale next to the price line. It uses the result already on the page and reads no new data.
- **Exit timeline.** One chart: price since your buy as a multiple of what you paid, with each seller placed at the moment and multiple of their exit, and the median exit marked.
- **Exit queue.** The top 40 holders (CoinGecko, beta) lined up ahead of you in three scenarios: holders in profit sell first, every bigger holder sells first, or you sell first. It shows what your bag pays in each case, and how much real SOL and stablecoin the pools hold.
- **Honest sell value.** Bags are valued by what the pools can really pay out (live Jupiter quotes), never by market cap. When Jupiter has no route, a rough estimate capped at the real SOL in the pool is shown and labelled.
- **Sell now (optional).** If the connected wallet is the one analysed and still holds, it can preview a sell (amount, minimum out, price impact, route), tick a box, and sign in its own wallet. The server never signs and never holds keys.
- **Check on your crowd.** Later, read every followed wallet's balance again on Solana (one RPC call per 100 wallets) to see who kept the bag and who came back. Crowds you open are remembered in your browser only.
- **Who bought the top.** No wallet needed: paste a token, the app finds the minute it traded at its highest price and opens everyone who bought in that minute.
- **Share.** A 1200 x 630 PNG card drawn in the browser, with the option to hide your address, and a Solana Action (Blink) that links to the result.

## Quick start

You need Node 20.12 or newer, a CoinGecko API key on the Analyst plan or above (the wallet trades, trades by time range and top holders endpoints need it), and optionally a Helius key for Solana RPC (without it the public mainnet RPC is used, which is slower and rate limited).

```
git clone https://github.com/chotimontheway/bought-with-you.git
cd bought-with-you
npm install               # two small Vercel packages (outside Vercel their waitUntil does nothing)
cp .env.example .env      # then put your keys in COINGECKO_API_KEY and HELIUS_API_KEY
npm start
```

Open http://localhost:8821. The three examples on the home page open from the saved snapshot and cost no API calls; pasting your own wallet runs a live analysis.

Other scripts:

- `npm test` runs the unit, server and end to end tests on recorded answers, with no network.
- `npm run snapshot` refreshes the example results on live data (spends CoinGecko calls).
- `npm run verify` spot checks the examples against live data, read only (about 6 CoinGecko calls per example).
- `node scripts/analyze.mjs <wallet> <mint> --minute <unix>` runs one analysis from the command line.

| Your answer and the crowd | The exit queue | On a phone |
|---|---|---|
| ![Result: the answer and the crowd](docs/screenshots/result.png) | ![The exit queue](docs/screenshots/queue.png) | ![Result on a phone](docs/screenshots/mobile.png) |

## How the CoinGecko API is used

Every number about trades, holders, pools and prices comes from the CoinGecko API (Pro, on-chain endpoints). The key stays on the server and is never sent to the browser; the browser only receives finished results. Every answer is cached on disk with a time to live that fits the data (a closed time window is cached for good), identical requests in flight are shared, and daily, monthly and lifetime call counters stop new work at `CG_DAILY_CAP`, `CG_MONTHLY_CAP` and `CG_LIFETIME_CAP`.

| | Endpoint | Why | Calls |
|---|---|---|---|
| A | `GET /onchain/wallets/{wallet}/balances` | The tokens the wallet holds, for the token picker | 1 per wallet lookup |
| B | `GET /onchain/wallets/{wallet}/pnl` | Tokens the wallet ever traded, with buy counts and profit and loss | 1 per wallet lookup, 1 per analysis |
| C | `GET /onchain/networks/solana/wallets/{wallet}/trades?token=` | Your buy in the chosen minute, or all your buys of a token, walking back 30 days at a time (up to 180 days) | 1 or 2 per analysis; more when listing buys |
| D | `GET /onchain/networks/solana/tokens/{mint}/trades/range` | Every trade of the token in the window: the crowd | 1 per 300 trades (Blep's minute: 2) |
| E | `GET /onchain/networks/solana/wallets/{wallet}/trades?token=` | Each crowd wallet's later trades of the token, from the window start forward | 1 or 2 per followed wallet |
| F | `GET /onchain/networks/solana/tokens/{mint}?include=top_pools` | Token name, image, decimals, price and top pools | 1 per analysis |
| G | `GET /onchain/networks/solana/pools/multi/{pools}?include_composition=true` | Real SOL and USDC reserves of each pool, split by side | 1 per analysis |
| H | `GET /onchain/networks/solana/tokens/{mint}/pools` | Launch time and every SOL, USDC or USDT pool | 1 per analysis |
| I | `GET /onchain/networks/solana/tokens/{mint}/top_holders?include_pnl_details=true` | Top 40 holders and their average buy price, for the exit queue | 1 per analysis |
| J | `GET /onchain/networks/solana/tokens/{mint}/ohlcv/{minute,hour}` | The price line since your buy, the replay strip, and the peak minute for "Who bought the top" | 2 per analysis |
| K | `GET /simple/price?ids=solana&vs_currencies=usd&include_last_updated_at=true` | SOL in USD with its update time (a stale price is not used) | 1 per analysis, cached 60 s |
| L | `GET /onchain/networks/solana/wallets/{wallet}/transfers?token=` | Where your bag went when it left without a sale | only when that happened |
| M | `GET /onchain/networks/solana/tokens/multi/{mints}` | Token images for the picker | 1 per wallet lookup |

Measured cost of a fresh analysis with the default crowd cap of 60 wallets, counted from the recording of the snapshot run (`test/fixtures/replay/e2e.json.gz`): Blep 75 requests (60 wallets followed), Pois 50 (33 followed), PMC 38 (16 followed). Almost all of it is endpoint E, one request per followed wallet. A repeat inside 10 minutes costs nothing. Changing the window is a new analysis: each window starts its follow reads at its own first second, so wallets already followed are read again. One analysis never spends more than CALLS_PER_ANALYSIS live calls (250 by default): past it, crowd wallets are not followed into further 30 day windows and the result says how many were cut short. By Dec 14, 2026 the whole project had used 4,484 CoinGecko calls (3,587 of them during development up to Dec 8; the rest by the live demo, its checks and local runs, counted by the deployment's shared counter plus local calls not yet synced), under the 15,000 call budget it enforces.

## How Solana is used

- **Wallet connect** through the Wallet Standard events, with no library. The page reads the address only.
- **Balances**: each wallet's associated token account for the token's program (SPL Token or Token 2022) is derived in plain Node (sha256 program address plus the ed25519 off curve check) and read with one `getMultipleAccounts` call per 100 wallets, through Helius when a key is set, otherwise the public RPC. Mint info comes from `getAccountInfo`, transaction status from `getSignatureStatuses`.
- **Selling**: the server asks Jupiter for a quote and an unsigned swap transaction for the connected wallet, checks that the wallet is the fee payer, and hands the bytes to the browser. The page shows the quote first, asks you to tick a box, refuses to continue if the transaction rests on a worse quote than the one you saw, and your wallet shows its own confirmation (`solana:signAndSendTransaction`). The server never signs and never holds keys. Building and decoding the transaction is tested; signing with a real wallet has not been tested, because we hold no user keys.
- **Solana Action (Blink)**: `/actions.json` and `/api/actions/crowd` follow the Actions spec 2.4 with linked actions of type `external-link` that open the result pages. They never carry a transaction, so a sale always goes through the preview. The HTTP contract is covered by tests, but **unfurling in X or in a Blink client cannot be checked locally: it needs a public HTTPS origin (and, for X, the Dialect registry).** After a deploy it can be tried at `https://dial.to/?action=solana-action:<url>`.

## Architecture

One Node process (`node:http`, ES modules, no frontend build step). The same request handler also runs as one Vercel Function (see [Deploying on Vercel](#deploying-on-vercel)); the only runtime dependencies are `@vercel/blob` and `@vercel/functions`, used there.

- `src/server.mjs`: static files, JSON API, server sent events for progress, security headers (CSP), per visitor and server wide rate limits, Host check.
- `src/jobs.mjs`: a short job line for analyses, progress fanned out to SSE clients, result cache (10 minutes in memory, then on disk).
- `src/analyze.mjs`: one analysis end to end. `src/crowd.mjs` finds the buy, reads the crowd and follows each wallet; `src/pools.mjs` reads pools and launch time; `src/value.mjs` prices a bag (Jupiter first, capped fallback model); `src/queue.mjs` builds the exit queue; `src/headline.mjs` writes the plain sentences; `src/moments.mjs` finds the peak minute; `src/pulse.mjs` re-reads a saved crowd.
- `src/coingecko.mjs`: the CoinGecko client with one shared rate limiter, retries on 429 and 5xx, disk cache with time to live, budget counters, and record and replay for tests. `src/solana.mjs` and `src/jupiter.mjs` hold the RPC and Jupiter calls. `src/actions.mjs` and `src/card.mjs` serve the Blink and its SVG card.
- `public/`: plain JavaScript modules. `app.js` (routing and pages), `crowd.js` (the dot clusters), `timeline.js`, `replay.js`, `queue.js`, `sell.js`, `share.js`, `wallet.js` (Wallet Standard), `pulse.js`, with self hosted fonts and SVG drawn from the data.
- `src/shared.mjs`: the state every serverless instance shares (usage counters, the rate limits that guard CoinGecko, results, running analyses) in a private Vercel Blob store. `api/index.mjs` is the function entry, `vercel.json` its routes, `scripts/vercel-build.mjs` the static files step.
- `data/examples/`: the saved example results. `data/cache/`, `data/results/` and `data/usage.json` are created at run time and not committed.

The CoinGecko key, the Helius key and every external call stay on the server. The browser talks only to this server.

## Method and limits

- The bag is what a wallet bought in the window. It "sold everything" when its sales took at least 98% of that bag; a later buy is a new bag and is ignored. "Out after" runs from the wallet's own first buy in the window to the sale that closed its bag.
- Big crowds are sampled at random with a fixed seed; the page always says how many wallets were followed. A window with more than 3,000 trades is read from its latest trades, and the crowd count is then a lower bound.
- CoinGecko lists wallet trades newest first. A wallet with more trades than we read (two pages per 30 days) is shown with what it paid in the window and no exit, and counted as bot-like.
- Bot-like wallets are counted apart from people: 60 or more trades in the token, more than 20 in their first 10 minutes, a sale of the token in the window at or before the first buy there, or two or more buys and two or more sales inside the window or its first 2 minutes. A busy human can look like a bot. Wallets that only passed the token through (a buy and a sale in the same transaction, or within 10 seconds through another pool) hold no bag and are set apart too.
- CoinGecko returns one trade row per pool leg, so a swap routed through two pools is two rows. Buys are grouped by transaction before they are listed, counted or picked.
- The holder list is CoinGecko beta data: top 40 only, updated about every 30 minutes. "In profit" is decided from the average buy price against today's price, because the provided unrealized profit is sometimes inconsistent with the holder's value.
- Buys older than 180 days are not supported.
- Tokens held outside a wallet's associated token account read as zero, so some "moved or unclear" wallets may still hold.
- PumpSwap pools trade on a curve whose price implies more SOL than the pool really holds. Jupiter quotes come first; the fallback estimate follows that curve, caps every payout at the real SOL, and is labelled rough.
- Exit queue: what your bag gets after the holders ahead sell is modelled. Four live Jupiter quotes are read around the holders' own sale (0.9, 1, 1.1 and at least 1.5 times it). Only when every bigger size pays more, and less per token than the step before, is one constant product curve fitted through them and your bag sold on it after theirs, never paying more per token than the last tenth of the holders' sale did (then it says "at most"). Deep in the line Jupiter's quotes are often noisy (selling more pays less); then no curve is taken from them and the share comes from a rough model of the real money in each pool, labelled as a rough estimate. A share is also labelled rough whenever the holders ahead take half the pools' real money or more. It is never more than the real SOL, USDC and USDT left in the pools, and the pools are called empty for you only when the holders ahead leave under 2 percent of that money. Real sellers may come in any order.
- Crowd bags still held beyond the 12 largest are not quoted one by one: they are priced at the lowest ratio of live quote to spot seen for the bigger bags in the same analysis, and marked as estimates.
- Replay only knows the moment a bag closed, so a wallet that sold part counts as still holding the whole time.
- Not financial advice. The app never moves funds; the only transaction is an optional sell that you preview and sign in your own wallet.

## Tests

`npm test` runs 184 tests with `node:test` and no network: the follow logic on real recorded trades (bots, flips, re-buys, sells before the first buy), medians and headline sentences, associated token account vectors checked on chain, the value model (never reads `reserve_in_usd` or FDV, never pays more than the real SOL), the exit queue on real holder lists, window maths, the Solana Action contract and its CORS headers, server routes (bad addresses, rate limits, CSP, no key in any response), a real unsigned Jupiter transaction decoded, repository hygiene (no secrets, no key in any shipped file), an end to end run that replays the recorded CoinGecko, RPC and Jupiter answers of the snapshot and compares the result, and the serverless mode (conditional writes that never lose a count, shared usage and rate windows, and two instances sharing one store: a run started on one is streamed, opened and rate limited on the other, and a live refresh of an example made on one is streamed, opened and reused on the other).

## Deploying on Vercel

The live demo runs on Vercel as one project:

- **Static files** (`public/` except `index.html`) are copied to `.vercel-static` by `scripts/vercel-build.mjs` and served by Vercel's CDN with the same security headers as the local server (`vercel.json`).
- **Everything else** (the page and its routes, `/api/*`, `/actions.json`) is rewritten to one Node function, `api/index.mjs`, which runs the same request handler as `npm start`. Fluid compute, 800 seconds at most per call (Pro plan), 2 GB memory, 4.5 MB request and response bodies (the SSE stream is not capped). The keys are Vercel environment variables, read only by the function.
- **Writable files** go to `/tmp` (the CoinGecko disk cache, image cache, result copies), one per instance; the project folder is read only there.
- **Shared state** sits in a private Vercel Blob store connected to the project (`BLOB_READ_WRITE_TOKEN`, or `BLOB_STORE_ID` with Vercel's OIDC token). Reads skip the CDN cache and counters change only by conditional writes (ETag match), so instances never overwrite each other. It holds: the CoinGecko usage counters behind `CG_DAILY_CAP`, `CG_MONTHLY_CAP` and `CG_LIFETIME_CAP` (each instance adds its calls every few seconds and at the end of each analysis; `CG_USED_BEFORE` carries the calls made before), the rate limits that guard CoinGecko spending (analyses, wallet and token lookups, exit queue checks, check ins, quote estimates), every finished result (so a link, share card or Blink opens on any instance; deleted after `RESULTS_MAX_DAYS`), and a marker for each running analysis.
- **Analyses**: `POST /api/analyze` starts the job and answers at once; Vercel's `waitUntil` keeps that call alive until the job ends. The progress stream on the same instance shows every step; on another instance it waits for the result in the shared store and then shows it. An analysis is stopped 45 seconds before the function limit (measured: 14 to 32 seconds with the crowd cap of 60).

**Environment variables the production deployment sets** (names only; values live in the Vercel project, the keys as sensitive variables for Production only):

- Keys: `COINGECKO_API_KEY`, `HELIUS_API_KEY`, `HEALTH_TOKEN` (any long random string; send it in `x-health-token` to read the budget counters from `/api/health`), and `BLOB_READ_WRITE_TOKEN` (added by connecting the private Blob store). Connecting the store adds that token as a readable variable for Production, Preview and Development; after connecting, limit it to Production and make it sensitive (in the project's environment variables, or with `PATCH /v9/projects/{project}/env/{id}` and `{"target":["production"],"type":"sensitive"}`), so a preview deploy, `vercel dev` or `vercel env pull` never gets read and write access to the production store. Preview deploys then run without shared state; give them a store of their own if they need it.
- Site: `PUBLIC_ORIGIN` (the production URL), `ALLOWED_HOSTS` (other host names of the project, comma separated), `FUNCTION_MAX_SECONDS=800` (must match `maxDuration` in `vercel.json`), `NODEJS_HELPERS=0` (turns off Vercel's request helpers, so the function reads the plain request the way `npm start` does).
- Budget: `CG_RPM`, `CG_DAILY_CAP`, `CG_MONTHLY_CAP`, `CG_LIFETIME_CAP`, `CG_USED_BEFORE` (calls made before the deployment started counting), `CG_BUDGET_OVERRIDE=0`, `COHORT_CAP=60`, `CALLS_PER_ANALYSIS`, `ANALYSES_PER_IP_PER_HOUR` (8 on the live demo while it is judged: people behind one office or event network share an address, and `ANALYSES_PER_IP_PER_DAY`, `ANALYSES_PER_HOUR` and `CG_DAILY_CAP` still cap the spending), `ANALYSES_PER_IP_PER_DAY`, `ANALYSES_PER_HOUR`.
- Leave `TRUST_PROXY` unset on Vercel: it then reads 1, which keys every per visitor limit on the address Vercel's proxy puts in `x-forwarded-for`.

Set a key without it showing in a shell history or a log: have a small script read it from `.env` and write it to the stdin of `npx vercel env add NAME production --sensitive`, never as an argument. Deploy from the project folder with `npx vercel@latest deploy --prod` (the build runs `npm ci` and `scripts/vercel-build.mjs`).

**One CoinGecko key, two counters.** The deployment counts its calls in the Blob store; `npm start`, `npm run verify`, `snapshot` and `analyze` on your machine count theirs in `data/usage.json`. Neither sees the other's calls on its own. After local runs, `npm run usage:sync` (with the store's read and write token in `BLOB_READ_WRITE_TOKEN` for that one command; the project variable is sensitive, so `vercel env pull` does not give it) adds the local calls made since the last sync to the shared counter and copies the joint totals back, so the caps on both sides count every call. The first sync takes one number, the local total when the deployment started counting (its `CG_USED_BEFORE`): `npm run usage:sync 3587`.

What stays per instance, honestly: the sliding rate windows in memory (the shared ones are fixed windows, so a visitor can get up to twice a limit across a window border), the Jupiter, Solana and image limits, the job line (`MAX_RUNNING`, `QUEUE_MAX`), the in flight request sharing and the CoinGecko disk cache. The caps are checked against the shared counters read at most 5 seconds earlier, so analyses running at the same moment on several instances can pass a cap by up to one analysis each (`CALLS_PER_ANALYSIS`). If the store cannot be reached, the per instance limits still apply and the last counts read are kept.

## Configuration

See `.env.example`, where every setting is explained. Besides the two keys: `PORT` (default 8821), `HOST` (the address the server listens on, 127.0.0.1 by default; 0.0.0.0 exposes it to the network and belongs only behind the reverse proxy setup under `TRUST_PROXY`), `SOLANA_RPC_URL` (any other RPC), `PUBLIC_ORIGIN` (absolute links in Actions and share cards), `COHORT_CAP` (wallets followed per analysis, 60 by default), the CoinGecko budget (`CG_RPM`, `CG_DAILY_CAP`, `CG_MONTHLY_CAP`, `CG_LIFETIME_CAP`), rate limits for analyses, lookups, quotes, swaps and streams, `ALLOWED_HOSTS`, `ALLOWED_ORIGINS` (extra sites allowed to start analyses and build swaps; each one widens the same site check), `TRUST_PROXY` for running behind a reverse proxy, the job queue (`MAX_RUNNING`, `QUEUE_MAX`), and how long the disk cache and stored results are kept. Tune the limits to your CoinGecko budget before a public deploy.

## License

MIT, see [LICENSE](LICENSE). Data from [CoinGecko](https://www.coingecko.com). Sell quotes from Jupiter. Not financial advice.
