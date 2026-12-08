// Runs every test/*.test.mjs with the built-in test runner. The files are listed here because a glob
// argument to node --test needs Node 21 or newer, and a bare `node --test` would walk data/cache.
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const files = readdirSync(new URL('../test/', import.meta.url)).filter(f => f.endsWith('.test.mjs')).sort().map(f => 'test/' + f);
// extra arguments (such as a test name pattern) go before the files, where node reads them
const r = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { stdio: 'inherit', cwd: root });
process.exit(r.status ?? 1);
