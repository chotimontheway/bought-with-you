// Makes the demo film: dist/video/bwy-demo.mp4 (1920 by 1080, 30 frames a second, 2 min 19 s, H.264
// with AAC sound at -14 LUFS and a true peak under -1 dBTP).
//
//   node video/render.mjs                    the whole film
//   node video/render.mjs stills=3,15,40     pictures of those seconds and one sheet of them all, in
//                                            dist/video/stills
//
// How: the film is the production site (the "Live demo" address in README.md), filmed frame by frame in
// Chrome or Edge with no window, a fresh profile and downloads refused. The profile lives under FILM_TMP
// (default: dist/video/tmp/film, which git and Vercel ignore) and is deleted at the end, with FILM_TMP
// itself when this run made it. video/director.js runs every page on a
// film clock (so the site's own animations play at their real speed on screen) and draws the camera,
// the cursor, the captions and the highlights; the clicks are real clicks on the live site: an example
// on the home page, Replay, "Check on them now" (balances read on Solana at that moment) and Share.
// The hook, title, CoinGecko, Solana and closing scenes are drawn by video/cards.js.
//
// Every number on screen is one the live site shows: the cards take theirs from the live site's own
// answers (its examples, its pages and its Solana Action), read once before filming, and every number
// in a caption or a card is checked against the text of the live pages before it reaches the film (the
// render stops if one is not there). The endpoint list comes from README.md, the site's lines from
// public/index.html. The music (video/music.mjs) runs on the same clock (video/timeline.mjs). Needs
// ffmpeg on the PATH.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FPS, FRAMES, SCENES, MOMENTS, DURATION, cueFrame } from './timeline.mjs';
import { renderMusic } from './music.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist', 'video');
const tmp = path.join(out, 'tmp');
const filmTmp = process.env.FILM_TMP || path.join(tmp, 'film');
const madeFilmTmp = !fs.existsSync(filmTmp);
const LOUDNESS = -14; // LUFS, integrated
const PEAK_LIMIT = 0.79; // the limiter's first ceiling in sample values; lowered if the AAC goes over TRUE_PEAK
const TRUE_PEAK = -1; // dBTP, the most the AAC in the film may reach

const args = process.argv.slice(2);
const flag = name => {
  const i = args.findIndex(a => a.replace(/^-+/, '').split('=')[0] === name);
  if (i < 0) return null;
  return args[i].includes('=') ? args[i].slice(args[i].indexOf('=') + 1) : (args[i + 1] ?? '');
};
const stills = flag('stills')?.split(',').map(Number).filter(n => Number.isFinite(n) && n >= 0) ?? null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ffmpeg = list => { const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', ...list], { encoding: 'utf8', maxBuffer: 1 << 28 }); if (r.error) throw new Error(`ffmpeg did not start: ${r.error.message}`); return r; };
fs.mkdirSync(tmp, { recursive: true });
fs.mkdirSync(filmTmp, { recursive: true });
const t0 = Date.now();

// The fixed texts, read from README.md and the site's own page
const need = (m, what) => { if (!m) throw new Error(`the film could not find ${what}`); return m; };
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
const unhtml = s => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const LIVE = need(readme.match(/^Live demo: (https:\/\/\S+)$/m), 'the Live demo line of README.md')[1].replace(/\/$/, '');
const REPO = need(readme.match(/git clone (https:\/\/github\.com\/\S+?)\.git/), 'the clone URL in README.md')[1];
const NAME = unhtml(need(indexHtml.match(/<meta property="og:site_name" content="([^"]+)"/), 'the site name')[1]);
const TAGLINE = unhtml(need(indexHtml.match(/<p><strong>[^<]+<\/strong><br>([^<]+)<\/p>/), 'the footer line of public/index.html')[1]);
const footLis = [...need(indexHtml.match(/<ul class="foot-list">([\s\S]*?)<\/ul>/), 'the footer list')[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map(m => m[1]);
const cgFoot = unhtml(footLis[0]).replace(/ \(.*\)$/, ''); // "Data from CoinGecko"
const solFoot = unhtml(footLis[1]); // "Sell quotes from Jupiter. Balances read from Solana."
const adviceFoot = unhtml(footLis[2]).match(/^Not financial advice\./)?.[0] || '';
// the CoinGecko endpoints, as the README's table lists them
const endpoints = [...readme.matchAll(/^\| ([A-Z]) \| `GET ([^`]+)` \| ([^|]+) \|/gm)].map(m => ({ k: m[1], ep: m[2], why: m[3].trim().replace(/ \([^)]*\)$/, '') }));
if (endpoints.length < 10) throw new Error('the endpoint table of README.md was not found');
const cgLine = need(readme.match(/Every number about trades, holders, pools and prices comes from the CoinGecko API \(Pro, on-chain endpoints\)\./), 'the CoinGecko line of README.md')[0];
const eAll = need(readme.match(/Almost all of it is endpoint E, one request per followed wallet\./), 'the endpoint E line of README.md')[0];

// What the live site answers, read once before filming (no CoinGecko call: the examples open from the
// site's saved snapshot, and the Solana Action reads the saved result)
const getLive = async (p, json = true) => {
  const r = await fetch(LIVE + p, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'bwy-demo-film' } });
  if (!r.ok) throw new Error(`${LIVE}${p} answered ${r.status}`);
  return json ? r.json() : r.text();
};
const examples = await getLive('/api/examples');
const ex = need(examples.find(e => e.slug === 'blep') || examples[0], 'the first example on the live site');
const actionsJson = await getLive('/actions.json');
const action = await getLive(`/api/actions/crowd?id=${ex.id}`);
if (action.type !== 'action' || !(action.links?.actions || []).length) throw new Error('the live Solana Action did not answer as an action with links');
const RPATH = new URL(ex.path, LIVE).pathname;
console.log(`live: ${LIVE}, example ${ex.symbol} (${ex.id}), result page ${RPATH}`);

// Servers and the browser
const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
// the cards: video/ and the site's own fonts and mark
const server = http.createServer((req, res) => {
  const p = path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/\\/g, '/');
  const file = p.startsWith('/video/') ? path.join(root, p) : /^\/(fonts\/[\w.-]+\.woff2|img\/logo\.svg)$/.test(p) ? path.join(root, 'public', p) : null;
  if (req.method !== 'GET' || !file || !file.startsWith(root) || !TYPES[path.extname(file)] || !fs.existsSync(file)) return void res.writeHead(404).end('Not found');
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)], 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const cardsBase = `http://127.0.0.1:${server.address().port}`;

const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
if (!exe) throw new Error('Neither Chrome nor Edge was found on this computer.');
const profile = path.join(filmTmp, `browser-${process.pid}`);
fs.rmSync(profile, { recursive: true, force: true });
const port = await freePort();
const browser = spawn(exe, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--hide-scrollbars', '--window-size=1280,720', '--force-device-scale-factor=1.5', '--force-color-profile=srgb', '--lang=en-US', 'about:blank'], { stdio: 'ignore' });

let ended = false;
async function end() {
  if (ended) return;
  ended = true;
  browser.kill();
  server.close();
  await sleep(1000);
  for (let i = 0; i < 20; i++) { try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(500); } }
  if (fs.existsSync(profile)) console.log(`the browser profile could not be removed: ${profile}`);
  else if (madeFilmTmp) { try { fs.rmdirSync(filmTmp); } catch { /* not empty: left as it is */ } }
}

// Motion helpers
const clamp01 = x => Math.min(1, Math.max(0, x));
const ease = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const ramp = (f, a, b) => ease(clamp01((f - a) / (b - a)));
const mix = (a, b, p) => (typeof a === 'number' ? a + (b - a) * p : Object.fromEntries(Object.keys(a).map(k => [k, typeof a[k] === 'number' ? a[k] + (b[k] - a[k]) * p : a[k]])));
const keys = (f, list) => {
  if (f <= list[0][0]) return list[0][1];
  for (let i = 1; i < list.length; i++) if (f <= list[i][0]) return mix(list[i - 1][1], list[i][1], ease((f - list[i - 1][0]) / (list[i][0] - list[i - 1][0])));
  return list.at(-1)[1];
};
const during = (f, a, b, fade = 12) => ramp(f, a, a + fade) * (1 - ramp(f, b - fade, b));
const pick = (f, items) => items.find(it => f >= it[0] && f < it[1]) || null;
const capAt = (f, items) => { const it = pick(f, items); return it ? { text: it[2], lead: it[3] || '', o: during(f, it[0], it[1]) } : null; };
const hlAt = (f, items) => { const it = pick(f, items); return it && it[2] ? { ...it[2], o: during(f, it[0], it[1], 10) } : null; };
const clickAt = (f, at) => { const c = at.filter(a => a <= f).at(-1); return c != null && f - c < 16 ? (f - c) / 16 : null; };
// the press shade of a button (found by its selector and measured in each frame), short after the click
const pressAt = (f, sel, at) => ({ sel, o: during(f, at - 1, at + 8, 2) });
// one highlight that moves from box to box: the veil stays up from the first box to the last, eased in and
// out once, and the highlight glides between boxes while the camera moves
const hlPath = (f, items, fade = 12) => {
  const a = items[0][0], b = items.at(-1)[1];
  if (f < a || f >= b) return null;
  let box = items[0][2];
  for (let i = 0; i < items.length; i++) {
    if (f >= items[i][0] && f < items[i][1]) { box = items[i][2]; break; }
    if (i + 1 < items.length && f >= items[i][1] && f < items[i + 1][0]) { box = mix(items[i][2], items[i + 1][2], ease((f - items[i][1]) / (items[i + 1][0] - items[i][1]))); break; }
  }
  return { ...box, o: during(f, a, b, fade) };
};
const fades = (lf, n, inF = 8, outF = 8) => clamp01((inF ? 1 - ramp(lf, 0, inF) : 0) + (outF ? ramp(lf, n - outF, n) : 0));
const union = (...rs) => {
  rs = rs.flat().filter(Boolean);
  if (!rs.length) return null;
  const x = Math.min(...rs.map(r => r.x)), y = Math.min(...rs.map(r => r.y));
  return { x, y, w: Math.max(...rs.map(r => r.x + r.w)) - x, h: Math.max(...rs.map(r => r.y + r.h)) - y };
};
const mid = r => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
// The camera. The frame is 1280 by 720 CSS pixels; its lowest BAND pixels hold the caption on a band of
// the page's paper colour, so a framed block ends above them.
const BAND = 150;
const USABLE = 720 - BAND;
const frameTop = (fx, top, s) => ({ fx, fy: top + 360 / s, s });
const drift = (c, k) => ({ ...c, s: c.s * k });
// the box a camera shows, in page pixels: a centre x whose frame does not run past the page's sides
const centreX = (box, s) => Math.min(1280 - 640 / s, Math.max(640 / s, box.x + box.w / 2));
// a shot of the page from page y `top` to page y `bottom`, as close as it fits (at most sMax), with the
// whole width of `box` (a card) in frame
const shot = (top, bottom, sMax = 1.25, box = { x: 80, w: 1120 }) => { const s = Math.max(1, Math.min(sMax, (USABLE - 8) / (bottom - top), 1250 / box.w)); return frameTop(centreX(box, s), top, s); };

// the numbers in a line of text ("141.44", "125", "0.77", "17:09"), to check against what the site shows
const numbersIn = t => (String(t).match(/\d[\d,]*(?:[.:]\d+)?/g) || []);
const shownIn = (n, corpus) => corpus.includes(n) || corpus.includes(n.replace(/,/g, ''));
function checkNumbers(text, corpus, where) {
  const missing = numbersIn(text).filter(n => !shownIn(n, corpus));
  if (missing.length) throw new Error(`${where}: ${missing.join(', ')} not shown on the live site, in "${text}"`);
}

// What each scene on the live site shows, frame by frame. H: the home page measured; R: the result page
// measured; P: the check-in after its answer (measured when it lands); D: the share dialog when it opens.
let P = null, D = null;
const first = (t, re, what) => need(String(t).match(re), what);
function buildStates(H, R) {
  const T = R.text;
  const S = {};

  // home: the hero, then the three examples; Try this example is clicked on the first one
  {
    const headBottom = H.header.y + H.header.h;
    // the hero's top under the header, low enough that the read only line below the connect link is in
    // frame whole, above the caption band
    const hero = frameTop(640, Math.max(headBottom + 2, H.connect.y + H.connect.h + 16 - USABLE), 1);
    const exTop = H.examples.y - 24, exBottom = Math.max(...H.exCards.map(c => c.y + c.h)) + 8;
    const exS = shot(exTop, exBottom, 1.12, H.examples);
    const exCam = exS;
    const b = mid(H.exBtn), c = MOMENTS.homeClick;
    S.home = lf => ({
      cam: keys(lf, [[0, hero], [156, drift(hero, 1.02)], [190, exCam], [319, drift(exCam, 1.01)]]),
      hl: hlAt(lf, [[60, 150, { ...union(H.find, H.connect), pad: 8 }]]),
      // the hero's figure caption would be cut by the band after its first line: it is covered in the
      // colour behind it until the camera moves on to the examples
      cover: H.heroCap ? { x: H.heroCap.x - 2, y: H.heroCap.y - 2, w: H.heroCap.w + 4, h: H.heroCap.h + 4, sel: '.hero-figure figcaption', soft: 0, o: 1 - ramp(lf, 156, 172) } : null,
      cur: { ...keys(lf, [[206, { x: b.x + 260, y: b.y - 120 }], [c - 6, { x: b.x - 10, y: b.y + 3 }]]), o: ramp(lf, 206, 218), click: clickAt(lf, [c]) },
      press: lf < c + HOME_NAV ? pressAt(lf, 'section.examples .ex a.btn', c) : null,
      cap: capAt(lf, [
        [12, 150, 'or connect Phantom, Solflare or Backpack. Read only.', 'Paste a wallet,'],
        [176, c + 4, 'Open one of three real crowds.', 'No wallet handy?'],
      ]),
      // the home page goes to paper before the click is sent, so the next page is never seen half drawn
      fade: ramp(lf, c + 3, c + HOME_NAV - 1),
    });
  }

  // the answer: the sentence, then what it paid and what the bag sells for, then the crowd's median
  {
    const top = R.rHead.y - 16;
    const a0 = shot(top, R.answer.y + R.answer.h + 6, 1.15, R.answer);
    const pair = union(R.tiles[0], R.tiles[1]);
    const med = R.tiles[2];
    // one close-up of the three stat cards: what it paid and sells for, then the crowd's median below them
    const trio = union(R.tiles);
    const sP = Math.min(1.75, 1200 / trio.w, (USABLE - 40) / trio.h);
    const a1 = frameTop(centreX(trio, sP), trio.y - 24 / sP - 4, sP);
    const others = first(T.lead, /You and ([\d,]+) others bought/, 'the crowd size in the answer')[1];
    const date = first(T.when, /^([A-Z][a-z]{2} \d{1,2}),/, 'the date of the buy')[1];
    const paid = first(T.tiles[0], /^You paid ([\d,.]+) ?USD/, 'what the wallet paid')[1];
    const sell = first(T.tiles[1], /^Sell value.*?([\d,]+\.\d+) ?USD/, 'the sell value')[1];
    const median = first(T.tiles[2], /median result ([\d.]+x)/, 'the median result')[1];
    const within = first(T.tiles[2], /out within ([\d,]+ \w+)/, 'how soon half the sellers were out')[1];
    // in the close-ups the sentence column beside the stat cards is covered in the card's colour up to the
    // gutter, so no word cut by the frame edge shows
    const gutter = (R.rest.x + R.rest.w + R.tiles[0].x) / 2;
    const cover = { x: R.answer.x + 1, y: R.answer.y + 1, w: gutter - R.answer.x - 1, h: R.answer.h - 2, sel: '.card.answer' };
    S.answer = lf => ({
      cam: keys(lf, [[0, drift(a0, 0.99)], [150, a0], [184, a1], [479, drift(a1, 1.02)]]),
      cover: { ...cover, o: ramp(lf, 148, 162) },
      // the sentence's highlight is gone before the camera moves; the cards' comes once it has settled, then
      // glides from the pair to the median card with the camera still
      hl: lf < 170 ? hlAt(lf, [[18, 150, R.lead]]) : hlPath(lf, [[192, 322, pair], [340, 470, med]]),
      cap: capAt(lf, [
        [16, 150, `this wallet and ${others} others bought in the same minute.`, `${ex.symbol}, ${date}:`],
        [184, 328, `It paid ${paid} USD. At the save, Jupiter quoted ${sell} USD for the bag.`],
        [332, 478, `Half the sellers were out within ${within}. The median got ${median} back.`],
      ]),
      fade: fades(lf, 480, 10, 0),
    });
  }

  // the crowd: the legend with its counts, then the dots, and one wallet's tooltip
  {
    const c0 = shot(R.crowdHead.y - 18, R.crowdTools.y + R.crowdTools.h + 12, 1.2, R.crowd);
    const c1 = shot(R.stage.y - 8, R.stage.y + R.stage.h + 4, 1.2, R.crowd);
    const n = g => first(T.legend, new RegExp(`${g} ([\\d,]+)`), `the ${g} count`)[1];
    const bots = first(T.legend, /Bots hidden ([\d,]+)/, 'the bot count')[1];
    const dot = R.lossDot;
    // the bots caption plays on the legend, with "Bots hidden" and the "Show bots" switch highlighted
    const botsBox = R.bots || R.crowdTools;
    S.crowd = lf => ({
      cam: keys(lf, [[0, c0], [230, drift(c0, 1.012)], [262, c1], [399, drift(c1, 1.012)]]),
      hl: hlPath(lf, [[16, 142, R.crowdTools], [158, 226, { ...botsBox, pad: 8 }]], 10),
      hover: lf >= 284 && lf < 392 && dot ? dot : null,
      cur: dot ? { ...keys(lf, [[244, { x: dot.x + 120, y: dot.y + 90 }], [282, { x: dot.x, y: dot.y }]]), o: ramp(lf, 244, 256) * (1 - ramp(lf, 384, 396)) } : null,
      cap: capAt(lf, [
        [12, 146, `${n('came out ahead')} sold ahead, ${n('Sold at a loss')} at a loss, ${n('Still holding')} still holding.`, 'One dot per wallet:'],
        [150, 234, `${bots} bot-like wallets are counted apart.`],
        [268, 398, 'Hover a dot: its full address, what it paid, what it got back.'],
      ]),
      fade: 0,
    });
  }

  // the replay: Replay is really clicked; the site plays the crowd from the buy minute to the save
  {
    const top = R.replay.y - 14, bottom = R.stage.y + R.stage.h + 4;
    const r0 = shot(top, bottom, 1.2, R.crowd);
    const b = mid(R.replayBtn), c = MOMENTS.replayClick;
    const hours = first(T.replayTop, /At the save, ([\d,]+ hours?) after the buy/, 'the replay span')[1];
    const sold = first(T.replayTop, /([\d,]+ of [\d,]+) people had sold everything/, 'the replay count')[1];
    S.replay = lf => ({
      cam: keys(lf, [[0, r0], [399, drift(r0, 1.015)]]),
      // after the click the pointer leaves up and to the right, off the strip's "1x your buy" label
      cur: { ...keys(lf, [[8, { x: b.x + 180, y: b.y + 120 }], [c - 6, { x: b.x, y: b.y + 3 }], [c + 30, { x: b.x + 170, y: b.y - 12 }]]), o: ramp(lf, 8, 20) * (1 - ramp(lf, c + 14, c + 30)), click: clickAt(lf, [c]) },
      press: pressAt(lf, '.replay-play', c),
      // the rows not followed, and the line under the crowd that rises as the groups shrink during the
      // replay, stay under the band
      maskBelow: R.nfLabel ? R.nfLabel.y - 6 : R.stage.y + R.stage.h - 2,
      // the rows of wallets that were not followed take no part in the replay: they fade out before it
      nf: 1 - ramp(lf, 6, 30),
      cap: capAt(lf, [
        [12, 146, "from the buy minute to the save, on CoinGecko's price line.", 'Replay:'],
        [154, 318, 'Each seller moves to its group the moment its last sale landed.'],
        [328, 400, `After ${hours}: ${sold} had sold.`],
      ]),
      fade: 0,
    });
  }

  // the exit timeline
  {
    const t0c = shot(R.tlHead.y - 18, R.tlStage.y + R.tlStage.h + 6, 1.2, R.tl);
    const st = R.tlStage;
    const sT = Math.min(1.4, 1240 / st.w, (USABLE - 16) / st.h);
    // the chart's foot just above the band, with the timeline's heading lines above it in frame
    const t1 = { fx: centreX(st, sT), fy: st.y + st.h + 10 - (360 - BAND) / sT, s: sT };
    const half = first(T.tl, /Half the sellers were out by ([\d,]+ \w+)/, 'the median exit on the timeline')[1];
    // one seller who sold at a loss is hovered: the site's own tooltip, with the full address
    const td = R.tlDot, TL = 'section:has(#tlH) .tl-stage svg';
    S.timeline = lf => ({
      cam: keys(lf, [[0, t0c], [150, drift(t0c, 1.01)], [182, t1], [319, drift(t1, 1.012)]]),
      hover: td && lf >= 234 && lf < 306 ? { ...td, sel: TL } : null,
      cur: td ? { ...keys(lf, [[194, { x: td.x + 130, y: td.y + 70 }], [232, { x: td.x, y: td.y }]]), o: ramp(lf, 194, 206) * (1 - ramp(lf, 300, 312)) } : null,
      cap: capAt(lf, [
        [12, 152, 'when each seller got out, and at what multiple.', 'Exit timeline:'],
        [184, 318, `Half the sellers were out by ${half}. This wallet still holds.`],
      ]),
      fade: fades(lf, 320, 0, 0),
    });
  }

  // the exit queue: the line of the biggest holders, then the pools and what the bag gets after them
  {
    const q0 = shot(R.qHead.y - 18, R.qLine.y + R.qLine.h + 6, 1.2, R.qs);
    const q1 = shot(R.qTank.y - 18, R.qTiles.y + R.qTiles.h + 8, 1.25, R.qs);
    const top = first(T.qs, /Top ([\d,]+) holders only, from CoinGecko/, 'the holder count of the queue')[1];
    const m = first(T.qSentence, /If all ([\d,]+) bigger holders sell first.*sells for about ([\d,.]+ USD)/, 'the queue sentence');
    const pos = first(T.qs, /You are number ([\d,]+) in line/, 'the place of the wallet in the queue')[1];
    S.queue = lf => ({
      cam: keys(lf, [[0, q0], [196, drift(q0, 1.01)], [228, q1], [399, drift(q1, 1.01)]]),
      // each highlight comes in once the camera rests, and goes before it moves
      hl: hlAt(lf, [[18, 192, R.qSentence], [232, 390, R.qTiles]]),
      cap: capAt(lf, [
        [14, 194, `CoinGecko's top ${top} holders, lined up to sell. This wallet is number ${pos}.`, 'Exit queue:'],
        [230, 396, `If all ${m[1]} bigger holders sell first, this bag gets about ${m[2]}.`],
      ]),
      fade: fades(lf, 400, 0, 14),
    });
  }

  // check on your crowd: the button is really clicked; the site reads every followed wallet's balance on
  // Solana right then. The shots after the click are framed on the answer as it landed (P).
  {
    const p0 = shot(R.pulse.y - 20, R.pulseIntro.y + R.pulseIntro.h + 40, 1.25, R.pulse);
    const b = mid(R.pulseBtn), c = MOMENTS.pulseClick;
    let late = null;
    const after = () => {
      if (late) return late;
      if (!P) return null;
      const t = P.text;
      const p1 = shot(P.pulseSince.y - 16, P.pulseTiles.y + P.pulseTiles.h + 8, 1.25, P.pulse);
      const youEnd = P.pulseList ? P.pulseList.y + P.pulseList.h + 8 : P.pulseYou.y + P.pulseYou.h + 8;
      // headroom over the wallet's own line, so its highlight sits clear of the frame's top
      // and the block of the wallet's line and the list of changes in the middle of the frame; what is above
      // it (the foot of the tiles) is under paper (maskAbove)
      const blockEnd = Math.max(youEnd, P.pulse.y + P.pulse.h + 4);
      const p2a = shot(P.pulseYou.y - 48, Math.min(blockEnd, P.pulseYou.y - 48 + (USABLE - 8)), 1.25, P.pulse);
      const room = (USABLE - 8) / p2a.s - (blockEnd - P.pulseYou.y);
      const p2 = frameTop(p2a.fx, P.pulseYou.y - Math.max(48, room / 2), p2a.s);
      const lead = (t.pulseLead.match(/^[^.]+\./) || [t.pulseLead])[0];
      const sellNow = t.pulseYou.match(/Sells now for about ([\d,.]+ USD)/);
      late = {
        p1, p2,
        caps: [
          [188, 314, lead],
          [346, 478, sellNow ? `This wallet's own bag: about ${sellNow[1]} now, a live Jupiter quote.` : 'Each wallet that changed is listed with its full address.'],
        ],
      };
      return late;
    };
    S.pulse = lf => {
      const L = lf >= 150 ? after() : null;
      return {
        cam: L ? keys(lf, [[150, p0], [184, L.p1], [316, drift(L.p1, 1.01)], [346, L.p2], [479, drift(L.p2, 1.01)]]) : keys(lf, [[0, drift(p0, 0.99)], [150, p0]]),
        hl: L ? hlAt(lf, [[190, 312, union(P.pulseLead, P.pulseTiles)], [352, 468, P.pulseYou]]) : null,
        // once the answer is in, the section after it (another block of the page) stays under the band
        maskBelow: L ? P.pulse.y + P.pulse.h + 10 : undefined,
        maskAbove: L ? { y: Math.min(P.pulseTiles.y + P.pulseTiles.h + 12, P.pulseYou.y - 12), o: ramp(lf, 338, 348) } : null,
        cur: { ...keys(lf, [[20, { x: b.x - 220, y: b.y + 110 }], [c - 6, { x: b.x, y: b.y + 3 }], [c + 50, { x: b.x - 60, y: b.y + 70 }]]), o: ramp(lf, 20, 32) * (1 - ramp(lf, c + 36, c + 52)), click: clickAt(lf, [c]) },
        press: pressAt(lf, 'section:has(#pulseH) .pulse-cta .btn', c),
        cap: capAt(lf, [[8, 154, "reads every followed wallet's balance on Solana.", 'Check on your crowd'], ...(L ? L.caps : [])]),
        // a dip to paper at the end: the share scene starts on the top of the page
        fade: fades(lf, 480, 10, 12),
      };
    };
  }

  // share: the Share button is really clicked; the dialog draws the card and offers the Blink
  {
    const s0 = frameTop(640, R.header.y, 1);
    const b = mid(R.shareBtn), c = MOMENTS.shareClick;
    S.share = lf => {
      const blink = D ? union(D.blinkBtn, D.blinkNote) : null;
      const bb = D ? mid(D.blinkBtn) : null;
      // the shot comes up from paper on the top of the page, where Share is, with the caption on its band
      return {
        cam: s0,
        // the camera rests at scale 1 on the top of the page, so page pixels and frame pixels are the same here
        cur: { ...keys(lf, [[10, { x: b.x + 200, y: b.y + 90 }], [c - 6, { x: b.x, y: b.y + 3 }], [c + 10, { x: b.x, y: b.y + 3 }], [c + 60, bb ? { x: bb.x + 30, y: bb.y + 6 } : { x: b.x, y: b.y + 3 }]]), o: ramp(lf, 10, 20) * (1 - ramp(lf, 204, 216)), click: clickAt(lf, [c]) },
        press: pressAt(lf, '.card.answer .share-inline', c),
        hl: blink ? hlAt(lf, [[c + 64, 228, { ...blink, screen: true, pad: 12 }]]) : null,
        cap: capAt(lf, [[10, 226, 'Share a card, or copy a Blink: a Solana Action that opens this crowd.']]),
        fade: fades(lf, 240, 12, 14),
      };
    };
  }
  return S;
}
// frames from the click on Try this example (as seen) to the click sent to the site, once the fade is full
const HOME_NAV = 12;
const PAGE = { hook: 'cards', title: 'cards', home: 'home', answer: 'result', crowd: 'result', replay: 'result', timeline: 'result', queue: 'result', coingecko: 'cards', pulse: 'result', share: 'result', solana: 'cards', outro: 'cards' };

try {
  let target = null;
  for (let i = 0; i < 80 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch { await sleep(250); } }
  if (!target) throw new Error('The browser did not start.');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)));
  let ids = 0;
  const waiting = new Map();
  const thrown = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') thrown.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise(r => { const id = ++ids; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const run = async expression => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails));
    return r.result?.result?.value;
  };
  const grab = async () => Buffer.from((await send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).result.data, 'base64');

  await send('Runtime.enable');
  await send('Page.enable');
  const dl = await send('Browser.setDownloadBehavior', { behavior: 'deny' });
  if (dl.error) await send('Page.setDownloadBehavior', { behavior: 'deny' });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1.5, mobile: false });
  await send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' });
  await send('Emulation.setLocaleOverride', { locale: 'en-US' });
  await send('Emulation.setEmulatedMedia', { media: 'screen', features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'no-preference' }] });
  const film = { fps: FPS, band: BAND };
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(LIVE)}) { window.__film = ${JSON.stringify(film)};\n${fs.readFileSync(path.join(root, 'video', 'director.js'), 'utf8')}\n}` });

  async function waitFor(expr, what, ms = 45000) {
    const tEnd = Date.now() + ms;
    for (;;) {
      if (await run(`(() => { try { return !!(${expr}); } catch { return false; } })()`).catch(() => false)) return;
      if (Date.now() > tEnd) throw new Error(`${what} did not get ready`);
      await sleep(150);
    }
  }
  async function settle() {
    await run(`Promise.race([document.fonts.ready.then(() => Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })))), new Promise(r => setTimeout(r, 10000))]).then(() => true)`);
    await sleep(400);
  }
  async function open(url, ready) {
    await send('Page.navigate', { url });
    await waitFor(`location.href.startsWith(${JSON.stringify(url.split('?')[0])}) && document.readyState !== 'loading' && (${ready})`, url);
    await settle();
  }
  const READY = {
    home: "document.querySelectorAll('section.examples .ex').length >= 3 && !!document.querySelector('.hero-figure .crowd-svg g.dot')",
    result: "!!document.querySelector('.card.answer .tiles .tile') && !!document.querySelector('.replay-play') && !!document.getElementById('pulseH')",
  };

  // Before filming: each page opened once, run on to rest and measured; then opened again for the film
  await open(`${LIVE}/how`, "!!document.querySelector('#app h1')");
  const howText = await run('document.body.innerText');
  await open(LIVE + ex.path, READY.result);
  await run('window.__pump(6000)');
  const R = await run('window.__measure()');
  const resultText = await run('document.body.innerText');
  await open(`${LIVE}/`, READY.home);
  await run('window.__pump(6000)');
  const H = await run('window.__measure()');
  const homeText = await run('document.body.innerText');
  for (const k of ['rHead', 'answer', 'lead', 'crowdHead', 'crowdTools', 'replay', 'replayBtn', 'stage', 'tlHead', 'tlStage', 'qHead', 'qSentence', 'qLine', 'qTank', 'qTiles', 'pulse', 'pulseIntro', 'pulseBtn', 'shareBtn', 'header']) if (!R[k]) throw new Error(`the result page has no ${k}`);
  for (const k of ['header', 'find', 'connect', 'examples', 'exBtn']) if (!H[k]) throw new Error(`the home page has no ${k}`);
  if (!R.lossDot) console.log('note: no wallet sold at a loss to hover');
  const corpus = [homeText, resultText, howText, JSON.stringify(action), JSON.stringify(actionsJson), JSON.stringify(examples)].join('\n');
  // the boxes the camera works from, for checking a shot without filming it
  fs.writeFileSync(path.join(tmp, 'measure.json'), JSON.stringify({ H, R }, null, 1));

  // The cards' data, from the live answers read above
  const hookWhen = first(homeText, new RegExp(`${ex.symbol}, ([A-Z][a-z]{2} \\d{1,2}, \\d\\d:\\d\\d UTC)`), 'the hero line with the buy minute in UTC')[1];
  const others = first(ex.line, /^([\d,]+) others bought in the same minute\./, 'the crowd size of the example')[1];
  const pv = ex.preview;
  const calls = first(R.text.method, /This run used ([\d,]+) new CoinGecko calls \(([\d,]+) answered from cache\)/, 'the call count of the example');
  const hook = {
    cue: cueFrame('hook'),
    kicker: `One real wallet · ${ex.symbol} on Solana · ${hookWhen}`,
    big: ['', others, ` other wallets bought ${ex.symbol} in the same minute.`],
    line2: ex.line.replace(/^[^.]+\.\s*/, ''),
    line3: 'A price chart never shows you this crowd.',
    attrib: cgFoot,
    groups: [['ahead', pv.ahead, 'sold ahead'], ['loss', pv.loss, 'at a loss'], ['holding', pv.holding, 'holding'], ['neutral', pv.neutral, 'moved'], ['bot', pv.bots, 'bots'], ['nf', pv.notFollowed, 'not followed']].map(([key, n, label]) => ({ key, n, label })),
  };
  const actionLines = [];
  {
    const a = action;
    actionLines.push(
      { cls: 'p', text: `$ curl ${LIVE}/api/actions/crowd?id=${ex.id}` },
      { cls: 'c', text: '# the live answer, abridged (its icon URL left out)', gap: 6 },
      { text: '{' },
      { text: `  "type": ${JSON.stringify(a.type)},`, cls: 'k', mark: true },
      { text: `  "title": ${JSON.stringify(a.title)},` },
      { text: `  "description": ${JSON.stringify(a.description)},` },
      { text: `  "label": ${JSON.stringify(a.label)},` },
      { text: '  "links": { "actions": [' },
      ...a.links.actions.map((l, i, all) => ({ text: `    { "type": ${JSON.stringify(l.type)}, "label": ${JSON.stringify(l.label)},\n      "href": ${JSON.stringify(l.href)} }${i < all.length - 1 ? ',' : ''}`, mark: l.type === 'external-link' })),
      { text: '  ] }' },
      { text: '}', gap: 10 },
      { cls: 'c', text: `# links only, never a transaction${(actionsJson.rules || []).some(r => r.pathPattern === '/r/**') ? '; /actions.json maps every /r/ result page to it' : ''}` },
    );
  }
  // the Solana card's captions; the second one says what a Blink does, in the words of the site's share dialog
  const solanaCaps = [[8, 116, 'Balances read on Solana; every result is a Solana Action.'], [124, 228, 'Share the link: X and Solana apps can show it as a card with buttons.']];
  const cardsData = {
    hook,
    title: { name: NAME, tag: TAGLINE, chips: ['Solana', 'CoinGecko on-chain data', 'Jupiter quotes'] },
    coingecko: {
      title: 'CoinGecko data at work',
      sub: cgLine,
      rows: endpoints,
      hot: ['D', 'E'], hotAt: 70,
      caps: [[76, 164, 'D finds the crowd; E follows each wallet.'], [168, 306, `The ${ex.symbol} example used ${calls[1]} new CoinGecko calls (${calls[2]} answered from cache).`]],
      attrib: cgFoot,
    },
    solana: {
      title: 'How Solana is used',
      sub: 'On the live site: balances read on Solana, sell values from Jupiter, and every result a Solana Action.',
      items: [
        { h: 'Wallet connect', p: ['Phantom, Solflare or Backpack through Wallet Standard, with no library. Read only.'] },
        { h: 'Balances on chain', p: ["Each followed wallet's token account, read with ", { code: 'getMultipleAccounts' }, '. That is the check-in you just saw.'] },
        { h: 'Sell now', p: ['A Jupiter quote and an unsigned swap; you preview it and sign in your own wallet. The server never signs.'] },
        { h: 'Blinks', p: ['Every result is a Solana Action that X and Solana apps can show as a card.'] },
      ],
      barTitle: 'GET /api/actions/crowd', barSub: 'the live Solana Action of this crowd',
      // the answer is drawn whole as the panel comes in; its Action lines are marked once it is up
      markAt: 44,
      lines: actionLines,
      caps: solanaCaps,
    },
    outro: {
      name: NAME, tag: TAGLINE,
      links: [['Live demo', LIVE], ['Code', REPO], ['Built for', 'Superteam Long Tail hackathon, Consumer track', true]],
      foot: [[cgFoot, true], [`. ${solFoot} ${adviceFoot}`.trim()]],
    },
  };
  // every number a card shows is one the live site shows
  const cardTexts = [
    hook.kicker, hook.big.join(''), hook.line2, hook.line3, ...hook.groups.map(g => `${g.n} ${g.label}`),
    cardsData.title.tag, ...cardsData.title.chips,
    cardsData.coingecko.sub, ...cardsData.coingecko.caps.map(c => c[2]), cardsData.coingecko.attrib,
    cardsData.solana.sub, ...solanaCaps.map(c => c[2]), hook.attrib, ...cardsData.solana.items.map(i => `${i.h} ${i.p.map(p => p.code || p).join('')}`), ...actionLines.filter(l => !l.type).map(l => l.text),
    cardsData.outro.tag, ...cardsData.outro.links.map(l => l[1]).filter(v => !/^https:/.test(v)), ...cardsData.outro.foot.map(x => x[0]),
  ];
  for (const t of cardTexts) checkNumbers(t, corpus, 'a card');
  // the endpoint table: its numbers are the README's limits, which the site's own pages state too
  for (const r of endpoints) checkNumbers(r.why, corpus, `endpoint ${r.k}`);
  const dashes = [...cardTexts, ...endpoints.map(r => r.why)].filter(t => /[\u2013\u2014]|--/.test(t));
  if (dashes.length) throw new Error(`a dash in the text of a card: ${dashes[0]}`);

  const states = buildStates(H, R);

  let page = null, lastF = -1;
  const done = new Set();
  const checked = new Set();
  const shown = new Map();
  async function enter(key) {
    if (page === key) return;
    page = key;
    lastF = -1;
    if (key === 'cards') {
      await open(`${cardsBase}/video/cards.html`, 'window.__ready === true');
      await run(`window.__data = ${JSON.stringify(cardsData)}; true`);
      return;
    }
    if (key === 'result' && await run(`location.pathname === ${JSON.stringify(RPATH)}`)) { await waitFor(READY.result, 'the result page'); await settle(); return; }
    await open(key === 'home' ? `${LIVE}/` : LIVE + ex.path, READY[key]);
    // the hero's crowd has flown into its groups before the shot starts (it passes over a label on the way)
    if (key === 'home') await run('window.__pump(2600)');
  }
  const sceneAt = f => SCENES.findLast(s => s.firstFrame <= f);
  const once = (k, lf, at) => lf >= at && !done.has(k) && done.add(k);
  async function frame(f) {
    const sc = sceneAt(f), lf = f - sc.firstFrame;
    await enter(PAGE[sc.id]);
    if (PAGE[sc.id] === 'cards') return run(`window.__scene(${JSON.stringify(sc.id)}, ${lf}, ${sc.frames}); true`);
    // the film clock moves one frame per frame (more when stills skip frames)
    const steps = lastF < 0 ? 1 : Math.max(1, f - lastF);
    lastF = f;
    // the real clicks, at their moments
    if (sc.id === 'home' && once('home', lf, MOMENTS.homeClick + HOME_NAV)) {
      // the click is sent under the full fade; the film goes on once the answer has landed and settled
      await run("document.querySelector('section.examples .ex a.btn').click(), true");
      await waitFor(`location.pathname === ${JSON.stringify(RPATH)} && ${READY.result}`, 'the example answer');
      await settle();
      await run('window.__pump(800)');
    }
    if (sc.id === 'replay' && once('replay', lf, MOMENTS.replayClick)) await run("document.querySelector('.replay-play').click(), true");
    if (sc.id === 'pulse' && once('pulse', lf, MOMENTS.pulseClick)) await run("document.querySelector('#pulseH').closest('section').querySelector('.pulse-cta .btn').click(), true");
    if (sc.id === 'pulse' && lf >= 150 && !P) {
      await waitFor("!!document.querySelector('.pulse-result') || !!document.querySelector('.pulse .field-err')", 'the check-in on Solana', 60000);
      await run('window.__step(2)');
      P = await run('window.__measure()');
      if (!P.pulseLead || !P.pulseTiles || !P.pulseYou) throw new Error(`the check-in did not answer: ${P.text.pulseErr || 'no result'}`);
      console.log(`check-in: ${P.text.pulseLead} | ${P.text.pulseYou}`);
    }
    if (sc.id === 'share' && once('share', lf, MOMENTS.shareClick)) {
      await run("document.querySelector('.card.answer .share-inline').click(), true");
      await waitFor("!!document.querySelector('#shareDlg[open] canvas')", 'the share dialog');
      await sleep(300);
      D = await run('window.__measureDialog()');
    }
    const st = states[sc.id](lf);
    if (st.cap && st.cap.o > 0) {
      const k = `${st.cap.lead ? st.cap.lead + ' ' : ''}${st.cap.text}`;
      if (!checked.has(k)) {
        if (/[\u2013\u2014]|--/.test(k)) throw new Error(`a dash in a caption: ${k}`);
        checkNumbers(k, await run('window.__text()'), `the caption of ${sc.id}`);
        checked.add(k);
      }
      const c = shown.get(k) || { first: f, last: f }; c.last = f; shown.set(k, c);
    }
    return run(`window.__step(${steps}), window.__apply(${JSON.stringify(st)})`);
  }

  if (stills) {
    const dir = path.join(out, 'stills');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const wanted = [...new Set(stills.map(s => Math.min(FRAMES - 1, Math.round(s * FPS))))].sort((a, b) => a - b);
    let n = 0;
    for (const f of wanted) {
      await frame(f);
      await sleep(150);
      fs.writeFileSync(path.join(dir, `s_${String(++n).padStart(3, '0')}.png`), await grab());
      console.log(`  ${(f / FPS).toFixed(2)} s  ${sceneAt(f).id} +${f - sceneAt(f).firstFrame}`);
    }
    const cols = Math.min(4, wanted.length);
    ffmpeg(['-v', 'error', '-y', '-i', path.join(dir, 's_%03d.png'), '-vf', `scale=640:360,tile=${cols}x${Math.ceil(wanted.length / cols)}:padding=6:color=0x222222`, '-frames:v', '1', path.join(dir, 'sheet.png')]);
    console.log(`${wanted.length} pictures and sheet.png in ${dir}`);
  } else {
    // the sound first: the music at -14 LUFS integrated under a limiter, measured and set again until it
    // lands within 0.2 LU; then encoded to AAC and measured again, with the ceiling lowered until the AAC
    // itself stays at TRUE_PEAK or under. The film carries that AAC as it is.
    const wav = path.join(out, 'music.wav'), master = path.join(tmp, 'master.wav'), coded = path.join(tmp, 'master.m4a');
    fs.writeFileSync(wav, renderMusic());
    const measure = file => {
      const e = ffmpeg(['-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-']).stderr;
      const sum = e.slice(e.lastIndexOf('Summary:'));
      return { i: Number((sum.match(/I:\s+(-?[\d.]+) LUFS/) || [])[1]), tp: Number((sum.match(/Peak:\s+(-?[\d.]+) dBFS/) || [])[1]) };
    };
    let gain = LOUDNESS - measure(wav).i, ceiling = PEAK_LIMIT, heard = null, aac = null;
    for (let round = 0; round < 6; round++) {
      for (let k = 0; k < 5; k++) {
        ffmpeg(['-v', 'error', '-y', '-i', wav, '-af', `volume=${gain.toFixed(3)}dB,alimiter=limit=${ceiling.toFixed(4)}:level=false:attack=1:release=60,aresample=48000`, '-c:a', 'pcm_s24le', master]);
        heard = measure(master);
        if (Math.abs(heard.i - LOUDNESS) <= 0.2) break;
        gain += LOUDNESS - heard.i;
      }
      ffmpeg(['-v', 'error', '-y', '-i', master, '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', coded]);
      aac = measure(coded);
      if (aac.tp <= TRUE_PEAK) break;
      ceiling *= 10 ** ((TRUE_PEAK - 0.2 - aac.tp) / 20);
    }
    console.log(`sound: ${heard.i} LUFS and true peak ${heard.tp} dBTP before AAC, ${aac.i} LUFS and ${aac.tp} dBTP after (music moved by ${gain.toFixed(1)} dB)`);
    if (!(aac.tp <= TRUE_PEAK)) throw new Error(`the AAC sound peaks at ${aac.tp} dBTP, over ${TRUE_PEAK}`);
    const mp4 = path.join(out, 'bwy-demo.mp4');
    const packer = spawn('ffmpeg',
      ['-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
        '-i', coded,
        '-vf', 'scale=1920:1080:flags=lanczos,scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-profile:v', 'high', '-g', String(FPS * 2),
        '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
        '-c:a', 'copy',
        '-movflags', '+faststart', '-shortest', mp4],
      { stdio: ['pipe', 'inherit', 'inherit'] });
    const packed = new Promise((ok, no) => packer.on('exit', code => (code === 0 ? ok() : no(new Error(`ffmpeg ended with ${code}`)))));
    const tf = Date.now();
    for (let f = 0; f < FRAMES; f++) {
      await frame(f);
      const png = await grab();
      if (f === 0) { const w = png.readUInt32BE(16), h = png.readUInt32BE(20); if (w !== 1920 || h !== 1080) console.log(`frames are ${w} by ${h}; ffmpeg scales them to 1920 by 1080`); }
      if (!packer.stdin.write(png)) await new Promise(r => packer.stdin.once('drain', r));
      if (f % 300 === 299) console.log(`  ${f + 1} of ${FRAMES} frames, ${((Date.now() - tf) / 1000).toFixed(0)} s`);
    }
    packer.stdin.end();
    await packed;
    const fin = measure(mp4);
    console.log(`wrote ${mp4} (${(fs.statSync(mp4).size / 1e6).toFixed(1)} MB, ${DURATION.toFixed(2)} s): ${fin.i} LUFS, true peak ${fin.tp} dBTP; ${((Date.now() - t0) / 1000).toFixed(0)} s in all`);
    const rates = [...shown].map(([k, c]) => ({ k, rate: k.length / ((c.last - c.first + 1) / FPS) }));
    const fast = rates.filter(c => c.rate > 15);
    console.log(fast.length ? `captions over 15 characters a second: ${fast.map(c => `${c.rate.toFixed(1)} "${c.k}"`).join('; ')}` : `all ${shown.size} captions read at 15 characters a second or less`);
  }
  if (thrown.length) console.log(`the pages reported: ${[...new Set(thrown)].slice(0, 4).join(' | ')}`);
  console.log(`captions shown: ${[...shown.keys()].map(k => JSON.stringify(k)).join(' ')}`);
} finally {
  await end();
}
