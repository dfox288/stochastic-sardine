// Strong 2 (--strong2): opt-in on top of strong; the default model and the 0.2.0 strong model must stay exactly what they were.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { packBig, decodeBigPage, STRONG_PARAMS, STRONG2_PARAMS } from '../src/index.mjs';
import { packBytes } from '../src/big.mjs';
import * as C from './corpus.mjs';

const opts = { strong: 2, verify: false };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);

// Golden hashes taken from the 0.2.0 code (commit b8bdd6f) with terser and zopfli off, so they do not depend on those tools: the coded
// bytes and the generated decoder text of the strong model.
const PLAIN = { ...STRONG_PARAMS, terse: 0, zop: 0, sp: 0 };   // sp: 0, the model without self-priming (2026-12-22)
const GOLDEN = {
  text: [() => [C.text(6000)], '14d6ba234502bf29', 'b69124aa5604b492'],
  glsl: [() => [C.glsl()], '42a533bec7e78d3b', 'fe104e6a6f8d5ed4'],
  blobs: [() => [C.text(3000), C.binary(), C.binary(500, 9)], 'cf9ce8f1814429eb', 'c469bc3e4fc9ebb1'],
};
for (const [name, [parts, blobHash, decHash]] of Object.entries(GOLDEN)) {
  test(`strong model is byte-identical to 0.2.0: ${name}`, () => {
    const p = parts(), r = packBytes(Buffer.concat(p), p.map((x) => x.length), PLAIN);
    assert.equal(sha(r.blob), blobHash, 'coded bytes changed');
    assert.equal(sha(r.dec), decHash, 'decoder text changed');
  });
}
// Break-it for the golden test: strong 2 must hash differently.
test('the strong golden hashes tell strong and strong 2 apart', () => {
  const t = C.text(6000), r = packBytes(t, [t.length], { ...STRONG2_PARAMS, terse: 0, zop: 0 });
  assert.notEqual(sha(r.blob), GOLDEN.text[1]);
  assert.notEqual(sha(r.dec), GOLDEN.text[2]);
});

// brackets that close more often than they open, and a file that ends inside a word, a number and a bracket
const odd = Buffer.from(')]}'.repeat(40) + 'a=b=>(c=1,d=[2,{e:3}]);f(g(h,i),j(k));'.repeat(30) + 'x=f(12.5');
const CASES = { text: C.text(), js: C.jsSample(), unicode: C.jsUnicode(), glsl: C.glsl(), binary: C.binary(), odd, empty: C.empty(), oneByte: C.oneByte() };
for (const [name, js] of Object.entries(CASES)) {
  if (name === 'binary') continue;   // not UTF-8: goes in as a blob below
  test(`strong2: round trip ${name}`, async () => {
    const d = decodeBigPage((await packBig(js, [], opts)).page);
    assert.deepEqual(d.js, js);
    assert.equal(d.blobs.length, 0);
  });
}

test('strong2: JS + binary blobs (W0, W1, empty W2, 1-byte W3), onload tail', async () => {
  const js = C.jsSample(), blobs = [C.binary(), C.binary(500, 9), C.empty(), Buffer.from([0])];
  const r = await packBig(js, blobs, { ...opts, onload: true });
  const d = decodeBigPage(r.page);
  assert.deepEqual(d.js, js);
  assert.equal(d.blobs.length, 4);
  blobs.forEach((b, i) => assert.deepEqual(Buffer.from(d.blobs[i]), b, `W${i}`));
  assert.match(d.tail, /onload\(\)$/);
});

test('strong2: tuned (1 round) still decodes to the input', async () => {
  const js = C.glsl(6000), r = await packBig(js, [C.binary(800)], { ...opts, tune: 1 });
  assert.deepEqual(decodeBigPage(r.page).js, js);
  assert.equal(r.params.x[0], 'num4');   // the mixers read the number state: the tuner never drops it
});

test('strong2: the same pack twice is the same page', async () => {
  const js = C.jsSample();
  assert.deepEqual((await packBig(js, [], opts)).page, (await packBig(js, [], opts)).page);
});

test('strong2: fewer coded bytes than strong on JS', async () => {
  const js = Buffer.concat([C.jsSample(), fs.readFileSync(new URL('../src/sardine13k.mjs', import.meta.url)), fs.readFileSync(new URL('../src/tune.mjs', import.meta.url))]);
  const a = await packBig(js, [], { strong: true, verify: false }), b = await packBig(js, [], { ...opts, verify: true });
  assert.ok(b.sizes.coded < a.sizes.coded - 100, `coded ${b.sizes.coded} vs ${a.sizes.coded}`);
  assert.deepEqual(decodeBigPage(b.page).js, js);
});

// Break-it: a page with one coded byte changed must not decode to the input.
test('strong2: a corrupted coded byte does not decode to the input', async () => {
  const js = C.jsSample(), pg = Buffer.from((await packBig(js, [], opts)).page);
  const at = pg.indexOf('<script type=x id=j>') + 20 + 600;
  pg[at] = pg[at] === 200 ? 201 : 200;
  let out;
  try { out = decodeBigPage(pg).js; } catch { out = null; }
  assert.notDeepEqual(out, js);
});

test('strong2: --strong2 on the command line; --js13k --strong2 is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sardine-strong2-'));
  try {
    const inp = path.join(dir, 'a.js'), out = path.join(dir, 'a.html');
    fs.writeFileSync(inp, C.jsSample());
    const BIN = fileURLToPath(new URL('../bin/sardine.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [BIN, inp, '--strong2', '-o', out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /verified/);
    assert.deepEqual(decodeBigPage(fs.readFileSync(out)).js, fs.readFileSync(inp));
    const bad = spawnSync(process.execPath, [BIN, inp, '--js13k', '--strong2', '-o', out], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
