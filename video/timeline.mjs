// The demo film's clock, shared by the picture (video/render.mjs) and the music (video/music.mjs).
// 90 beats a minute, so a bar is 2.667 s and exactly 80 frames at 30 frames a second (a beat is 20).
export const FPS = 30;
export const BPM = 90;
export const BEAT = 60 / BPM;
export const BAR = 4 * BEAT;
export const FRAMES_PER_BAR = Math.round(BAR * FPS); // 80

// Each scene and its length in bars. `cue` marks a moment inside a scene, in bars from its start,
// that the music hits too.
export const SCENES = [
  { id: 'hook', bars: 3, cue: 0.375 },    // the crowd of one real minute takes its colours (1 s in)
  { id: 'title', bars: 1 },
  { id: 'home', bars: 4 },             // the live home page, then a real example is clicked
  { id: 'answer', bars: 6 },           // the answer card: paid, sells for, the crowd's median
  { id: 'crowd', bars: 5 },            // the dots, and one wallet hovered
  { id: 'replay', bars: 5 },           // Replay is clicked
  { id: 'timeline', bars: 4 },
  { id: 'queue', bars: 5 },
  { id: 'coingecko', bars: 4 },        // the endpoints, on a card
  { id: 'pulse', bars: 6, cue: 1 },    // Check on them now: balances read on Solana, live
  { id: 'share', bars: 3 },            // the share card and the Blink
  { id: 'solana', bars: 3 },           // how Solana is used, with the live Action answer
  { id: 'outro', bars: 3 },            // held long enough to copy the links
];

// moments inside scenes, in frames from the scene's start, that the picture and the sound share
export const MOMENTS = {
  homeClick: 300,          // Try this example is clicked
  replayClick: 56,         // Replay is clicked
  pulseClick: 80,          // Check on them now is clicked (the cue)
  shareClick: 46,          // Share is clicked
};

let bar = 0;
for (const s of SCENES) { s.startBar = bar; s.start = bar * BAR; s.frames = s.bars * FRAMES_PER_BAR; s.firstFrame = bar * FRAMES_PER_BAR; bar += s.bars; }
export const BARS = bar;
export const DURATION = BARS * BAR;
export const FRAMES = BARS * FRAMES_PER_BAR;
export const scene = id => SCENES.find(s => s.id === id);
// seconds of a scene's cue
export const cueAt = id => { const s = scene(id); return s.start + (s.cue ?? 0) * BAR; };
// the cue in frames from the scene's start
export const cueFrame = id => (scene(id).cue ?? 0) * FRAMES_PER_BAR;
