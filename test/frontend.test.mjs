// Frontend static checks: the page works under the strict CSP (no inline script or style), every module
// import and asset path resolves, text is never written as HTML, and the CoinGecko attribution is present.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pub = fileURLToPath(new URL('../public/', import.meta.url));
const read = f => fs.readFileSync(path.join(pub, f), 'utf8');
const jsFiles = fs.readdirSync(pub).filter(f => f.endsWith('.js'));

test('index.html has no inline script or style, so the CSP (self only) allows everything', () => {
  const html = read('index.html');
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.match(m[1], /\bsrc="\//, 'every script is an external file');
    assert.equal(m[2].trim(), '', 'no inline script body');
  }
  assert.doesNotMatch(html, /\sstyle="/, 'no style attributes');
  assert.doesNotMatch(html, /<style\b/, 'no style blocks');
  assert.doesNotMatch(html, /\son[a-z]+="/, 'no inline event handlers');
});

test('modules never build markup from strings', () => {
  for (const f of jsFiles) {
    const src = read(f);
    assert.doesNotMatch(src, /\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=|document\.write/, f);
    assert.doesNotMatch(src, /setAttribute\(\s*['"]style['"]/, `${f} sets a style attribute, which the CSP blocks`);
  }
});

test('every relative import and every local asset resolves', () => {
  for (const f of jsFiles) {
    for (const m of read(f).matchAll(/from\s+'(\.\/[^']+)'/g)) assert.ok(fs.existsSync(path.join(pub, m[1])), `${f} imports ${m[1]}`);
  }
  const html = read('index.html');
  for (const m of html.matchAll(/(?:href|src)="(\/[^"#?]*)/g)) {
    if (['/', '/how', '/top'].includes(m[1])) continue;
    assert.ok(fs.existsSync(path.join(pub, m[1])), `index.html points to ${m[1]}`);
  }
  for (const m of read('styles.css').matchAll(/url\("(\/[^"]+)"\)/g)) assert.ok(fs.existsSync(path.join(pub, m[1])), `styles.css points to ${m[1]}`);
  assert.ok(fs.existsSync(path.join(pub, 'fonts', 'LICENSES.txt')), 'font licenses ship with the fonts');
});

test('CoinGecko attribution is on the page and next to the data blocks', () => {
  assert.match(read('index.html'), /Data from CoinGecko/);
  const app = read('app.js');
  assert.ok((app.match(/cgLink\(\)/g) || []).length >= 6, 'answer, crowd, timeline, trade, method and table carry the link');
  assert.match(read('queue.js'), /cgLink\(\)/);
  assert.match(read('ui.js'), /https:\/\/www\.coingecko\.com/);
});
