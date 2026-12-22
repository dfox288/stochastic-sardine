// Boost stages (fe, em, l2; research 2026-12-19): the options of the layer-1/layer-2 mixers, added to the presets by input size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { packBig, decodeBigPage, STRONG_PARAMS, STRONG2_PARAMS, DEFAULT_PARAMS } from '../src/index.mjs';
import { packBytes, boostFor } from '../src/big.mjs';
import { packJs13k } from '../src/index.mjs';
import * as C from './corpus.mjs';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const NOBOOST = { terse: 0, zop: 0 };
const run = (t, P) => packBytes(t, [t.length], { ...P, ...NOBOOST });

// New goldens (taken from this code, terser and zopfli off): the strong-2 model with fe .5, em, l2 on the 6,000-byte text of
// strong2.test.mjs. They pin the new mixer arithmetic: the coded bytes and the decoder text. The old goldens (strong2.test.mjs,
// strong.test.mjs) stay as they were: with the options off nothing is emitted, so 0.3.0 models are byte-identical.
const GOLD = { blob: 'a3a6f3d5ef0e6ec9', dec: '963c152d3296f907' };
test('boost model: golden coded bytes and decoder text (strong 2 + fe, em, l2)', () => {
  const t = C.text(6000), r = run(t, { ...STRONG2_PARAMS, fe: 0.5, em: 1, l2: 1, sp: 0 });   // sp: 0, the model as it was (self-priming came later: selfprime.test.mjs)
  assert.equal(sha(r.blob), GOLD.blob, 'coded bytes changed');
  assert.equal(sha(r.dec), GOLD.dec, 'decoder text changed');
});

test('each boost option changes the coded bytes and the decoder (break-it for the goldens)', () => {
  const t = C.text(6000), base = run(t, STRONG2_PARAMS);
  for (const o of [{ fe: 0.5 }, { em: 1 }, { l2: 1 }]) {
    const r = run(t, { ...STRONG2_PARAMS, ...o });
    assert.notEqual(sha(r.blob), sha(base.blob), JSON.stringify(o));
    assert.notEqual(sha(r.dec), sha(base.dec), JSON.stringify(o));
  }
  const off = run(t, { ...STRONG2_PARAMS, fe: 0, em: 0, l2: 0 });
  assert.equal(sha(off.blob), sha(base.blob));
  assert.equal(sha(off.dec), sha(base.dec));
});

test('boostFor: nothing under 40 KB, fe from 40 KB, em (and l2 in strong 2) from 128 KB', () => {
  assert.deepEqual(boostFor(2, 40000), {});
  assert.deepEqual(boostFor(0, 100000), { fe: 0.5 });
  assert.deepEqual(boostFor(1, 100000), { fe: 0.5 });
  assert.deepEqual(boostFor(0, 300000), { fe: 0.5 });
  assert.deepEqual(boostFor(1, 300000), { fe: 0.5, em: 1 });
  assert.deepEqual(boostFor(2, 300000), { fe: 0.5, em: 1, l2: 1 });
});

for (const [name, strong, P] of [['default', false, DEFAULT_PARAMS], ['strong', true, STRONG_PARAMS], ['strong2', 2, STRONG2_PARAMS]]) {
  test(`${name}: every boost option round-trips (JS + blobs)`, async () => {
    const js = C.jsSample(), blobs = [C.binary(), C.binary(500, 9)];
    const r = await packBig(js, blobs, { strong, verify: false, params: { ...P, fe: 0.5, em: 1, l2: 1 } });
    const d = decodeBigPage(r.page);
    assert.deepEqual(d.js, js);
    blobs.forEach((b, i) => assert.deepEqual(Buffer.from(d.blobs[i]), b));
  });
}

test('packBig: small inputs get no boost, big ones do; --no-boost (boost: false) and explicit params win', async () => {
  const small = C.text(3000), r = await packBig(small, [], { strong: 2, verify: false });
  assert.equal(r.params.fe, undefined);
  const a = await packBig(C.jsSample(), [C.binary(40000)], { verify: false });
  assert.equal(a.params.fe, 0.5);
  assert.equal(a.params.em, undefined);
  const b = await packBig(C.jsSample(), [C.binary(40000)], { verify: false, boost: false });
  assert.equal(b.params.fe, undefined);
  const c = await packBig(C.jsSample(), [C.binary(40000)], { verify: false, params: { ...DEFAULT_PARAMS } });
  assert.equal(c.params.fe, undefined);
  assert.deepEqual(decodeBigPage(a.page).js, C.jsSample());
});

test('js13k: fe in the two-layer mixer round-trips and changes the page', async () => {
  const js = C.jsSample(), P = { mode: '2l', mx: [['0', 1], ['v', 128], ['c', 128]] };
  const a = await packJs13k(js, { params: P }), b = await packJs13k(js, { params: { ...P, fe: 1 } });   // verify is on: it decodes the page
  assert.notDeepEqual(a.page, b.page);
});
