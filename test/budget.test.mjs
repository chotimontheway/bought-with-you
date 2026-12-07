// The CoinGecko budget: the lifetime counter refuses new calls at the cap before any request is made, and the
// usage file adds up calls from several processes instead of overwriting them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bwy-budget-'));
const month = new Date().toISOString().slice(0, 7);
fs.writeFileSync(path.join(dataDir, 'usage.json'), JSON.stringify({ total: 15000, month, cg: 40, helius: 0, jup: 0 }));
process.env.BWY_DATA_DIR = dataDir;
process.env.BWY_FIXTURES = '';
process.env.CG_FIXTURES = '';
process.env.BWY_NO_DOTENV = '1';
process.env.COINGECKO_API_KEY = 'test-key-not-real';
process.env.CG_LIFETIME_CAP = '15000';
process.env.CG_BUDGET_OVERRIDE = '0';

const { cg, budgetProblem, CgError } = await import('../src/coingecko.mjs');
const { addUsage, flushUsage, getUsage } = await import('../src/util.mjs');

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

test('at the lifetime cap every new CoinGecko call is refused without a request', async () => {
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = async () => { fetched++; throw new Error('no network in tests'); };
  try {
    assert.equal(budgetProblem(), 'lifetime');
    await assert.rejects(cg('/onchain/networks/solana/tokens/x'), e => e instanceof CgError && e.code === 'budget' && e.status === 503);
    assert.equal(fetched, 0);
  } finally { globalThis.fetch = realFetch; }
});

test('usage from two processes adds up', () => {
  const file = path.join(dataDir, 'usage.json');
  addUsage('cg', 3);
  // another process writes in between
  const other = JSON.parse(fs.readFileSync(file, 'utf8'));
  other.total += 5; other.cg += 5;
  fs.writeFileSync(file, JSON.stringify(other));
  flushUsage();
  const u = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(u.total, 15008);
  assert.equal(u.cg, 48);
  assert.equal(getUsage().total, 15008);
});
