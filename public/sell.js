// Sell flow: preview a Jupiter quote, tick the box, then the wallet shows its own confirmation. We never sign
// and never hold keys; the server only builds the unsigned transaction for the connected wallet.
import { h, icon, api, fmtSol, fmtUsd, fmtTokens, fmtPct, term, solscan, announce, addrEl, routeNames } from './ui.js';
import * as wallet from './wallet.js';

const QUOTE_MAX_AGE = 30e3;

export function openSell(dlg, r, { onDone } = {}) {
  const sym = r.token.symbol || 'tokens';
  const decimals = r.token.decimals ?? 6;
  let balanceRaw = BigInt(r.you?.balanceRaw || '0');
  const st = { pct: 100, slip: 300, quote: null, quotedAt: 0, busy: false, phase: 'preview', seq: 0 };
  const amountRaw = () => (balanceRaw * BigInt(st.pct)) / 100n;
  const ui = (raw) => Number(raw) / 10 ** decimals;

  const pctChips = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': 'How much to sell' });
  for (const p of [25, 50, 100]) {
    const inp = h('input', { type: 'radio', name: 'sellpct', value: String(p), checked: p === st.pct });
    inp.addEventListener('change', () => { st.pct = p; requote(); });
    pctChips.append(h('label', { class: 'chip' }, inp, h('span', {}, `${p}%`)));
  }
  const slipChips = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': 'Slippage limit' });
  for (const b of [100, 300, 500]) {
    const inp = h('input', { type: 'radio', name: 'slip', value: String(b), checked: b === st.slip });
    inp.addEventListener('change', () => { st.slip = b; requote(); });
    slipChips.append(h('label', { class: 'chip' }, inp, h('span', {}, `${b / 100}%`)));
  }
  const quoteBox = h('div', { class: 'quote', 'aria-live': 'polite' });
  const agree = h('input', { type: 'checkbox' });
  const go = h('button', { type: 'button', class: 'btn btn-sun', disabled: true }, 'Review in wallet');
  const statusBox = h('div', { 'aria-live': 'polite' });
  const close = h('button', { type: 'button', class: 'icon-btn x', 'aria-label': 'Close' }, icon('close'));
  close.addEventListener('click', () => dlg.close());
  agree.addEventListener('change', sync);

  function sync() {
    const okQuote = st.quote && !st.quote.estimate && st.quote.outSol > 0;
    go.disabled = !agree.checked || !okQuote || st.busy || amountRaw() <= 0n;
  }
  function status(kind, ...kids) { statusBox.replaceChildren(h('div', { class: `status ${kind}`, role: kind === 'bad' ? 'alert' : null }, ...kids)); }

  async function requote() {
    const my = ++st.seq;
    st.quote = null; sync();
    quoteBox.replaceChildren(h('div', { class: 'sk sk-line' }), h('div', { class: 'sk sk-line' }));
    statusBox.replaceChildren();
    if (amountRaw() <= 0n) { quoteBox.replaceChildren(h('p', {}, 'There is nothing to sell in this wallet.')); return; }
    try {
      const { data } = await api(`/api/quote?mint=${r.mint}&amount=${amountRaw()}&slippageBps=${st.slip}`);
      if (my !== st.seq) return;
      // the age counts from when Jupiter made the quote (the server may answer from a 30 second cache)
      st.quote = data; st.quotedAt = Date.now() - Math.max(0, (data.serverTime || 0) - (data.quotedAt || data.serverTime || 0));
      renderQuote();
    } catch (e) {
      if (my !== st.seq) return;
      quoteBox.replaceChildren(h('p', {}, e.message || 'The quote could not be loaded.'));
    }
    sync();
  }
  function renderQuote() {
    const q = st.quote;
    if (q.noMoney) { quoteBox.replaceChildren(h('p', {}, q.message)); return; }
    if (q.estimate) {
      quoteBox.replaceChildren(h('div', { class: 'big' }, `${q.atMost ? 'at most' : 'about'} ${fmtSol(q.outSol)}`), h('p', {}, q.message || 'Rough estimate from the pool.'), h('p', {}, 'Selling from here needs a Jupiter route, so the button stays off for now.'));
      return;
    }
    quoteBox.replaceChildren(
      h('div', { class: 'big' }, `at least ${fmtSol(q.minOutSol)}`),
      h('p', {}, `You send ${fmtTokens(ui(amountRaw()))} ${sym}. You get at least ${fmtSol(q.minOutSol)}${q.minOutUsd != null ? ` (about ${fmtUsd(q.minOutUsd)})` : ''}, expected ${fmtSol(q.outSol)}.`),
      h('p', {}, term('Price impact', 'impact'), ` ${q.priceImpactPct != null ? fmtPct(q.priceImpactPct, { sign: false }) : 'unknown'}. `, term('Route', 'route'), `: ${q.route && q.route.length ? routeNames(q.route) : 'unknown'}. `, term('Slippage', 'slippage'), ` limit ${st.slip / 100}%.`),
      h('p', {}, 'Network fee: up to about 0.0002 SOL on top, shown exactly in your wallet.'));
  }

  async function review() {
    if (st.busy) return;
    // the sale is built for the analysed wallet; a different connected account would be asked to sign it
    if (wallet.state().address !== r.wallet) {
      status('bad', icon('alert'), 'The wallet connected now is not the one on this page, so nothing was sent. Switch back to that wallet to sell.');
      return;
    }
    if (Date.now() - st.quotedAt > QUOTE_MAX_AGE) {
      await requote();
      status('wait', 'The price was older than 30 seconds, so we fetched a new one. Check it and press the button again.');
      return;
    }
    st.busy = true; sync();
    status('wait', 'Building the transaction for your wallet...');
    let built;
    try {
      ({ data: built } = await api('/api/swap', { method: 'POST', body: { mint: r.mint, wallet: r.wallet, amount: String(amountRaw()), slippageBps: st.slip } }));
    } catch (e) {
      st.busy = false; sync();
      if (e.code === 'too_much' && e.body && e.body.balanceRaw) { balanceRaw = BigInt(e.body.balanceRaw); requote(); }
      status('bad', icon('alert'), e.message || 'The transaction could not be built.');
      return;
    }
    // the transaction rests on the quote the server fetched for it: it must be the amount you previewed, and not
    // pay out less than the preview said (half a percent of leeway); otherwise show the new numbers and stop
    const bq = built.quote || {};
    if (String(bq.inAmount) !== String(amountRaw()) || !(bq.minOutSol >= st.quote.minOutSol * 0.995)) {
      st.busy = false;
      st.quote = { ...bq, estimate: false, outUsd: null, minOutUsd: null };
      st.quotedAt = Date.now();
      agree.checked = false;
      renderQuote(); sync();
      status('bad', icon('alert'), 'The price moved since your preview, so nothing was sent to your wallet. These are the new numbers: check them, tick the box again and press the button.');
      return;
    }
    if (built.simulationError) {
      st.busy = false; sync();
      status('bad', icon('alert'), 'Jupiter says this sale would fail right now, so we stopped before your wallet. Try a smaller amount or a higher slippage limit.');
      return;
    }
    if (wallet.state().address !== r.wallet) {
      st.busy = false; sync();
      status('bad', icon('alert'), 'The wallet connected now is not the one on this page, so nothing was sent. Switch back to that wallet to sell.');
      return;
    }
    status('wait', 'Check your wallet: it shows the sale. Nothing happens until you approve it there.');
    let sig;
    try { sig = await wallet.signAndSend(built.transaction); }
    catch (e) {
      st.busy = false; sync();
      const msg = String(e && e.message || '');
      status('bad', icon('alert'), /reject|denied|cancel|declin/i.test(msg) ? 'You cancelled in your wallet. Nothing was sold.' : `The wallet did not send it: ${msg || 'unknown reason'}. Nothing was sold.`);
      return;
    }
    status('wait', 'Sent. Waiting for Solana to confirm...');
    announce('Sent. Waiting for Solana to confirm.');
    const link = h('a', { href: solscan('tx', sig), target: '_blank', rel: 'noopener' }, 'See it on Solscan');
    const t0 = Date.now();
    while (Date.now() - t0 < 90e3) {
      // every 3 seconds: 30 checks over the 90 seconds, inside the server's limit of 30 a minute per visitor
      await new Promise(res => setTimeout(res, 3000));
      if (!dlg.open) break;
      let s;
      try { ({ data: s } = await api('/api/tx/' + sig)); } catch { continue; }
      if (s.status === 'confirmed' || s.status === 'finalized') { status('ok', icon('check'), 'Sold. ', link); announce('Sold.'); st.busy = false; onDone && onDone(); return; }
      if (s.status === 'failed') { status('bad', icon('alert'), 'The sale failed on chain, so nothing was sold. ', link); st.busy = false; sync(); return; }
    }
    status('wait', 'Not confirmed yet. It may still land. ', link);
    st.busy = false; sync();
  }
  go.addEventListener('click', review);

  dlg.replaceChildren(h('div', { class: 'dlg-in' },
    h('div', { class: 'dlg-h' }, h('div', {}, h('h2', { id: 'sellTitle' }, `Sell ${sym}`), h('p', { class: 'muted small' }, 'You see the exact numbers first, and your wallet asks you again. From this wallet:'), addrEl(r.wallet, { label: 'wallet address' }), h('p', { class: 'muted small' }, `The token you sell (${sym}):`), addrEl(r.mint, { kind: 'token', label: 'token address' })), close),
    h('p', { class: 'small', style: { 'font-weight': '700', margin: '4px 0 8px' } }, 'Sell how much?'),
    pctChips,
    quoteBox,
    h('details', { class: 'adv' }, h('summary', {}, h('span', { class: 'chev', 'aria-hidden': 'true' }, icon('down')), 'Advanced: slippage limit'), slipChips),
    h('label', { class: 'check' }, agree, h('span', {}, 'I understand this sells my tokens.')),
    h('div', { class: 'actions' }, go, h('span', { class: 'hint' }, 'Not financial advice. We never move funds for you.')),
    statusBox));
  dlg.showModal();
  requote();
}
