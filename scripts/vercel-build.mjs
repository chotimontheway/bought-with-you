// Build step for Vercel: the static files go to .vercel-static and are served by Vercel's CDN. index.html stays
// out, so the page itself (and every route of the single page app) reaches the function, which fills in the
// absolute share image links and answers unknown paths with a 404.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = path.join(root, 'public');
const to = path.join(root, '.vercel-static');
fs.rmSync(to, { recursive: true, force: true });
fs.cpSync(from, to, { recursive: true, filter: src => path.relative(from, src) !== 'index.html' });
let n = 0;
const count = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? count(path.join(d, e.name)) : n++; };
count(to);
console.log(`static files: ${n} copied to .vercel-static (index.html is served by the function)`);
