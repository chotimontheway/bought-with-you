// The music of the Bought With You demo, made from arithmetic alone: no sample, no loop and no
// recording of anybody's, so there is nothing to license. 90 beats a minute in F major, calm, with soft
// drums; one bar per 80 frames of the film. Each scene has a level per bar (0: pad and bells, 1: plucks
// and a light pulse, 2: the groove, 3: the full beat) and its turns sit on the film's scenes and moments
// (video/timeline.mjs): a soft hit when the hook's crowd takes its colours, a blip on every real click,
// a rising chime when the Solana check-in is clicked, and the last chord rings out under the closing card.
//
// The instruments and the mix come from the Rug Detective demo (rug-detective/video/music.mjs).
// Run: node video/music.mjs        writes dist/video/music.wav (stereo, 44.1 kHz, 16 bit)

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BARS, BPM, FPS, MOMENTS, SCENES, DURATION, cueAt, scene } from './timeline.mjs';

const SR = 44100;
const BEAT = 60 / BPM;
const BAR = 4 * BEAT;
const STEP = BEAT / 4; // a sixteenth

export function renderMusic() {
  const N = Math.round(DURATION * SR);
  const len = N + SR * 3; // room for tails while mixing; the file is cut at DURATION
  const buf = () => new Float32Array(len);
  const drumL = buf(), drumR = buf();
  const bass = buf();
  const padL = buf(), padR = buf();
  const arpL = buf(), arpR = buf();
  const fxL = buf(), fxR = buf();
  const revIn = buf();
  const duck = new Float32Array(len).fill(1);

  let seed = 20261214;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const noise = () => rand() * 2 - 1;
  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
  const at = t => Math.round(t * SR);
  const TAU = Math.PI * 2;

  class Filter {
    constructor(fc = 1000, q = 0.707) { this.a = 0; this.b = 0; this.bp = 0; this.hp = 0; this.set(fc, q); }
    set(fc, q = 0.707) {
      const g = Math.tan((Math.PI * Math.min(fc, SR * 0.45)) / SR);
      this.k = 1 / q; this.a1 = 1 / (1 + g * (g + this.k)); this.a2 = g * this.a1; this.a3 = g * this.a2;
    }
    run(x) {
      const v3 = x - this.b;
      const v1 = this.a1 * this.a + this.a2 * v3;
      const v2 = this.b + this.a2 * this.a + this.a3 * v3;
      this.a = 2 * v1 - this.a; this.b = 2 * v2 - this.b; this.bp = v1; this.hp = x - this.k * v1 - v2;
      return v2;
    }
  }
  const blep = (t, dt) => {
    if (t < dt) { t /= dt; return t + t - t * t - 1; }
    if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
    return 0;
  };

  // The instruments

  function kick(t0, amp = 1) {
    const i0 = at(t0), n = at(0.45);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      ph += (TAU * (46 + 120 * Math.exp(-t / 0.03))) / SR;
      let s = Math.sin(ph) * Math.exp(-t / 0.13);
      if (i < 220) s += noise() * Math.exp(-t / 0.0015) * 0.35;
      s = Math.tanh(s * 1.8) * 0.6 * amp;
      drumL[i0 + i] += s; drumR[i0 + i] += s;
    }
    const m = at(0.34);
    for (let i = 0; i < m; i++) { const u = 1 - i / m; const g = 1 - 0.72 * amp * u * u; if (g < duck[i0 + i]) duck[i0 + i] = g; }
  }
  function clap(t0, amp = 1) {
    const i0 = at(t0), n = at(0.4);
    const fl = new Filter(1700, 1.1), fr = new Filter(1900, 1.1);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      let env = t >= 0.03 ? Math.exp(-(t - 0.03) / 0.085) : 0;
      for (const d of [0, 0.011, 0.022]) if (t >= d && t < d + 0.011) env = Math.max(env, Math.exp(-(t - d) / 0.004));
      fl.run(noise()); fr.run(noise());
      const l = fl.bp * env * 1.25 * amp, r = fr.bp * env * 1.25 * amp;
      drumL[i0 + i] += l; drumR[i0 + i] += r; revIn[i0 + i] += (l + r) * 0.18;
    }
  }
  function hat(t0, amp, decay = 0.022, pan = 0.12) {
    const i0 = at(t0), n = at(decay * 7);
    const f = new Filter(8200, 0.8);
    for (let i = 0; i < n; i++) {
      f.run(noise());
      const s = f.hp * Math.exp(-i / SR / decay) * amp * 0.9;
      drumL[i0 + i] += s * (1 - pan); drumR[i0 + i] += s * (1 + pan);
    }
  }
  function bassNote(t0, midi, dur, vel = 1) {
    const f = mtof(midi), i0 = at(t0), n = at(dur + 0.08);
    const flt = new Filter(), dt = f / SR;
    let ph = rand(), sub = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      if ((i & 15) === 0) flt.set(260 + 1900 * vel * Math.exp(-t / 0.085), 1.3);
      ph += dt; if (ph >= 1) ph -= 1;
      sub += dt / 2; if (sub >= 1) sub -= 1;
      const env = Math.min(1, t / 0.004) * (t < dur ? 1 : Math.exp(-(t - dur) / 0.018));
      bass[i0 + i] += (flt.run(2 * ph - 1 - blep(ph, dt)) * 0.66 + Math.sin(TAU * sub) * 0.2) * env * vel * 0.42;
    }
  }
  function pad(t0, dur, notes) {
    const i0 = at(t0), n = at(dur + 0.9);
    for (const m of notes)
      for (const [out, cents] of [[padL, [-9, 3, 12]], [padR, [-12, -3, 9]]])
        for (const c of cents) {
          const dt = (mtof(m) * Math.pow(2, c / 1200)) / SR;
          let ph = rand();
          for (let i = 0; i < n; i++) {
            const t = i / SR;
            const up = t < 0.35 ? (t / 0.35) * Math.sqrt(t / 0.35) : 1;
            const down = t < dur ? 1 : Math.max(0, 1 - (t - dur) / 0.9) ** 2;
            ph += dt; if (ph >= 1) ph -= 1;
            out[i0 + i] += (2 * ph - 1 - blep(ph, dt)) * up * down * 0.045;
          }
        }
  }
  function pluck(t0, midi, vel, bright, dur = 0.1) {
    const f = mtof(midi), i0 = at(t0), n = at(dur + 0.45);
    const fa = new Filter(), fb = new Filter();
    const d1 = (f * 0.9965) / SR, d2 = (f * 1.0035) / SR;
    let p1 = rand(), p2 = rand();
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      if ((i & 15) === 0) { const fc = 950 + 5600 * bright * Math.exp(-t / 0.085); fa.set(fc, 2); fb.set(fc, 2); }
      p1 += d1; if (p1 >= 1) p1 -= 1;
      p2 += d2; if (p2 >= 1) p2 -= 1;
      const s1 = fa.run(2 * p1 - 1 - blep(p1, d1)), s2 = fb.run(2 * p2 - 1 - blep(p2, d2));
      const env = Math.min(1, t / 0.002) * Math.exp(-t / 0.17) * (t < dur ? 1 : Math.exp(-(t - dur) / 0.09)) * vel * 0.34;
      arpL[i0 + i] += (s1 * 0.8 + s2 * 0.2) * env; arpR[i0 + i] += (s1 * 0.2 + s2 * 0.8) * env;
    }
  }
  function bell(t0, midi, vel, ring = 0.55, send = 0.06, outL = arpL, outR = arpR) {
    const f = mtof(midi), i0 = at(t0), n = at(Math.min(2.2, ring * 4.5));
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const bend = 2.4 * Math.exp(-t / 0.16) + 0.25;
      const env = (1 - Math.exp(-t / 0.003)) * Math.exp(-t / ring) * vel * 0.21;
      const l = Math.sin(TAU * f * t + bend * Math.sin(TAU * 2 * f * t));
      const r = Math.sin(TAU * f * 1.003 * t + bend * Math.sin(TAU * 2 * f * 1.003 * t));
      outL[i0 + i] += l * env; outR[i0 + i] += r * env; revIn[i0 + i] += (l + r) * env * (send / 0.21);
    }
  }
  function riser(t0, t1, amp) {
    const i0 = at(t0), n = at(t1 - t0);
    const fl = new Filter(), fr = new Filter();
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      if ((i & 31) === 0) { const fc = 260 * Math.pow(36, u); fl.set(fc, 1.6); fr.set(fc * 1.07, 1.6); }
      fl.run(noise()); fr.run(noise());
      const env = Math.pow(u, 2.2) * (i > n - 300 ? (n - i) / 300 : 1) * amp;
      ph += (TAU * 180 * Math.pow(9, u)) / SR;
      const tone = Math.sin(ph) * 0.12;
      fxL[i0 + i] += (fl.bp + tone) * env; fxR[i0 + i] += (fr.bp + tone) * env;
      revIn[i0 + i] += (fl.bp + fr.bp) * env * 0.15;
    }
  }
  function impact(t0, amp, crash = 1) {
    const i0 = at(t0), n = at(2.4);
    const hl = new Filter(2600, 0.7), hr = new Filter(3000, 0.7);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      ph += (TAU * (36 + 70 * Math.exp(-t / 0.1))) / SR;
      const boom = Math.tanh(Math.sin(ph) * 1.5) * Math.exp(-t / 0.4) * 0.62 * amp;
      hl.run(noise()); hr.run(noise());
      const e = Math.exp(-t / 0.7) * 0.2 * amp * crash * Math.min(1, t / 0.002);
      fxL[i0 + i] += boom + hl.hp * e; fxR[i0 + i] += boom + hr.hp * e;
      revIn[i0 + i] += (hl.hp + hr.hp) * e * 0.35;
    }
  }
  function blip(t0, f0, f1, dur, amp) {
    const i0 = at(t0), n = at(dur);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const u = i / n;
      ph += (TAU * (f0 + (f1 - f0) * u)) / SR;
      const s = Math.sin(ph) * Math.sin(Math.PI * u) ** 0.6 * amp;
      fxL[i0 + i] += s; fxR[i0 + i] += s; revIn[i0 + i] += s * 0.4;
    }
  }
  function tick(t0, amp, pan = 0) {
    const i0 = at(t0), n = at(0.03);
    const f = new Filter(3800, 1.2);
    for (let i = 0; i < n; i++) {
      f.run(noise());
      const s = f.bp * Math.exp(-i / SR / 0.004) * amp;
      fxL[i0 + i] += s * (1 - pan); fxR[i0 + i] += s * (1 + pan);
    }
  }

  // The piece

  const CHORDS = {
    F: { bass: 41, pad: [53, 57, 60, 64], arp: [41, 48, 53, 57, 60, 64, 65, 69] },
    Am: { bass: 45, pad: [52, 57, 60, 67], arp: [45, 52, 57, 60, 64, 67, 69, 72] },
    Dm: { bass: 38, pad: [50, 53, 57, 64], arp: [38, 50, 53, 57, 60, 64, 65, 69] },
    Bb: { bass: 46, pad: [53, 57, 58, 62], arp: [46, 53, 57, 58, 62, 65, 69, 70] },
    C: { bass: 48, pad: [52, 55, 60, 62], arp: [48, 55, 60, 62, 64, 67, 72, 74] },
  };
  const PROG = {
    hook: ['Dm', 'Bb', 'C'], title: ['F'], home: ['F', 'Am', 'Bb', 'C'], answer: ['Dm', 'Bb', 'F', 'C', 'Dm', 'C'],
    crowd: ['F', 'Am', 'Bb', 'C', 'F'], replay: ['Dm', 'Bb', 'F', 'C', 'C'], timeline: ['Bb', 'F', 'C', 'Dm'],
    queue: ['Dm', 'Bb', 'F', 'C', 'C'], coingecko: ['F', 'Bb', 'C', 'C'], pulse: ['Dm', 'Bb', 'F', 'C', 'Bb', 'C'],
    share: ['F', 'Am', 'Bb'], solana: ['Dm', 'Bb', 'C'], outro: ['F', 'Bb', 'F'],
  };
  const LEVEL = {
    hook: [1, 1, 1], title: [0], home: [1, 2, 2, 2], answer: [2, 2, 3, 3, 2, 2], crowd: [2, 2, 2, 2, 2],
    replay: [2, 3, 3, 3, 2], timeline: [2, 2, 2, 2], queue: [2, 2, 3, 3, 2], coingecko: [3, 3, 3, 2],
    pulse: [1, 2, 2, 3, 3, 2], share: [2, 2, 1], solana: [2, 3, 3], outro: [2, 0, 0],
  };
  const chordOf = [], partOf = [], barIn = [], levelOf = [];
  for (const s of SCENES) {
    if (!PROG[s.id] || PROG[s.id].length !== s.bars || LEVEL[s.id].length !== s.bars) throw new Error(`the music has no chords or levels for every bar of the scene ${s.id}`);
    for (let k = 0; k < s.bars; k++) { chordOf.push(PROG[s.id][k]); partOf.push(s.id); barIn.push(k); levelOf.push(LEVEL[s.id][k]); }
  }
  const P16 = [0, 2, 4, 2, 5, 4, 2, 4, 6, 4, 2, 4, 5, 4, 7, 4];
  const P8 = [0, 2, 4, 5, 6, 5, 4, 2];

  for (let b = 0; b < BARS; ) {
    let e = b + 1;
    while (e < BARS && chordOf[e] === chordOf[b] && partOf[e] === partOf[b]) e++;
    pad(b * BAR, (e - b) * BAR, CHORDS[chordOf[b]].pad);
    b = e;
  }

  const softHats = (T, open) => {
    for (let s = 0; s < 16; s++) {
      const off = s % 4 === 2;
      if (off && open) hat(T + s * STEP, 0.22, 0.06, 0.2);
      else hat(T + s * STEP, off ? 0.26 : s % 2 ? 0.07 + rand() * 0.03 : 0.05, 0.018, s % 2 ? 0.2 : 0.05);
    }
  };
  const groove = (T, root, vel = 1) => {
    bassNote(T, root, 0.32, 0.8 * vel);
    for (const s of [6, 10]) bassNote(T + s * STEP, root, 0.18, 0.6 * vel);
    bassNote(T + 14 * STEP, root + 12, 0.12, 0.5 * vel);
  };

  for (let b = 0; b < BARS; b++) {
    const T = b * BAR, ch = CHORDS[chordOf[b]], lv = levelOf[b], p = partOf[b], k = barIn[b];
    if (lv === 0) {
      bassNote(T, ch.bass, BAR * 0.92, 0.32);
      [4, 5, 6, 7].forEach((n, q) => bell(T + q * BEAT, ch.arp[n] + 12, 0.34 - q * 0.04, 0.9, 0.1));
      if (p === 'outro' && k === scene('outro').bars - 1) bell(T, 77, 0.4, 1.3, 0.14);
    }
    if (lv === 1) {
      kick(T, 0.42); kick(T + 2 * BEAT, 0.34);
      for (let q = 0; q < 4; q++) hat(T + (q + 0.5) * BEAT, 0.16);
      bassNote(T, ch.bass, BAR * 0.45, 0.5);
      P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n] + 12, s % 2 ? 0.26 : 0.34, 0.4));
    }
    if (lv === 2) {
      for (let q = 0; q < 4; q++) kick(T + q * BEAT, 0.5);
      softHats(T, false);
      groove(T, ch.bass, 0.75);
      P8.forEach((n, s) => pluck(T + s * 2 * STEP, ch.arp[n] + 12, s % 2 ? 0.28 : 0.38, 0.5));
      if (k % 2) bell(T + 3 * BEAT, ch.arp[7] + 12, 0.16, 0.7, 0.1);
    }
    if (lv === 3) {
      for (let q = 0; q < 4; q++) kick(T + q * BEAT, 0.58);
      for (const q of [1, 3]) clap(T + q * BEAT, 0.38);
      softHats(T, true);
      groove(T, ch.bass, 0.85);
      P16.forEach((n, s) => pluck(T + s * STEP, ch.arp[n] + 12, s % 4 ? 0.24 : 0.34, 0.55));
    }
  }

  // What the picture does, made heard (times from video/timeline.mjs).
  const t = id => scene(id).start;
  const f2s = f => f / FPS;
  impact(cueAt('hook'), 0.45, 0.35);                     // the crowd takes its colours
  [2, 4, 5, 7].forEach((n, q) => bell(cueAt('hook') + q * 2 * STEP, CHORDS.Bb.arp[n] + 12, 0.32 - q * 0.03, 0.8, 0.12));
  riser(t('title') - BAR * 0.8, t('title'), 0.18);
  riser(t('home') - BAR * 0.6, t('home'), 0.14);
  blip(t('home') + f2s(MOMENTS.homeClick), 700, 1400, 0.09, 0.06);
  riser(t('answer') - BAR * 0.5, t('answer'), 0.16);
  impact(t('answer'), 0.4, 0.25);
  blip(t('replay') + f2s(MOMENTS.replayClick), 700, 1400, 0.09, 0.06);
  riser(t('coingecko') - BAR, t('coingecko'), 0.22);
  impact(t('coingecko'), 0.45, 0.3);
  blip(t('pulse') + f2s(MOMENTS.pulseClick), 700, 1400, 0.09, 0.06);
  [2, 4, 5, 7].forEach((n, q) => bell(cueAt('pulse') + 0.25 + q * 2 * STEP, CHORDS.Bb.arp[n] + 12, 0.3 - q * 0.03, 0.8, 0.12));
  blip(t('share') + f2s(MOMENTS.shareClick), 700, 1400, 0.09, 0.06);
  riser(t('solana') - BAR * 0.6, t('solana'), 0.16);
  riser(t('outro') - BAR, t('outro'), 0.3);
  impact(t('outro'), 0.6, 0.45);

  // The mix

  const padCut = s => {
    const b = Math.min(BARS - 1, Math.floor(s / BAR));
    const lv = levelOf[b];
    if (partOf[b] === 'outro' && barIn[b] >= scene('outro').bars - 1) return 2600 * Math.pow(0.35, Math.max(0, s - (DURATION - 4)) / 4);
    return [1300, 1700, 2300, 2900][lv];
  };
  const padGain = s => [1.45, 1.2, 1.0, 0.95][levelOf[Math.min(BARS - 1, Math.floor(s / BAR))]];
  {
    const fl = new Filter(), fr = new Filter(), thinL = new Filter(170, 0.7), thinR = new Filter(170, 0.7);
    for (let i = 0; i < len; i++) {
      if ((i & 31) === 0) { const fc = padCut(i / SR); fl.set(fc, 0.9); fr.set(fc, 0.9); }
      const g = padGain(i / SR);
      thinL.run(fl.run(padL[i])); thinR.run(fr.run(padR[i]));
      padL[i] = thinL.hp * g; padR[i] = thinR.hp * g;
      revIn[i] += (padL[i] + padR[i]) * 0.1;
    }
  }
  {
    const D = at(STEP * 3), bl = new Float32Array(D), br = new Float32Array(D);
    let lpL = 0, lpR = 0;
    for (let i = 0; i < len; i++) {
      const k = i % D, dl = bl[k], dr = br[k];
      lpL += 0.45 * (dl - lpL); lpR += 0.45 * (dr - lpR);
      const inL = arpL[i], inR = arpR[i];
      bl[k] = (inL + inR) * 0.5 + lpR * 0.42; br[k] = lpL * 0.42;
      arpL[i] = inL + dl * 0.4; arpR[i] = inR + dr * 0.4;
      revIn[i] += (inL + inR) * 0.12 + (dl + dr) * 0.06;
    }
  }
  const wetL = buf(), wetR = buf();
  {
    const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], PASSES = [556, 441, 341, 225];
    const lowCut = new Filter(260, 0.7);
    for (const [wet, spread] of [[wetL, 0], [wetR, 23]]) {
      const combs = COMBS.map(n => ({ b: new Float32Array(n + spread), i: 0, s: 0 }));
      const passes = PASSES.map(n => ({ b: new Float32Array(n + spread), i: 0 }));
      if (spread) lowCut.a = lowCut.b = 0;
      for (let i = 0; i < len; i++) {
        lowCut.run(revIn[i]);
        const x = lowCut.hp * 0.03;
        let y = 0;
        for (const c of combs) { const o = c.b[c.i]; c.s = o * 0.65 + c.s * 0.35; c.b[c.i] = x + c.s * 0.86; if (++c.i === c.b.length) c.i = 0; y += o; }
        for (const a of passes) { const o = a.b[a.i]; a.b[a.i] = y + o * 0.5; if (++a.i === a.b.length) a.i = 0; y = o - y; }
        wet[i] = y;
      }
    }
  }

  const outL = new Float32Array(N), outR = new Float32Array(N);
  let dry = 0, wet = 0;
  for (let i = 0; i < N; i++) {
    const d = duck[i], half = 1 - 0.5 * (1 - d);
    outL[i] = drumL[i] + fxL[i] + (bass[i] + padL[i]) * d + arpL[i] * half * 0.9;
    outR[i] = drumR[i] + fxR[i] + (bass[i] + padR[i]) * d + arpR[i] * half * 0.9;
    dry += outL[i] * outL[i] + outR[i] * outR[i];
    wet += wetL[i] * wetL[i] + wetR[i] * wetR[i];
  }
  const room = 0.28 * Math.sqrt(dry / Math.max(wet, 1e-12));
  const lowL = new Filter(28, 0.7), lowR = new Filter(28, 0.7);
  let top = 0;
  for (let i = 0; i < N; i++) {
    lowL.run(outL[i] + wetL[i] * room); lowR.run(outR[i] + wetR[i] * room);
    outL[i] = lowL.hp; outR[i] = lowR.hp;
    top = Math.max(top, Math.abs(outL[i]), Math.abs(outR[i]));
  }
  const drive = 1.5 / top;
  let peak = 0;
  for (let i = 0; i < N; i++) {
    const s = i / SR;
    const fade = Math.min(1, s / 0.03) * (s > DURATION - 1.6 ? 0.5 + 0.5 * Math.cos((Math.PI * (s - (DURATION - 1.6))) / 1.6) : 1);
    outL[i] = Math.tanh(outL[i] * drive) * fade; outR[i] = Math.tanh(outR[i] * drive) * fade;
    peak = Math.max(peak, Math.abs(outL[i]), Math.abs(outR[i]));
  }
  const gain = 0.89 / peak;
  const wav = Buffer.alloc(44 + N * 4);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + N * 4, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22); wav.writeUInt32LE(SR, 24);
  wav.writeUInt32LE(SR * 4, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(N * 4, 40);
  for (let i = 0; i < N; i++) {
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, outL[i] * gain)) * 32767), 44 + i * 4);
    wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, outR[i] * gain)) * 32767), 46 + i * 4);
  }
  return wav;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'video', 'music.wav');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const t0 = Date.now();
  fs.writeFileSync(out, renderMusic());
  console.log(`wrote ${out} (${DURATION.toFixed(1)} s) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
