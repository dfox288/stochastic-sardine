// Strong 3 (--strong3; research 2026-12-19/20): opt-in on top of strong 2. The default, strong and strong 2 models must stay exactly what
// they were (their goldens are in strong.test.mjs, strong2.test.mjs and boost.test.mjs and are not touched by this file).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { packBig, decodeBigPage, STRONG2_PARAMS, STRONG3_PARAMS, DEFAULT_PARAMS } from '../src/index.mjs';
import { packBytes, strong3For, SEL3, SPACE3 } from '../src/big.mjs';
import { body, XA } from '../src/sardine.mjs';
import * as C from './corpus.mjs';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const PLAIN = { terse: 0, zop: 0 };
const run = (parts, P) => packBytes(Buffer.concat(parts), parts.map((x) => x.length), { ...P, ...PLAIN });

// Goldens taken from this code (terser and zopfli off): the coded bytes and the decoder text of the full strong-3 preset.
const GOLDEN = {
  text: [() => [C.text(6000)], 'a5fbf875577afa6d', 'b0281cbd46d08144'],
  glsl: [() => [C.glsl()], 'b185b9822129f1fd', 'e4ade0adc11dec9d'],
  blobs: [() => [C.text(3000), C.binary(), C.binary(500, 9)], '229843461b09f5b0', '630ba1ff82bebecd'],
};
for (const [name, [parts, blobHash, decHash]] of Object.entries(GOLDEN)) {
  test(`strong 3: golden coded bytes and decoder text: ${name}`, () => {
    const r = run(parts(), { ...STRONG3_PARAMS, sp: 0 });   // sp: 0, the model as it was (self-priming came later: selfprime.test.mjs)
    assert.equal(sha(r.blob), blobHash, 'coded bytes changed');
    assert.equal(sha(r.dec), decHash, 'decoder text changed');
  });
}

// Break-it for the goldens, and the proof that each part is live: taking one out changes the coded bytes and the decoder text.
test('each strong-3 part changes the coded bytes and the decoder', () => {
  const p = [C.glsl()], full = run(p, STRONG3_PARAMS);
  const without = (nm) => STRONG3_PARAMS.x.filter((x) => x !== nm);
  const cuts = { rn: { rn: 0 }, brk: { x: without('brk') }, 'the statement history': { x: STRONG3_PARAMS.x.map((x) => (x === 'brk' ? 'brk-1' : x)) }, 'one skel context': { x: STRONG3_PARAMS.x.map((x) => (x === 'skel' ? 'skel-6' : x)) }, ue: { ue: 0 },
    'a selector': { mixs: STRONG3_PARAMS.mixs.map((m, i) => (i === 3 ? SEL3.gram : m)) }, nul: { nul: 0 } };
  for (const [name, o] of Object.entries(cuts)) {
    const r = run(p, { ...STRONG3_PARAMS, ...o });
    assert.notEqual(sha(r.blob), sha(full.blob), name);
    assert.notEqual(sha(r.dec), sha(full.dec), name);
  }
});

test('the strong-3 options emit nothing when they are off: strong 2 has no run map, no skeleton state', () => {
  const b = body({ ...STRONG2_PARAMS }, 1000, 'dec');
  for (const nm of ['RT', 'RX', 'RE', 'RQ', 'rm', 'sk', 'pu', 'KB', 'ks']) assert.doesNotMatch(b, new RegExp(`\\b${nm}\\b`), nm);
  const b3 = body({ ...STRONG3_PARAMS }, 1000, 'dec');
  for (const nm of ['RT', 'sk', 'KB', 'ks']) assert.match(b3, new RegExp(`\\b${nm}\\b`), nm);
});

const odd = Buffer.from(')]}'.repeat(40) + 'a=b=>(c=1,d=[2,{e:3}]);f(g(h,i),j(k));'.repeat(30) + 'x=f(12.5');
const CASES = { text: C.text(), js: C.jsSample(), unicode: C.jsUnicode(), glsl: C.glsl(), odd, empty: C.empty(), oneByte: C.oneByte() };
for (const [name, js] of Object.entries(CASES)) {
  for (const boost of [true, false]) {   // boost: true = cut down by input size (what the CLI does), false = the full preset on any input
    test(`strong 3${boost ? '' : ' (full preset)'}: round trip ${name}`, async () => {
      const d = decodeBigPage((await packBig(js, [], { strong: 3, boost, verify: false })).page);
      assert.deepEqual(d.js, js);
      assert.equal(d.blobs.length, 0);
    });
  }
}

test('strong 3: JS + binary blobs (W0, W1, empty W2, 1-byte W3), onload tail, with NUL digits (the preset) and without', async () => {
  const js = C.jsSample(), blobs = [C.binary(), C.binary(500, 9), C.empty(), Buffer.from([0])];
  for (const params of [undefined, { nul: 0 }]) {
    const r = await packBig(js, blobs, { strong: 3, boost: false, verify: false, onload: true, params });
    const d = decodeBigPage(r.page);
    assert.deepEqual(d.js, js);
    blobs.forEach((b, i) => assert.deepEqual(Buffer.from(d.blobs[i]), b, `W${i}`));
    assert.match(d.tail, /onload\(\)$/);
    const coded = r.page.subarray(r.page.indexOf('id=j>') + 5, r.page.indexOf('</script>'));
    assert.equal(coded.includes(0), !params, 'strong 3 writes NUL digits (nul), and none with nul: 0');
  }
});

test('nul: radix 255 on the default model round-trips and is shorter than radix 254', async () => {
  const js = C.jsSample(), a = await packBig(js, [], { verify: false }), b = await packBig(js, [], { verify: false, params: { ...DEFAULT_PARAMS, nul: 1 } });
  assert.deepEqual(decodeBigPage(b.page).js, js);
  assert.ok(b.page.length < a.page.length, `${b.page.length} < ${a.page.length}`);
});

test('strong3For: what a small input does not earn back is left out', () => {
  const full = strong3For(300000), mid = strong3For(110000), small = strong3For(60000);
  assert.deepEqual(full, { ...STRONG3_PARAMS });
  assert.ok(mid.rn && !mid.em && !mid.x.includes('brk') && mid.x.includes('skel'), '100 to 128 KB: run map, no brk, no em');
  assert.ok(!small.rn && !small.em && !small.x.includes('brk') && small.x.includes('skel') && small.nul === 1, 'under 96 KB: no run map');
  assert.ok(!('rn' in small) && !('em' in small), 'left out, not set to 0 (a params file stays clean)');
});

test('strong 3: tuned (1 round, the selector and drop moves) still decodes to the input', async () => {
  const js = C.glsl(5000);
  const r = await packBig(js, [], { strong: 3, boost: false, verify: false, tune: 1, workers: 4, params: { cb: 16 } });
  assert.deepEqual(decodeBigPage(r.page).js, js);
  assert.ok(r.sizes.tuned <= r.sizes.untuned);
});

test('SPACE3: every selector candidate and every drop move gives a model that codes and decodes', () => {
  const t = C.glsl(1500), P = { ...STRONG3_PARAMS, cb: 16, ...PLAIN };
  const cands = [...Object.values(SEL3).map((m) => ({ ...P, mixs: P.mixs.map((x, i) => (i === 3 ? m : x)) })), ...SPACE3.x(P).map((x) => ({ ...P, x })), ...SPACE3.sel(P).map((sel) => ({ ...P, sel }))];
  for (const O of cands) {
    const r = packBytes(t, [t.length], O), d = decodeBigPage(Buffer.concat([Buffer.from('<meta charset=windows-1252><script type=x id=j>', 'latin1'), r.blob, Buffer.from('</script><script type=x id=k>', 'latin1'), r.pg, Buffer.from(`</script><script>${r.loader}</script>`, 'latin1')]));
    assert.deepEqual(Buffer.from(d.js), t, JSON.stringify(O.mixs[3]) + ' ' + O.x.join());
  }
});

// The bench set (not in the repository: bench/data of the main checkout, or SARDINE_BENCH_DATA). Skipped when it is not there.
const BENCH = process.env.SARDINE_BENCH_DATA || new URL('../../stochastic-sardine/bench/data/', import.meta.url).pathname;
const benchInputs = async () => {
  const { unpng } = await import('../bench/unpng.mjs');
  return { 'Set-A': () => Buffer.from(unpng(fs.readFileSync(BENCH + 'set-a/pages/set-a.html'))), 'Decompress of Empty': () => Buffer.from(unpng(fs.readFileSync(BENCH + 'Decompress_of_Empty/pages/decompress_of_empty.html'))),
    '0mix': () => fs.readFileSync(BENCH + 'mashi/tests/data/0mix-by-0b5vr-unpacked.js'), 'Dante (js13k 2022)': () => fs.readFileSync(BENCH + 'js13k-2022/dist/2-minify/index.js') };
};
for (const name of ['Set-A', 'Decompress of Empty', '0mix', 'Dante (js13k 2022)']) {
  test(`strong 3: bench round trip ${name}`, { skip: !fs.existsSync(BENCH) && 'no bench data' }, async () => {
    const js = (await benchInputs())[name](), r = await packBig(js, [], { strong: 3, verify: false, params: { terse: 0, zop: 0 } });
    assert.deepEqual(Buffer.from(decodeBigPage(r.page).js), js);
  });
}
