// --fetch: the page fetches its own bytes instead of reading them from the DOM as text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { packBig, decodeBigPage } from '../src/index.mjs';
import * as C from './corpus.mjs';

for (const strong of [false, true, 2, 3, 4]) {
  test(`fetch: round trip and smaller than the text page (strong: ${strong})`, async () => {
    const js = Buffer.from(C.text(5000)), blob = C.binary(1000), head = '<!doctype html><title>x</title>';
    const text = await packBig(js, [blob], { strong, head }), r = await packBig(js, [blob], { strong, head, fetch: true, onload: true });
    const d = decodeBigPage(r.page);
    assert.deepEqual(d.js, js);
    assert.deepEqual(Buffer.from(d.blobs[0]), Buffer.from(blob));
    assert.ok(r.page.length < text.page.length, `${r.page.length} against ${text.page.length}`);
    assert.ok(r.page.toString('latin1').startsWith(`${head}<svg onload="fetch`));
    assert.ok(!r.page.includes('charset'));
  });
}

test('fetch: the offset in the loader fits heads around a change of its digits', async () => {
  const js = Buffer.from('window.R=1;'.repeat(40));
  for (const n of [0, 1, 811, 812, 813, 814, 815, 816, 9810, 9814]) {
    const { page } = await packBig(js, [], { head: 'x'.repeat(n), fetch: true });   // verified by packBig
    assert.deepEqual(decodeBigPage(page).js, js);
  }
});

test('fetch: a page edited in front of the data is refused', async () => {
  const { page } = await packBig(Buffer.from('window.R=1;'.repeat(40)), [], { fetch: true });
  assert.throws(() => decodeBigPage(Buffer.concat([Buffer.from('<title>x</title>'), page])), /wrong offset/);
});

// as in chrome.test.mjs: SARDINE_PUPPETEER, CHROME
async function loadPuppeteer() {
  const tries = [process.env.SARDINE_PUPPETEER && pathToFileURL(process.env.SARDINE_PUPPETEER).href, 'puppeteer', 'puppeteer-core'].filter(Boolean);
  for (const t of tries) { try { return (await import(t)).default; } catch {} }
  return null;
}
const puppeteer = await loadPuppeteer();
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const executablePath = process.env.CHROME || (fs.existsSync(MAC_CHROME) ? MAC_CHROME : undefined);

test('fetch: runs in headless Chrome whatever charset the server sends', { skip: !puppeteer && 'puppeteer not installed' }, async () => {
  const js = Buffer.from(`//${C.text(4000).toString().replace(/[^a-z .]/g, '')}\nwindow.R={u:'Grüße 🐟',n:J.length,b:W0.length};onload=()=>R.loaded=1;`);
  const { page } = await packBig(js, [C.binary(3000)], { onload: true, strong: 3, fetch: true });
  const server = http.createServer((q, s) => { s.writeHead(200, { 'content-type': `text/html${q.url.slice(1) && `; charset=${q.url.slice(1)}`}` }); s.end(page); });
  const browser = await puppeteer.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  await new Promise((r) => server.listen(0, r));
  try {
    for (const charset of ['', 'utf-8', 'windows-1252', 'shift_jis']) {
      const p = await browser.newPage(), errs = [];
      p.on('pageerror', (e) => errs.push(e.message));
      await p.goto(`http://localhost:${server.address().port}/${charset}`);
      await p.waitForFunction('window.R&&window.R.loaded', { timeout: 30000 });
      assert.deepEqual(await p.evaluate('window.R'), { u: 'Grüße 🐟', n: js.toString().length, b: 3000, loaded: 1 }, charset);
      assert.deepEqual(errs, [], charset);
      await p.close();
    }
  } finally { await browser.close(); server.close(); }
});
