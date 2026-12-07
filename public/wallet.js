// Wallet Standard, app side, with no dependencies. Phantom, Solflare and Backpack register themselves through
// these events. We read the address only; the one transaction (an optional sell) is shown first and signed
// by the user in their wallet.
const CHAIN = 'solana:mainnet';
const wallets = new Set();
const listeners = new Set();
let current = null; // { wallet, account }

const supported = w => w && w.features && w.features['standard:connect'] && w.features['solana:signAndSendTransaction'] && (w.chains || []).includes(CHAIN);

function register(...list) {
  const added = list.filter(supported);
  for (const w of added) wallets.add(w);
  if (added.length) emit();
  return () => { for (const w of added) wallets.delete(w); emit(); };
}
const api = Object.freeze({ register });
window.addEventListener('wallet-standard:register-wallet', e => { try { e.detail(api); } catch { /* a broken wallet must not break the page */ } });
try { window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: api })); } catch { /* old browser */ }

function emit() { for (const fn of listeners) { try { fn(state()); } catch { /* listener error */ } } }
export const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const list = () => [...wallets];
export const state = () => ({ wallets: list(), address: current ? current.account.address : null, name: current ? current.wallet.name : null, icon: current ? current.wallet.icon : null });

export async function connect(wallet, { silent = false } = {}) {
  const res = await wallet.features['standard:connect'].connect(silent ? { silent: true } : undefined);
  const account = (res && res.accounts && res.accounts[0]) || (wallet.accounts && wallet.accounts[0]);
  if (!account) throw new Error('The wallet did not share an address.');
  current = { wallet, account };
  try { sessionStorage.setItem('bwy-wallet', wallet.name); } catch { /* storage blocked */ }
  const ev = wallet.features['standard:events'];
  if (ev && !wallet._bwyWatch) {
    wallet._bwyWatch = ev.on('change', ({ accounts }) => {
      if (!current || current.wallet !== wallet || !accounts) return;
      if (!accounts.length) current = null; else current = { wallet, account: accounts[0] };
      emit();
    });
  }
  emit();
  return account.address;
}

export async function disconnect() {
  const w = current && current.wallet;
  current = null;
  try { sessionStorage.removeItem('bwy-wallet'); } catch { /* storage blocked */ }
  emit();
  if (w && w.features['standard:disconnect']) { try { await w.features['standard:disconnect'].disconnect(); } catch { /* already gone */ } }
}

// reconnect quietly after a reload if the user connected in this tab before
export async function restore() {
  let name = null;
  try { name = sessionStorage.getItem('bwy-wallet'); } catch { return; }
  if (!name) return;
  const w = list().find(x => x.name === name);
  if (w) { try { await connect(w, { silent: true }); } catch { /* the user has to click again */ } }
}

// Section: signing. The bytes come from our server (a Jupiter swap paid by this wallet) and go straight to the
// wallet, which shows its own confirmation. Returns the signature as base58.
export async function signAndSend(base64) {
  if (!current) throw new Error('Connect your wallet first.');
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const f = current.wallet.features['solana:signAndSendTransaction'];
  const out = await f.signAndSendTransaction({ account: current.account, chain: CHAIN, transaction: bytes });
  const first = Array.isArray(out) ? out[0] : out;
  if (!first || !first.signature) throw new Error('The wallet did not return a signature.');
  return base58(first.signature);
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let zeros = 0;
  while (zeros < b.length && b[zeros] === 0) zeros++;
  const digits = [];
  for (let i = zeros; i < b.length; i++) {
    let carry = b[i];
    for (let j = 0; j < digits.length; j++) { carry += digits[j] << 8; digits[j] = carry % 58; carry = (carry / 58) | 0; }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  return '1'.repeat(zeros) + digits.reverse().map(d => ALPHABET[d]).join('');
}
