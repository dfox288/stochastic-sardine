// Strong mode (--strong): opt-in; the default model must stay exactly what 0.1.0 produced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { packBig, decodeBigPage, DEFAULT_PARAMS, STRONG_PARAMS } from '../src/index.mjs';
import { packBytes } from '../src/big.mjs';
import * as C from './corpus.mjs';

const opts = { strong: true, verify: false };

// Golden hashes taken from the 0.1.0 code on the same inputs: the coded bytes (pure model arithmetic) and the generated
// decoder text before deflate. Pinning these (not the page) keeps the check independent of the zlib build.
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const GOLDEN = {
  text: [() => [C.text(6000)], 'dddb0bdcfd0c1489', '3261fd5bd1bbc6b4'],
  unicode: [() => [C.jsUnicode()], '7f8e26b215531524', '1000a5c431a20ea1'],
  glsl: [() => [C.glsl()], '12ecb396e06c5b4f', '803c5729380bd726'],
  blobs: [() => [C.text(3000), C.binary(), C.binary(500, 9)], '2e2694dae2767ec6', '400f4a4a74295d9b'],
};
for (const [name, [parts, blobHash, decHash]] of Object.entries(GOLDEN)) {
  test(`default model is byte-identical to 0.1.0: ${name}`, () => {
    const p = parts(), r = packBytes(Buffer.concat(p), p.map((x) => x.length), { ...DEFAULT_PARAMS, sp: 0 });   // sp: 0, the model without self-priming
    assert.equal(sha(r.blob), blobHash, 'coded bytes changed');
    assert.equal(sha(r.dec), decHash, 'decoder text changed');
  });
}

// Break-it for the golden test: the strong model must hash differently, or the test could not tell the two apart.
test('the golden hashes tell the models apart', () => {
  const t = C.text(6000), r = packBytes(t, [t.length], { ...DEFAULT_PARAMS, ...STRONG_PARAMS });
  assert.notEqual(sha(r.blob), GOLDEN.text[1]);
  assert.notEqual(sha(r.dec), GOLDEN.text[2]);
});

const CASES = { text: C.text(), js: C.jsSample(), unicode: C.jsUnicode(), glsl: C.glsl(), empty: C.empty(), oneByte: C.oneByte() };
for (const [name, js] of Object.entries(CASES)) {
  test(`strong: round trip ${name}`, async () => {
    const d = decodeBigPage((await packBig(js, [], opts)).page);
    assert.deepEqual(d.js, js);
    assert.equal(d.blobs.length, 0);
  });
}

test('strong: JS + binary blobs (W0, W1, empty W2, 1-byte W3), onload tail', async () => {
  const js = C.text(3000), blobs = [C.binary(), C.binary(500, 9), C.empty(), Buffer.from([0])];
  const r = await packBig(js, blobs, { ...opts, onload: true });
  const d = decodeBigPage(r.page);
  assert.deepEqual(d.js, js);
  assert.equal(d.blobs.length, 4);
  blobs.forEach((b, i) => assert.deepEqual(Buffer.from(d.blobs[i]), b, `W${i}`));
  assert.match(d.tail, /onload\(\)$/);
});

test('strong: tuned (1 round) still decodes to the input', async () => {
  const js = C.glsl(6000), r = await packBig(js, [C.binary(800)], { ...opts, tune: 1 });
  assert.deepEqual(decodeBigPage(r.page).js, js);
  assert.deepEqual(r.params.x, ['num4']);
  assert.equal(r.params.mixs.length, 5);
});

test('strong: the same pack twice is the same page', async () => {
  const js = C.glsl(6000);
  assert.deepEqual((await packBig(js, [], opts)).page, (await packBig(js, [], opts)).page);
});

test('strong: smaller than the default model on a GLSL-heavy input (coded bytes and page)', async () => {
  const js = C.glsl(50000, 5);
  const a = await packBig(js, [], { verify: false }), b = await packBig(js, [], { ...opts, verify: true });
  assert.ok(b.sizes.coded < a.sizes.coded - 100, `coded ${b.sizes.coded} vs ${a.sizes.coded}`);
  assert.ok(b.sizes.page < a.sizes.page, `page ${b.sizes.page} vs ${a.sizes.page}`);
  assert.deepEqual(decodeBigPage(b.page).js, js);
});

// Break-it: a strong page with one coded byte changed must not decode to the input.
test('strong: a corrupted coded byte does not decode to the input', async () => {
  const js = C.glsl(8000), pg = Buffer.from((await packBig(js, [], opts)).page);
  const at = pg.indexOf('<script type=x id=j>') + 20 + 600;
  pg[at] = pg[at] === 200 ? 201 : 200;
  let out;
  try { out = decodeBigPage(pg).js; } catch { out = null; }
  assert.notDeepEqual(out, js);
});

test('strong: --strong on the command line; --js13k --strong is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sardine-strong-'));
  try {
    const inp = path.join(dir, 'a.js'), out = path.join(dir, 'a.html');
    fs.writeFileSync(inp, C.glsl(8000));
    const BIN = fileURLToPath(new URL('../bin/sardine.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [BIN, inp, '--strong', '-o', out], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /verified/);
    assert.deepEqual(decodeBigPage(fs.readFileSync(out)).js, fs.readFileSync(inp));
    const bad = spawnSync(process.execPath, [BIN, inp, '--js13k', '--strong', '-o', out], { encoding: 'utf8' });
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /--strong is for big mode/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
