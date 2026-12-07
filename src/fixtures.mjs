// Record and replay of external responses (CoinGecko, Solana RPC, Jupiter).
// BWY_RECORD=<file.json.gz>: every live answer is also stored in that file (the snapshot run uses it once
// to make the end to end test fixtures). BWY_FIXTURES=<file.json.gz or dir>: answers come only from the
// recording and the network is never touched; a request that was not recorded is an error.
// Recorded bodies never contain a key: keys travel only in request headers or the RPC URL, which are not stored.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { config } from './config.mjs';

export class FixtureMiss extends Error { constructor(kind, key) { super(`not in fixtures: ${kind} ${String(key).slice(0, 160)}`); this.status = 404; this.fixtureMiss = true; } }

const readBundle = file => {
  const buf = fs.readFileSync(file);
  const text = file.endsWith('.gz') ? zlib.gunzipSync(buf).toString('utf8') : buf.toString('utf8');
  return JSON.parse(text);
};

let replay = null;
function loadReplay() {
  if (replay || !config.fixtures) return replay;
  const p = path.resolve(config.fixtures);
  const merged = { meta: {}, cg: {}, rpc: {}, jup: {} };
  const files = fs.statSync(p).isDirectory() ? fs.readdirSync(p).filter(f => /\.json(\.gz)?$/.test(f)).map(f => path.join(p, f)) : [p];
  for (const f of files) {
    const b = readBundle(f);
    Object.assign(merged.meta, b.meta || {});
    for (const k of ['cg', 'rpc', 'jup']) Object.assign(merged[k], b[k] || {});
  }
  replay = merged;
  return replay;
}

export const replaying = () => !!config.fixtures;
export const fixtureMeta = () => (loadReplay() || {}).meta || {};

export function replayGet(kind, key) {
  const r = loadReplay();
  if (!r) return undefined;
  if (!(key in r[kind])) throw new FixtureMiss(kind, key);
  return r[kind][key];
}

// Shorten long decimal strings to the shortest text that parses to the same number, and drop trade fields
// the app never reads, so a recording stays small. Parsing the result gives exactly the same values.
const TRADE_KEEP = ['block_number', 'block_timestamp', 'tx_hash', 'tx_from_address', 'kind', 'from_token_address', 'to_token_address', 'from_token_amount', 'to_token_amount', 'price_from_in_usd', 'price_to_in_usd', 'volume_in_usd', 'pool_address', 'pool_dex', 'is_anomalous'];
const shortNum = v => (typeof v === 'string' && /^-?\d+\.\d{12,}$/.test(v) ? String(+v) : v);
export function compact(body) {
  if (!body || typeof body !== 'object') return body;
  if (Array.isArray(body.data) && body.data[0] && body.data[0].type === 'trade') {
    return { data: body.data.map(d => ({ type: 'trade', attributes: Object.fromEntries(TRADE_KEEP.map(k => [k, shortNum(d.attributes[k])])) })), meta: body.meta };
  }
  return body;
}

const rec = { meta: {}, cg: {}, rpc: {}, jup: {} };
let dirty = false;
export function record(kind, key, value) {
  if (!config.record) return;
  rec[kind][key] = kind === 'cg' ? compact(value) : value;
  dirty = true;
}
export function recordMeta(meta) { if (config.record) { Object.assign(rec.meta, meta); dirty = true; } }
export function saveRecording() {
  if (!config.record || !dirty) return;
  const file = path.resolve(config.record);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(rec);
  fs.writeFileSync(file, file.endsWith('.gz') ? zlib.gzipSync(text, { level: 9 }) : text);
  dirty = false;
}
process.on('exit', saveRecording);

export const keyOf = (...parts) => crypto.createHash('sha1').update(JSON.stringify(parts)).digest('hex');
