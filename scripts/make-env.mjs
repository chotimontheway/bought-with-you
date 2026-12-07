// Writes .env for this project from the two keys in a Rug Detective checkout. Prints only how many keys
// it wrote, never the keys. Usage: node scripts/make-env.mjs [path to the other .env, default ../rug-detective/.env]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// default: a Rug Detective checkout next to this one
const source = process.argv[2] || path.join(ROOT, '..', 'rug-detective', '.env');
const target = path.join(ROOT, '.env');
const KEYS = ['COINGECKO_API_KEY', 'HELIUS_API_KEY'];

let text;
try { text = fs.readFileSync(source, 'utf8'); } catch { console.error('could not read the source .env'); process.exit(1); }
const splitLines = s => s.split(/\r?\n/);
// a KEY=value line for key k (spaces around the name allowed)
const entry = (line, k) => { const t = line.trim(); return t.startsWith(k) && t.slice(k.length).trim().startsWith('='); };
const read = k => {
  const line = splitLines(text).find(l => entry(l, k));
  return line ? line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '') : '';
};
const found = KEYS.map(k => [k, read(k)]).filter(([, v]) => v);

// keep any other settings already in .env; replace only the two keys
const lines = splitLines(fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8'));
for (const [k, v] of found) {
  const i = lines.findIndex(l => entry(l, k));
  if (i >= 0) lines[i] = `${k}=${v}`; else lines.push(`${k}=${v}`);
}
fs.writeFileSync(target, lines.join('\n').replace(/\n*$/, '\n'), { mode: 0o600 });
console.log(`wrote .env with ${found.length} keys`);
