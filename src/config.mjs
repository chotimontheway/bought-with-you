// Loads .env (if present) and exposes typed settings. Keys stay on the server side only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(ROOT, '.env');
// variables already set in the environment win over .env (tests rely on that)
if (fs.existsSync(envFile) && !process.env.BWY_NO_DOTENV) process.loadEnvFile(envFile);

const num = (v, d) => (v === undefined || v === '' || isNaN(+v) ? d : +v);
const env = process.env;
// Running as a Vercel Function: the project folder is read only (only /tmp can be written), each instance has
// its own memory, and requests reach us through Vercel's proxy, which sets x-forwarded-for itself.
const serverless = env.VERCEL === '1' || env.BWY_SERVERLESS === '1';
// the host names Vercel gives this deployment (its own URL, the branch URL and the production domain)
const vercelHosts = serverless ? [env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL].map(s => String(s || '').trim().toLowerCase()).filter(Boolean) : [];

export const config = {
  cgKey: env.COINGECKO_API_KEY || '',
  cgRpm: num(env.CG_RPM, 250),
  cgMonthlyCap: num(env.CG_MONTHLY_CAP, 15000),
  cgLifetimeCap: num(env.CG_LIFETIME_CAP, 15000),
  // CoinGecko calls per UTC day, server wide: a day of heavy (or abusive) traffic stops here
  cgDailyCap: num(env.CG_DAILY_CAP, 3000),
  cgBudgetOverride: env.CG_BUDGET_OVERRIDE === '1',
  heliusKey: env.HELIUS_API_KEY || '',
  rpcUrl: env.SOLANA_RPC_URL || '',
  rpcRps: num(env.SOLANA_RPC_RPS, 5),
  jupBase: (env.JUP_BASE || 'https://lite-api.jup.ag/swap/v1').replace(/\/+$/, ''),
  jupRps: num(env.JUP_RPS, 1),
  port: num(env.PORT, 8821),
  host: env.HOST || '127.0.0.1',
  publicOrigin: (env.PUBLIC_ORIGIN || (serverless && env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : `http://localhost:${num(env.PORT, 8821)}`)).replace(/\/+$/, ''),
  serverless,
  // the longest one function call may run (vercel.json functions maxDuration); an analysis stops before it
  functionMaxSeconds: num(env.FUNCTION_MAX_SECONDS, 800),
  // CoinGecko calls this project made before the shared counters existed (the lifetime cap counts them)
  cgUsedBefore: num(env.CG_USED_BEFORE, 0),
  // the budget counters in /api/health for a request that sends this token (serverless has no "this machine")
  healthToken: env.HEALTH_TOKEN || '',
  cohortCap: Math.max(1, Math.min(300, num(env.COHORT_CAP, 60))),
  // limits on our own API
  // new analyses per visitor per hour (a small share of the server wide number below)
  analysesPerIpPerHour: num(env.ANALYSES_PER_IP_PER_HOUR, 4),
  // and per visitor per UTC day, so one address cannot spend most of CG_DAILY_CAP (about 75 calls an analysis)
  analysesPerIpPerDay: num(env.ANALYSES_PER_IP_PER_DAY, 12),
  // a bigger crowd cap costs more calls per analysis, so the default hourly limit goes down with it
  analysesPerHour: num(env.ANALYSES_PER_HOUR, num(env.COHORT_CAP, 60) > 100 ? 10 : 20),
  // live CoinGecko calls one analysis may spend; past it, crowd wallets are no longer followed further (an old
  // buy can need several 30 day windows per wallet) and the result says how many were cut short
  callsPerAnalysis: Math.max(20, num(env.CALLS_PER_ANALYSIS, 250)),
  // wallet lookups (token list, buy list) and exit queue checks per hour, server wide
  lookupsPerHour: num(env.LOOKUPS_PER_HOUR, 120),
  // wallet lookups per visitor in 10 minutes (a small share of the hourly server wide number)
  lookupsPerIp10Min: num(env.LOOKUPS_PER_IP_10MIN, 8),
  // and per visitor per day (a lookup is up to about 8 CoinGecko calls)
  lookupsPerIpPerDay: num(env.LOOKUPS_PER_IP_PER_DAY, 60),
  queueChecksPerHour: num(env.QUEUE_CHECKS_PER_HOUR, 30),
  // crowd check-ins per hour, server wide (each is one Solana read per 100 wallets and about one CoinGecko call)
  pulsesPerHour: num(env.PULSES_PER_HOUR, 120),
  // sell quotes per minute, server wide (Jupiter allows about one a second)
  quotesPerMinute: num(env.QUOTES_PER_MINUTE, 60),
  // swap builds and transaction status checks per minute, server wide
  swapsPerMinute: num(env.SWAPS_PER_MINUTE, 30),
  txChecksPerMinute: num(env.TX_CHECKS_PER_MINUTE, 60),
  // token image fetches per minute that miss the disk cache, server wide
  imgFetchesPerMinute: num(env.IMG_FETCHES_PER_MINUTE, 120),
  // open progress streams per visitor
  streamsPerIp: num(env.STREAMS_PER_IP, 5),
  // Host headers this server answers besides localhost, 127.0.0.1 and the PUBLIC_ORIGIN host (comma separated)
  allowedHosts: [...(env.ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean), ...vercelHosts],
  // sell quote estimates from CoinGecko pool data when Jupiter has no answer, per hour, server wide
  quoteFallbacksPerHour: num(env.QUOTE_FALLBACKS_PER_HOUR, 60),
  queueMax: num(env.QUEUE_MAX, 5),
  maxRunning: num(env.MAX_RUNNING, 2),
  // replay recorded responses only (tests); never touches the network when set
  fixtures: env.BWY_FIXTURES || env.CG_FIXTURES || '',
  // fixed clock for analyses (tests replaying fixtures only)
  fixedNow: num(env.BWY_NOW, 0) || null,
  // record every external response into this file (used once by the snapshot run to make test fixtures)
  record: env.BWY_RECORD || '',
  // count calls in the usage counters while replaying fixtures (tests of the shared counters only)
  countFixtures: env.BWY_COUNT_FIXTURES === '1',
  // browser origins allowed to start analyses besides the server's own host
  allowedOrigins: (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
  // 1 only when the server is reachable through a reverse proxy alone: rate limits then key on x-forwarded-for
  // on Vercel every request comes through its proxy, so this is on unless TRUST_PROXY=0 says otherwise
  trustProxy: env.TRUST_PROXY === '1' || (serverless && env.TRUST_PROXY !== '0'),
  // reverse proxies in a row in front of the server (the client address is this many entries from the right)
  trustProxyHops: Math.max(1, num(env.TRUST_PROXY_HOPS, 1)),
  // the budget counters in /api/health: 1 shows them to requests from this machine, 0 never; unset shows them
  // only while PUBLIC_ORIGIN is a local address (a public site behind a proxy never shows them by accident)
  healthDetails: env.HEALTH_DETAILS === '1' ? true : env.HEALTH_DETAILS === '0' ? false : null,
  // days a CoinGecko answer stays in the disk cache before the server deletes it
  cacheMaxDays: num(env.CACHE_MAX_DAYS, 14),
  // days a stored analysis result (data/results) is kept before the server deletes it; 0 keeps them for good
  resultsMaxDays: num(env.RESULTS_MAX_DAYS, 30),
  // serverless: /tmp, the only place a function can write (per instance, gone when the instance stops)
  dataDir: env.BWY_DATA_DIR ? path.resolve(env.BWY_DATA_DIR) : serverless ? path.join(os.tmpdir(), 'bwy-data') : path.join(ROOT, 'data'),
};

export const dirs = {
  cache: path.join(config.dataDir, 'cache'),
  cg: path.join(config.dataDir, 'cache', 'cg'),
  img: path.join(config.dataDir, 'cache', 'img'),
  results: path.join(config.dataDir, 'results'),
  // examples ship with the repo, so they are read from the project even when BWY_DATA_DIR points elsewhere
  examples: env.BWY_EXAMPLES_DIR ? path.resolve(env.BWY_EXAMPLES_DIR) : path.join(ROOT, 'data', 'examples'),
};
// the examples ship read only with a serverless bundle; only the writable folders are created there
for (const [k, d] of Object.entries(dirs)) { if (k === 'examples' && serverless) continue; fs.mkdirSync(d, { recursive: true }); }

export const WSOL = 'So11111111111111111111111111111111111111112';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB';
export const QUOTES = { [WSOL]: 'SOL', [USDC]: 'USDC', [USDT]: 'USDT' };
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
