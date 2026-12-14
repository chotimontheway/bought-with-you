// Joins the two CoinGecko call counters that use the same key: the local one (data/usage.json, counted by npm
// start, verify, snapshot and analyze on this machine) and the one the Vercel deployment keeps in its shared
// Blob store. After a sync both hold the joint totals (lifetime, this month, today), so the caps on both sides
// count every call.
//
// joint = local + (shared - base), where base is the part of the shared counts that the local file already
// holds: at the first sync, the deployment's CG_USED_BEFORE (its starting total, which came from this machine);
// after that, the joint totals of the last sync (kept in data/usage.json as syncBase).
//
// Needs BLOB_READ_WRITE_TOKEN in the environment (the project's Blob store token; never printed here).
//   npm run usage:sync 3587       (the first time: the deployment's CG_USED_BEFORE)
//   npm run usage:sync            (after that)
import fs from 'node:fs';
import path from 'node:path';

if (!process.env.BLOB_READ_WRITE_TOKEN) { console.log('Set BLOB_READ_WRITE_TOKEN (the Blob store token of the Vercel project) to sync.'); process.exit(1); }
const { config } = await import('../src/config.mjs');
// only the usage record is read and written here: results and rate windows stay local
const { blobBackend, setBackend, updateShared, rollUsage } = await import('../src/shared.mjs');
setBackend(blobBackend());

const file = path.join(config.dataDir, 'usage.json');
let local = {};
try { local = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { local = {}; }
const today = new Date().toISOString().slice(0, 10), month = today.slice(0, 7);
const arg = process.argv.slice(2).find(a => /^\d+$/.test(a));
const base = local.syncBase || (arg != null ? { total: +arg, month, cg: 0, day: today, cgDay: 0 } : null);
if (!base) { console.log('First sync: give the deployment\'s CG_USED_BEFORE, for example npm run usage:sync 3587.'); process.exit(1); }
const L = { total: +local.total || 0, cg: local.month === month ? +local.cg || 0 : 0, cgDay: local.day === today ? +local.cgDay || 0 : 0 };
const B = { total: +base.total || 0, cg: base.month === month ? +base.cg || 0 : 0, cgDay: base.day === today ? +base.cgDay || 0 : 0 };

let joint = null;
await updateShared('usage/state.json', u => {
  const x = rollUsage(u, config.cgUsedBefore);
  joint = { total: L.total + Math.max(0, x.total - B.total), cg: L.cg + Math.max(0, x.cg - B.cg), cgDay: L.cgDay + Math.max(0, x.cgDay - B.cgDay) };
  // a counter never goes down
  joint = { total: Math.max(joint.total, x.total), cg: Math.max(joint.cg, x.cg), cgDay: Math.max(joint.cgDay, x.cgDay) };
  return { ...x, ...joint };
});
const syncBase = { ...joint, month, day: today };
const next = { ...local, ...joint, month, day: today, syncBase };
delete next.synced;
fs.writeFileSync(file + '.tmp', JSON.stringify(next));
fs.renameSync(file + '.tmp', file);
console.log(`both counters now hold ${joint.total} CoinGecko calls in all, ${joint.cg} this month, ${joint.cgDay} today`);
