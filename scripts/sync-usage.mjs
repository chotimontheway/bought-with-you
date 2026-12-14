// Joins the two CoinGecko call counters that use the same key: the local one (data/usage.json, counted by npm
// start, verify, snapshot and analyze on this machine) and the one the Vercel deployment keeps in its shared
// Blob store. Local calls made since the last sync are added to the shared record, and the local file then takes
// the shared totals, so the lifetime, monthly and daily caps on both sides count every call.
//
// Needs BLOB_READ_WRITE_TOKEN in the environment (the project's Blob store token; never printed here).
// The first sync needs one number: the local lifetime total at the moment the deployment started counting (its
// CG_USED_BEFORE). Later syncs remember where they stopped.
//   npm run usage:sync 3587       (the first time)
//   npm run usage:sync            (after that)
import fs from 'node:fs';
import path from 'node:path';

if (!process.env.BLOB_READ_WRITE_TOKEN) { console.log('Set BLOB_READ_WRITE_TOKEN (the Blob store token of the Vercel project) to sync.'); process.exit(1); }
// local runs share only the counter here: results and rate windows stay local
const { config } = await import('../src/config.mjs');
const { blobBackend, setBackend, updateShared, rollUsage } = await import('../src/shared.mjs');
setBackend(blobBackend());

const file = path.join(config.dataDir, 'usage.json');
let local = {};
try { local = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { local = {}; }
const total = +local.total || 0;
const arg = process.argv.slice(2).find(a => /^\d+$/.test(a));
const since = local.synced != null ? +local.synced : arg != null ? +arg : NaN;
if (!isFinite(since)) { console.log('First sync: give the local total when the deployment started counting (its CG_USED_BEFORE), for example npm run usage:sync 3587.'); process.exit(1); }
const add = Math.max(0, total - since);
const today = new Date().toISOString().slice(0, 10), month = today.slice(0, 7);
// calls counted locally today are at most what the local file has for today
const addDay = local.day === today ? Math.min(add, +local.cgDay || 0) : 0;
const addMonth = local.month === month ? Math.min(add, +local.cg || 0) : 0;

const shared = await updateShared('usage/state.json', u => {
  const x = rollUsage(u, config.cgUsedBefore);
  return add ? { ...x, total: x.total + add, cg: x.cg + addMonth, cgDay: x.cgDay + addDay } : x;
});
const next = { ...local, total: shared.total, month: shared.month, cg: shared.cg, day: shared.day, cgDay: shared.cgDay, synced: shared.total };
fs.writeFileSync(file + '.tmp', JSON.stringify(next));
fs.renameSync(file + '.tmp', file);
console.log(`added ${add} local CoinGecko calls to the shared counter; both now count ${shared.total} calls in all, ${shared.cg} this month, ${shared.cgDay} today`);
