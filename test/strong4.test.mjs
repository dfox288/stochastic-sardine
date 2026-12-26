// Strong 4 (--strong4; research 2026-12-26): opt-in on top of strong 3, which must stay exactly what it was (its goldens are in
// strong3.test.mjs and selfprime.test.mjs and are not touched by this file).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { packBig, decodeBigPage, STRONG3_PARAMS, STRONG4_PARAMS } from '../src/index.mjs';
import { packBytes, page, strong4For, MIX_STMT, SPACE4, LP_CANDIDATES, tuneScore } from '../src/big.mjs';
import { body } from '../src/sardine.mjs';
import { findScopes } from '../src/tune.mjs';
import * as C from './corpus.mjs';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const PLAIN = { terse: 0, zop: 0 };
const P4 = { ...STRONG4_PARAMS, lp: [4, 3] };
const run = (parts, P) => packBytes(Buffer.concat(parts), parts.map((x) => x.length), { ...P, ...PLAIN });

// Goldens taken from this code (terser and zopfli off): the coded bytes and the decoder text of the full strong-4 preset.
const GOLDEN = {
  text: [() => [C.text(6000)], 'f36c2d40a6abdb58', '606a0890f4a85df9'],
  glsl: [() => [C.glsl()], 'b68721838fd3788a', '6e7d10ebb0b8ffb8'],
  blobs: [() => [C.text(3000), C.binary(), C.binary(500, 9)], 'c756509dff03191e', '8639513aa47a5f34'],
};
for (const [name, [parts, blobHash, decHash]] of Object.entries(GOLDEN)) {
  test(`strong 4: golden coded bytes and decoder text: ${name}`, () => {
    const r = run(parts(), P4);
    assert.equal(sha(r.blob), blobHash, `coded bytes changed: ${sha(r.blob)}`);
    assert.equal(sha(r.dec), decHash, `decoder text changed: ${sha(r.dec)}`);
  });
}

// break-it: one coded byte changed, and the page no longer gives back the input
test('break-it: a corrupted coded byte does not decode to the input', () => {
  const t = C.glsl(5000), r = run([t], { ...P4, cb: 16 });
  const good = page('', r);
  assert.deepEqual(Buffer.from(decodeBigPage(good).js), t);
  const at = good.indexOf('id=j>') + 5;
  for (const off of [0, r.blob.length >> 1]) {
    const bad = Buffer.from(good);
    bad[at + off] = bad[at + off] === 65 ? 66 : 65;
    let out = null;
    try { out = Buffer.from(decodeBigPage(bad).js); } catch { /* a throw is a failed decode too */ }
    assert.ok(!out || !out.equals(t), `byte ${off} of the coded data changed and the input still came out`);
  }
});

test('each strong-4 part changes the coded bytes and the decoder', () => {
  const p = [C.glsl()], full = run(p, P4);
  const cuts = { loc: { x: P4.x.filter((x) => x !== 'loc') }, 'one loc context': { x: P4.x.map((x) => (x === 'loc' ? 'loc-4' : x)) }, lp: { lp: [2, 1] },
    'the statement mixer': { mixs: P4.mixs.filter((m) => m !== MIX_STMT) }, w32: { w32: 0 }, gl: { gl: 0 } };
  for (const [name, o] of Object.entries(cuts)) {
    const r = run(p, { ...P4, ...o });
    if (name !== 'w32' && name !== 'gl') assert.notEqual(sha(r.blob), sha(full.blob), name);   // Float32 weights and one let may code the same bytes
    assert.notEqual(sha(r.dec), sha(full.dec), name);
  }
});

test('the strong-4 options emit nothing when they are off: strong 3 has no scope state and keeps Float64 weights', () => {
  const b3 = body({ ...STRONG3_PARAMS }, 1000, 'dec');
  for (const nm of ['fs', 'f4', 'f5', 'lm', 'SE']) assert.doesNotMatch(b3, new RegExp(`\\b${nm}\\b`), nm);
  assert.doesNotMatch(b3, /Float32Array\(\d+\);?,?Wm|Wt=new Float32Array/);
  const b4 = body({ ...P4 }, 1000, 'dec');
  for (const nm of ['fs', 'f4', 'f5', 'lm', 'SE']) assert.match(b4, new RegExp(`\\b${nm}\\b`), nm);
  assert.match(b4, /Wt=new Float32Array/);
});

const CASES = { text: C.text(), js: C.jsSample(), unicode: C.jsUnicode(), glsl: C.glsl(), odd: Buffer.from(')]}'.repeat(40) + 'a=b=>{let c=1;{d(`${c}`)}};'.repeat(30) + 'x=f(12.5'), empty: C.empty(), oneByte: C.oneByte() };
for (const [name, js] of Object.entries(CASES)) {
  for (const boost of [true, false]) {
    test(`strong 4${boost ? '' : ' (full preset)'}: round trip ${name}`, async () => {
      const d = decodeBigPage((await packBig(js, [], { strong: 4, boost, verify: false })).page);
      assert.deepEqual(d.js, js);
      assert.equal(d.blobs.length, 0);
    });
  }
}

test('strong 4: JS + binary blobs, onload tail', async () => {
  const js = C.jsSample(), blobs = [C.binary(), C.binary(500, 9), C.empty(), Buffer.from([0])];
  const d = decodeBigPage((await packBig(js, blobs, { strong: 4, boost: false, verify: false, onload: true })).page);
  assert.deepEqual(d.js, js);
  blobs.forEach((b, i) => assert.deepEqual(Buffer.from(d.blobs[i]), b, `W${i}`));
  assert.match(d.tail, /onload\(\)$/);
});

test('lp: packBig searches it, writes it into the params, and keeps a given one', async () => {
  const js = C.glsl(5000);
  const found = (await packBig(js, [], { strong: 4, verify: false, params: { cb: 16 } })).params.lp;
  assert.ok(LP_CANDIDATES.some((c) => c.join() === found.join()), `lp ${found}`);
  const given = (await packBig(js, [], { strong: 4, verify: false, params: { cb: 16, lp: [9, 8] } })).params.lp;
  assert.deepEqual(given, [9, 8]);
});

test('findScopes picks the candidate that packs smallest', async () => {
  const t = C.glsl(5000), O = { ...P4, cb: 16 };
  const sizes = LP_CANDIDATES.map((lp) => tuneScore(t, [t.length], { ...O, lp: [...lp] }));
  assert.deepEqual(await findScopes(t, [t.length], O, { workers: 2 }), [...LP_CANDIDATES[sizes.indexOf(Math.min(...sizes))]]);
  assert.ok(new Set(sizes).size > 1, 'the candidates differ on this input');
});

test('strong4For: what a small input does not earn back is left out', () => {
  assert.deepEqual(strong4For(300000), { ...STRONG4_PARAMS });
  const mid = strong4For(110000), small = strong4For(60000);
  assert.ok(mid.rn && !mid.em && !mid.x.includes('brk') && mid.x.includes('loc'));
  assert.ok(!('rn' in small) && !('em' in small) && !small.x.includes('brk') && small.x.includes('loc'));
});

test('SPACE4: every selector candidate and every drop move gives a model that codes and decodes', () => {
  const t = C.glsl(1500), P = { ...P4, cb: 16, ...PLAIN };
  const cands = [...SPACE4['mixs.8'].map((m) => ({ ...P, mixs: P.mixs.map((x, i) => (i === 8 ? m : x)) })),
    ...SPACE4.x(P).map((x) => ({ ...P, x })), ...SPACE4.lp.map((lp) => ({ ...P, lp }))];
  for (const O of cands) {
    const d = decodeBigPage(page('', packBytes(t, [t.length], O)));
    assert.deepEqual(Buffer.from(d.js), t, JSON.stringify(O.mixs) + ' ' + O.x.join() + ' ' + O.lp);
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
  test(`strong 4: bench round trip ${name}`, { skip: !fs.existsSync(BENCH) && 'no bench data' }, async () => {
    const js = (await benchInputs())[name](), r = await packBig(js, [], { strong: 4, verify: false, params: { terse: 0, zop: 0, lp: [3, 2] } });
    assert.deepEqual(Buffer.from(decodeBigPage(r.page).js), js);
  });
}
