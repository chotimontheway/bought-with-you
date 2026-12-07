// Repository hygiene: no dash characters the copy rules forbid, no "--" used as punctuation, secrets ignored by
// git, the example env file empty, and the real keys (when this checkout has them) in no shipped file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const DASH = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`);
const SKIP = new Set(['node_modules', '.git', 'cache', 'results']);
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const rel = p => path.relative(root, p).split(path.sep).join('/');
const files = walk(root).filter(p => !['.env', 'usage.json'].includes(path.basename(p)) && !/\.(png|jpe?g|webp|woff2?|ico)$/i.test(p));
const textOf = p => (p.endsWith('.gz') ? zlib.gunzipSync(fs.readFileSync(p)).toString('utf8') : fs.readFileSync(p, 'utf8'));

test('no em dash or en dash anywhere in the project (code, copy, data, fixtures)', () => {
  const bad = files.filter(p => DASH.test(textOf(p))).map(rel);
  assert.deepEqual(bad, []);
});

test('no double hyphen used as punctuation', () => {
  const bad = files.filter(p => !p.endsWith('.gz') && /(^|[^\w-])--(\s|$)/m.test(textOf(p).replace(/^\s*--[\w-]+.*$/gm, ''))).map(rel);
  assert.deepEqual(bad, []);
});

test('secrets are ignored and the example env file holds no values for keys', () => {
  const gi = fs.readFileSync(path.join(root, '.gitignore'), 'utf8').split(/\r?\n/);
  for (const k of ['.env', '*.keypair.json', 'id.json', 'data/cache/', 'data/usage.json']) assert.ok(gi.includes(k), k);
  const ex = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  assert.match(ex, /^COINGECKO_API_KEY=$/m);
  assert.match(ex, /^HELIUS_API_KEY=$/m);
});

test('the real keys appear in no shipped file', () => {
  let env = '';
  try { env = fs.readFileSync(path.join(root, '.env'), 'utf8'); } catch { /* no keys in this checkout */ }
  const keys = ['COINGECKO_API_KEY', 'HELIUS_API_KEY'].map(k => ((env.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1] || '').trim()).filter(v => v.length >= 8);
  for (const p of files) { const t = textOf(p); for (const k of keys) assert.ok(!t.includes(k), `a key is in ${rel(p)}`); }
  // and the browser never gets the CoinGecko host or key header
  for (const p of files.filter(f => rel(f).startsWith('public/'))) assert.ok(!/x-cg-pro-api-key|pro-api\.coingecko\.com/.test(textOf(p)), rel(p));
});
