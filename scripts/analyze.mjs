// Runs one analysis from the command line and prints the main numbers (spends live CoinGecko calls unless cached).
//   node scripts/analyze.mjs <wallet|token> <mint> [--minute <unix>] [--tx <signature>] [--window 60|300|900] [--cap N] [--out file.json]
import fs from 'node:fs';
import { config } from '../src/config.mjs';
import { analyze, normalizeInput, resultId } from '../src/analyze.mjs';
import { usageScope } from '../src/coingecko.mjs';
import { flushUsage, getUsage } from '../src/util.mjs';
import { fmtUsd, fmtSol } from '../src/headline.mjs';

const args = process.argv.slice(2);
const flag = k => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : null; };
const [w, mint] = args;
if (!mint) { console.log('Usage: node scripts/analyze.mjs <wallet|token> <mint> [--minute <unix>] [--tx <sig>] [--window 60] [--cap N] [--out file.json]'); process.exit(1); }
const inp = normalizeInput({ wallet: w === 'token' ? null : w, mint, minute: flag('minute'), buyTx: flag('tx'), window: flag('window') || 60 }, +(flag('cap') || config.cohortCap));
const usage = { cg: 0, cached: 0, rpc: 0, jup: 0 };
const t0 = Date.now();
const r = await usageScope.run(usage, () => analyze(inp, { emit: (type, d) => { if (type === 'step') process.stdout.write(`  ${d.label}${d.total ? ` ${d.done}/${d.total}` : ''}\n`); } }));
r.id = resultId(inp);
r.usage = { cgCalls: usage.cg, cached: usage.cached, heliusCalls: usage.rpc, jupiterCalls: usage.jup };
const c = r.crowd;
console.log('\n' + r.headline + '\n');
console.log('buy', new Date(r.buy.t * 1000).toISOString(), 'usd', r.buy.usd, 'tokens', r.buy.tokens, 'minutes after launch', r.buy.minutesAfterLaunch?.toFixed(1));
console.log('crowd', { size: c.size, followed: c.followed, bots: c.bots, people: c.people, soldAll: c.soldAll, soldPart: c.soldPart, holding: c.holding, moved: c.moved, unknown: c.unknown, medianMin: c.medianMinutesToExit?.toFixed(2), medianX: c.medianExitMultiple?.toFixed(3), ahead: c.cameOutAhead });
if (r.you) console.log('you', { fate: r.you.fate, usdIn: r.you.usdIn?.toFixed(2), usdOut: r.you.usdOut?.toFixed(2), balance: r.you.balance, sellNow: r.you.sellNow && `${fmtSol(r.you.sellNow.sol)} / ${fmtUsd(r.you.sellNow.usd)}${r.you.sellNow.estimate ? ' (estimate)' : ''}`, spot: r.you.valueNowSpot?.toFixed(2), ifHeld: r.you.ifYouHeld && fmtUsd(r.you.ifYouHeld.usd), ifSoldWithThem: r.you.ifYouSoldWithThem && fmtUsd(r.you.ifYouSoldWithThem.usd), timing: r.you.timing, trades: r.you.trades });
if (r.queue) { console.log('queue', r.queue.counts, r.queue.sentence); for (const s of r.queue.scenarios) console.log('  ', s.key, 'ahead', s.aheadCount, 'you get', fmtSol(s.you.sol), s.you.estimate ? '(estimate)' : '', s.ahead ? `they get ${fmtSol(s.ahead.sol)}` : ''); }
else console.log('queue hidden:', r.queueHidden);
console.log('pools', r.pools.map(p => `${p.dex} ${p.quote} ${p.quoteBalance?.toFixed(3)}`).join('; '), 'solUsd', r.solUsd);
console.log('notes', r.notes);
console.log('usage', r.usage, 'seconds', ((Date.now() - t0) / 1000).toFixed(1));
const out = flag('out');
if (out) fs.writeFileSync(out, JSON.stringify(r, null, 1));
flushUsage();
console.log('CoinGecko calls used so far (lifetime)', getUsage().total);
