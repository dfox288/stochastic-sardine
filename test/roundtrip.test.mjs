// The safety property: every page decodes to exactly the input bytes. Both modes, tuned and untuned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packBig, packJs13k, decodeBigPage, decodeJs13kPage } from '../src/index.mjs';
import { pack as pack13, prepare, body, encode } from '../src/sardine13k.mjs';
import { unzipOne } from '../src/zip.mjs';
import * as C from './corpus.mjs';

const JS_CASES = { text: C.text(), js: C.jsSample(), unicode: C.jsUnicode(), empty: C.empty(), oneByte: C.oneByte() };
const opts = { verify: false };   // decode here, not inside pack, so a failure shows as a test failure

for (const [name, js] of Object.entries(JS_CASES)) {
  test(`big mode, untuned: ${name}`, async () => {
    const r = await packBig(js, [], opts);
    const d = decodeBigPage(r.page);
    assert.deepEqual(d.js, js);
    assert.equal(d.blobs.length, 0);
  });
  test(`js13k mode, untuned: ${name}`, async () => {
    const r = await packJs13k(js, opts);
    assert.deepEqual(decodeJs13kPage(r.page).js, js);
    assert.deepEqual(unzipOne(r.zip), r.page);
  });
}

test('big mode, untuned: JS + binary blobs (W0, W1, empty W2, 1-byte W3)', async () => {
  const js = C.text(3000), blobs = [C.binary(), C.binary(500, 9), C.empty(), Buffer.from([0])];
  const r = await packBig(js, blobs, opts);
  const d = decodeBigPage(r.page);
  assert.deepEqual(d.js, js);
  assert.equal(d.blobs.length, 4);
  blobs.forEach((b, i) => assert.deepEqual(Buffer.from(d.blobs[i]), b, `W${i}`));
});

test('big mode, untuned: empty JS + binary blob', async () => {
  const r = await packBig(C.empty(), [C.binary(2000)], opts);
  const d = decodeBigPage(r.page);
  assert.equal(d.js.length, 0);
  assert.deepEqual(Buffer.from(d.blobs[0]), C.binary(2000));
});

test('big mode, tuned (1 round): JS sample + blob', async () => {
  const js = C.jsSample(), blob = C.binary(1500);
  const r = await packBig(js, [blob], { ...opts, tune: 1 });
  const d = decodeBigPage(r.page);
  assert.deepEqual(d.js, js);
  assert.deepEqual(Buffer.from(d.blobs[0]), blob);
  assert.ok(r.sizes.tuned > 0 && r.sizes.page <= r.sizes.untuned);
});

test('big mode, tuned (1 round): tiny input', async () => {
  const r = await packBig(C.oneByte(), [], { ...opts, tune: 1 });
  assert.deepEqual(decodeBigPage(r.page).js, C.oneByte());
});

test('js13k mode, tuned (48 candidates): JS sample and unicode', async () => {
  for (const js of [C.jsSample(), C.jsUnicode()]) {
    const r = await packJs13k(js, { ...opts, tune: 48 });
    assert.deepEqual(decodeJs13kPage(r.page).js, js);
    assert.deepEqual(unzipOne(r.zip), r.page);
  }
});

test('big mode, --onload tail decodes the same bytes', async () => {
  const js = C.text(800), r = await packBig(js, [], { ...opts, onload: true });
  const d = decodeBigPage(r.page);
  assert.deepEqual(d.js, js);
  assert.match(d.tail, /onload\(\)$/);
});

// js13k pages carry JS only (the CLI rejects --bin there), so the js13k coder is checked on binary at the coder level:
// run the generated decoder body on the coded digits and compare the bytes.
test('js13k coder, binary bytes (8-bit coding)', () => {
  for (const bin of [C.binary(), Buffer.from([255]), C.empty()]) {
    const P = prepare(bin);
    assert.equal(P.b7, bin.some((b) => b > 127) ? 0 : 1);
    const O = { b7: P.b7 }, digits = encode(P.bytes, O).toString('latin1');
    const o = new Function('I', `var z,r,h,o,p,k,W,V,H,D,K,T,R,l,A,G,Q,w,g,b,c,E,C,v,u,M,S,F,y,t,U,e,a,B,q,m,X;${body(O, P.bytes.length, 'dec')};return o`)(digits);
    assert.deepEqual(Buffer.from(o), bin);
  }
});

test('the default verify step passes on a normal pack (both modes)', async () => {
  const js = C.text(2000);
  assert.ok((await packBig(js)).sizes.decodeMs >= 0);
  assert.ok((await packJs13k(js)).sizes.decodeMs >= 0);
});

// Break-it: the comparisons above must be able to fail. A page with one coded byte changed must not decode to the input.
test('a page with one corrupted coded byte does not decode to the input (both modes)', async () => {
  const js = C.jsSample();
  const big = Buffer.from((await packBig(js, [], opts)).page);
  const at = big.indexOf('<script type=x id=j>') + 20 + 3000;
  big[at] = big[at] === 200 ? 201 : 200;
  let out;
  try { out = decodeBigPage(big).js; } catch { out = null; }
  assert.notDeepEqual(out, js);

  const r13 = await packJs13k(js, opts), p13 = Buffer.from(r13.page);
  const at13 = p13.indexOf("<script>I='") + 11 + 3000;
  p13[at13] = p13[at13] === 65 ? 66 : 65;
  try { out = decodeJs13kPage(p13).js; } catch { out = null; }
  assert.notDeepEqual(out, js);
});

test('js13k pack ignores a stale b7 option', () => {
  const js = C.jsUnicode(), r = pack13(js, { b7: 0 });
  assert.deepEqual(decodeJs13kPage(r.page).js, js);
});
