// Optional: the pages decode and run in headless Chrome (file://). Skipped when puppeteer is not installed.
//   SARDINE_PUPPETEER=<path to puppeteer or puppeteer-core entry>  CHROME=<chrome binary>  (both optional)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { packBig, packJs13k } from '../src/index.mjs';
import * as C from './corpus.mjs';

async function loadPuppeteer() {
  const tries = [process.env.SARDINE_PUPPETEER && pathToFileURL(process.env.SARDINE_PUPPETEER).href, 'puppeteer', 'puppeteer-core'].filter(Boolean);
  for (const t of tries) { try { return (await import(t)).default; } catch {} }
  return null;
}
const puppeteer = await loadPuppeteer();
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const executablePath = process.env.CHROME || (fs.existsSync(MAC_CHROME) ? MAC_CHROME : undefined);

test('pages decode and run in headless Chrome', { skip: !puppeteer && 'puppeteer not installed' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sardine-chrome-'));
  const browser = await puppeteer.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  try {
    // the packed JS reports what it saw: its own source length, the blob bytes, a unicode string, and whether onload fired
    const js = Buffer.from(`${C.text(4000).toString()}`.replace(/[^a-z .\n]/g, '').split('\n').map((l) => `//${l}`).join('\n') +
      `\nwindow.R={u:'Grüße 🐟',n:J.length,b:typeof W0=='object'?[...W0].reduce((a,x)=>a*31+x>>>0,7):null};onload=()=>R.loaded=1;`);
    const blob = C.binary(3000), want = [...blob].reduce((a, x) => (a * 31 + x) >>> 0, 7);
    const big = await packBig(js, [blob], { onload: true });
    const big2 = await packBig(js, [blob], { onload: true, strong: 2 });   // packed slots: BigUint64Array and three views of one buffer
    // transforms: SVG path deltas and a moved long string must come back exactly in the browser
    let sd = 99; const rnd = () => ((sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296); let px = 1600, py = 230;
    const pt = () => { px += (rnd() - 0.5) * 12; py += (rnd() - 0.5) * 12; return `${+px.toFixed(2)} ${+py.toFixed(2)}`; };
    const svg = Array.from({ length: 8 }, () => `<path d="M${pt()}${Array.from({ length: 30 }, () => `C${pt()} ${pt()} ${pt()}`).join('')}Z"/>`).join('') + 'x'.repeat(60);
    const js3 = Buffer.from(js.toString() + `\nR.s='${svg}';`);
    const big3 = await packBig(js3, [blob], { onload: true, strong: 2, xform: true });
    assert.ok(big3.sizes.xform?.svg, 'the SVG transform was kept');
    const p13 = await packJs13k(Buffer.from(`window.R={u:'Grüße 🐟',n:1};onload=()=>R.loaded=1;`));
    for (const [name, pg, check] of [
      ['big.html', big.page, (R) => { assert.equal(R.b, want); assert.equal(R.n, js.toString().length); }],
      ['big2.html', big2.page, (R) => { assert.equal(R.b, want); assert.equal(R.n, js.toString().length); }],
      ['big3.html', big3.page, (R) => { assert.equal(R.b, want); assert.equal(R.s, svg); }],
      ['js13k.html', p13.page, (R) => assert.equal(R.n, 1)],
    ]) {
      fs.writeFileSync(path.join(dir, name), pg);
      const p = await browser.newPage(), errs = [];
      p.on('pageerror', (e) => errs.push(e.message));
      await p.goto(pathToFileURL(path.join(dir, name)).href);
      await p.waitForFunction('window.R&&window.R.loaded', { timeout: 30000 });
      const R = await p.evaluate('window.R');
      assert.equal(R.u, 'Grüße 🐟', name);
      check(R);
      assert.deepEqual(errs, [], name);
      await p.close();
    }
  } finally {
    await browser.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
