// Solana side: base58 (from Rug Detective seal.mjs), the ed25519 curve test (from Rug Detective solana.mjs),
// associated token account derivation, and a few RPC reads: mint info, token balances of many wallets
// in one getMultipleAccounts call per 100 wallets, and transaction status. No web3.js.
import crypto from 'node:crypto';
import { config, TOKEN_PROGRAM, TOKEN_2022 } from './config.mjs';
import { Limiter, sleep, addUsage, isAddress, isSignature } from './util.mjs';
import { replaying, replayGet, record, keyOf } from './fixtures.mjs';
import { usageScope } from './coingecko.mjs';

// base58 (Bitcoin alphabet, as Solana uses)
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ALPHA = new Map([...ALPHABET].map((c, i) => [c, BigInt(i)]));
export function base58Encode(bytes) {
  const b = Uint8Array.from(bytes);
  let n = 0n;
  for (const x of b) n = (n << 8n) | BigInt(x);
  let s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (let i = 0; i < b.length && b[i] === 0; i++) s = '1' + s;
  return s;
}
export function base58Decode(str) {
  if (typeof str !== 'string') throw new Error('not base58 text');
  let n = 0n;
  for (const ch of str) {
    const v = ALPHA.get(ch);
    if (v === undefined) throw new Error('not base58 text');
    n = n * 58n + v;
  }
  const out = [];
  while (n > 0n) { out.push(Number(n & 0xffn)); n >>= 8n; }
  for (let i = 0; i < str.length && str[i] === '1'; i++) out.push(0);
  return Buffer.from(out.reverse());
}
// a real 32 byte public key, not only base58 looking text
export const isPubkey = s => { if (!isAddress(s)) return false; try { return base58Decode(s).length === 32; } catch { return false; } };
// a real 64 byte transaction signature, not only base58 looking text of the right length
export const isTxSignature = s => { if (!isSignature(s)) return false; try { return base58Decode(s).length === 64; } catch { return false; } };

// A wallet's address is an ed25519 public key, a point on the curve. isOnCurve follows the runtime's test
// (curve25519-dalek decompression): with y read from the 32 bytes (top bit dropped), x^2 = (y^2 - 1) / (d y^2 + 1)
// must be a square mod p.
const P = 2n ** 255n - 19n;
const modp = x => ((x % P) + P) % P;
const powp = (b, e) => { let r = 1n; b = modp(b); while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; };
const D = modp(-121665n * powp(121666n, P - 2n));
export function isOnCurveBytes(b) {
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(b[i]);
  y = modp(y & (2n ** 255n - 1n));
  const yy = y * y % P;
  const u = modp(yy - 1n), v = modp(D * yy + 1n);
  const x2 = u * powp(v, P - 2n) % P;
  return x2 === 0n || powp(x2, (P - 1n) / 2n) === 1n;
}
export function isOnCurve(addr) {
  let b;
  try { b = base58Decode(addr); } catch { return null; }
  return b.length === 32 ? isOnCurveBytes(b) : null;
}

// Associated token account: PDA of [owner, token program, mint] under the ATA program.
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export function ata(owner, mint, tokenProgram = TOKEN_PROGRAM) {
  const seeds = [base58Decode(owner), base58Decode(tokenProgram), base58Decode(mint)];
  const prog = base58Decode(ATA_PROGRAM);
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash('sha256');
    for (const s of seeds) h.update(s);
    h.update(Uint8Array.of(bump)); h.update(prog); h.update(Buffer.from('ProgramDerivedAddress'));
    const b = h.digest();
    if (!isOnCurveBytes(b)) return base58Encode(b);
  }
  throw new Error('no associated token account address');
}

// Section: RPC
const rpcUrl = () => config.rpcUrl || (config.heliusKey ? `https://mainnet.helius-rpc.com/?api-key=${config.heliusKey}` : 'https://api.mainnet-beta.solana.com');
export const rpcMode = () => (config.rpcUrl ? 'custom' : config.heliusKey ? 'helius' : 'public');
const limiter = new Limiter({ rps: config.heliusKey || config.rpcUrl ? config.rpcRps : 1, concurrency: 3, name: 'rpc' });
export const rpcStats = { calls: 0 };

export async function rpc(method, params) {
  const key = keyOf(method, params);
  if (replaying()) return replayGet('rpc', key);
  for (let i = 0; i < 5; i++) {
    const res = await limiter.run(async () => {
      rpcStats.calls++; addUsage('helius');
      const s = usageScope.getStore(); if (s) s.rpc++;
      try {
        const r = await fetch(rpcUrl(), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20000) });
        if (r.status === 429) return { throttled: true };
        if (r.status >= 500) return { retry: true };
        return { body: await r.json() };
      } catch { return { retry: true }; }
    });
    if (res.throttled) { limiter.throttled(); await sleep(1500 * (i + 1)); continue; }
    if (res.retry) { await sleep(800 * (i + 1)); continue; }
    const body = res.body;
    if (body?.error) {
      if (body.error.code === 429 || /rate|too many/i.test(body.error.message || '')) { limiter.throttled(); await sleep(1500 * (i + 1)); continue; }
      const err = new Error(`RPC ${method}: ${body.error.message}`); err.code = body.error.code; throw err;
    }
    limiter.ok();
    const result = body?.result ?? null;
    record('rpc', key, result);
    return result;
  }
  throw new Error(`RPC ${method}: failed after retries`);
}

// short lived memory cache (balances and mint info: 60 s)
const memo = new Map();
async function cached(key, ttlMs, fn) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await fn();
  memo.set(key, { at: Date.now(), value });
  if (memo.size > 2000) for (const [k, v] of memo) if (Date.now() - v.at > ttlMs) memo.delete(k);
  return value;
}

// token program and decimals of a mint
export function getMint(mint) {
  return cached('mint:' + mint, 3600e3, async () => {
    const r = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
    const v = r?.value;
    if (!v) return null;
    const program = v.owner;
    if (program !== TOKEN_PROGRAM && program !== TOKEN_2022) return null;
    return { program, decimals: v.data?.parsed?.info?.decimals ?? null };
  });
}

// True when the address is a token mint (not a wallet): one Solana read, kept for an hour. A wallet pasted as a
// token, or the other way round, is told apart before any CoinGecko call is spent on it.
export function isMintAccount(address) {
  return cached('ismint:' + address, 3600e3, async () => {
    const r = await rpc('getAccountInfo', [address, { encoding: 'jsonParsed' }]);
    const v = r?.value;
    return !!(v && (v.owner === TOKEN_PROGRAM || v.owner === TOKEN_2022) && v.data?.parsed?.type === 'mint');
  });
}

// Token balances of many owners for one mint, read from their associated token accounts.
// Returns Map owner -> { raw: string, ui: number } (a missing account is 0). Tokens held in another
// account than the ATA read as 0; the fate rules allow for that.
export async function balances(owners, mint, program) {
  const list = [...new Set(owners.filter(isPubkey))];
  const out = new Map();
  const accounts = list.map(o => ata(o, mint, program));
  for (let i = 0; i < accounts.length; i += 100) {
    const chunk = accounts.slice(i, i + 100);
    const r = await cached('bal:' + mint + ':' + chunk.join(','), 60e3, () => rpc('getMultipleAccounts', [chunk, { encoding: 'jsonParsed' }]));
    (r?.value || []).forEach((acc, k) => {
      const owner = list[i + k];
      const ta = acc?.data?.parsed?.info;
      if (!acc || !ta) { out.set(owner, { raw: '0', ui: 0, account: chunk[k] }); return; }
      // an account at the derived address belongs to that owner by construction; check the mint anyway
      if (ta.mint !== mint) { out.set(owner, { raw: '0', ui: 0, account: chunk[k] }); return; }
      out.set(owner, { raw: String(ta.tokenAmount?.amount ?? '0'), ui: +(ta.tokenAmount?.uiAmountString ?? ta.tokenAmount?.uiAmount ?? 0), account: chunk[k] });
    });
  }
  return out;
}

// pending / confirmed / failed for a transaction signature
export async function txStatus(sig) {
  const r = await rpc('getSignatureStatuses', [[sig], { searchTransactionHistory: false }]);
  const s = r?.value?.[0];
  if (!s) return { status: 'pending' };
  if (s.err) return { status: 'failed', err: typeof s.err === 'string' ? s.err : JSON.stringify(s.err) };
  if (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized') return { status: 'confirmed', slot: s.slot };
  return { status: 'pending' };
}

// Reads the account keys of a serialized transaction (legacy or v0): used to check that a swap built by
// Jupiter is paid by and signed for the wallet that asked, before it goes to the browser.
function compactU16(buf, o) {
  let v = 0, shift = 0, b;
  do { b = buf[o++]; v |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
  return [v, o];
}
export function decodeTxKeys(base64) {
  const buf = Buffer.from(base64, 'base64');
  let [nSig, o] = compactU16(buf, 0);
  o += nSig * 64;
  const messageFirstByte = buf[o];
  const versioned = (buf[o] & 0x80) !== 0;
  const version = versioned ? buf[o] & 0x7f : 'legacy';
  if (versioned) o++;
  const header = { requiredSignatures: buf[o], readonlySigned: buf[o + 1], readonlyUnsigned: buf[o + 2] };
  o += 3;
  let nKeys; [nKeys, o] = compactU16(buf, o);
  const keys = [];
  for (let i = 0; i < nKeys; i++) { keys.push(base58Encode(buf.subarray(o, o + 32))); o += 32; }
  return { signatures: nSig, versioned, version, messageFirstByte, header, keys, feePayer: keys[0] || null };
}

export const solscanTx = sig => `https://solscan.io/tx/${sig}`;
export const solscanAccount = a => `https://solscan.io/account/${a}`;
