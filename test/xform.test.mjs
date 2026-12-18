// Transforms (--xform): byte-exact, auto-selected, never larger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packBig, decodeBigPage } from '../src/index.mjs';
import { forward } from '../src/xform.mjs';

const inv = (X) => new Function('J', X.code.toString('utf8'))(X.js.toString('utf8'));
const SVG_A = 'M1606.75 230C1612.2 230 1619.18 232.232 1627.7 236.697C1636.22 241.161 1643.67 247.858 1650.06 256.787H80.9254V157.1L0.5 0.25Z';
const SVG_B = 'M525 261c2 0 4-1 4-5 0-10 0-16-9-16l-18 3h-1c-3 0-5-2-5-5s2-5 5-5l.5.25 1.5.5v-14h24V98z';
const SVG_ODD = 'M10,20 L30,40 1e2 5';   // commas and an exponent: neither style, stays as it is
const code = (extra = '') => `var a=[${Array.from({ length: 40 }, (_, i) => `f(${i},"${'vec3 p=vec3(1.,2.,3.)*sin(t);'.repeat(3)}${i}")`).join(',')}];${extra}`;

test('xform svg: both styles and relative curves come back exactly; an odd path is left alone', () => {
  const js = Buffer.from(code(`s='<path d="${SVG_A}"/><path d="${SVG_B}"/><path d="${SVG_ODD}"/>';t="<path d=\\"${SVG_A}\\"/>"`));
  const X = forward(js, { svg: true });
  assert.equal(X.used.svg, 3);
  assert.ok(!X.js.includes(SVG_A) && !X.js.includes(SVG_B) && X.js.includes(SVG_ODD));
  assert.equal(inv(X), js.toString());
});

test('xform str: long strings move behind the code and come back, with control characters and non-ASCII in the input', () => {
  const js = Buffer.from(code(`x="\\u0001 \x01\x02 Grüße 🐟";y='${'q'.repeat(100)}';z=\`${'w'.repeat(80)}\${a}\``));
  const X = forward(js, { str: true });
  assert.ok(X.used.str >= 40);
  assert.notEqual(X.js.toString(), js.toString());
  assert.equal(inv(X), js.toString());
});


test('xform: pages decode to the input byte for byte in every big mode, with a blob and --onload', async () => {
  const js = Buffer.from(code(`s='<path d="${SVG_A}${SVG_A.slice(1)}"/>'`)), blob = Buffer.from(Array.from({ length: 999 }, (_, i) => (i * 7) & 255));
  for (const strong of [false, true, 2]) {
    for (const onload of [false, true]) {
      const r = await packBig(js, [blob], { strong, onload, xform: true });
      const d = decodeBigPage(r.page);
      assert.ok(d.js.equals(js), `strong ${strong}`);
      assert.deepEqual(Buffer.from(d.blobs[0]), blob);
      assert.equal(d.blobs.length, 1);
    }
  }
});

test('xform: kept only when the page gets smaller; never larger, and a page with nothing to transform is the plain page', async () => {
  const svgs = Array.from({ length: 6 }, (_, k) => `<path d="M${1606 + k}.75 230C1612.2 ${230 + k} 1619.18 232.232 1627.7 236.697C1636.22 241.161 1643.67 247.858 1650.06 256.787H80.9254V157.1L0.5 0.25Z"/>`).join('');
  const js = Buffer.from(code(`s='${svgs}'`));
  for (const strong of [false, true, 2]) {
    const base = await packBig(js, [], { strong }), x = await packBig(js, [], { strong, xform: true });
    assert.ok(x.sizes.page <= base.sizes.page, `${x.sizes.page} against ${base.sizes.page}`);
    assert.ok(decodeBigPage(x.page).js.equals(js));
  }
  const plain = Buffer.from('let a=1;console.log(a)');   // no SVG, no long string: nothing to do
  for (const strong of [false, true, 2]) {
    const a = await packBig(plain, [], { strong }), b = await packBig(plain, [], { strong, xform: true });
    assert.ok(a.page.equals(b.page) && !b.sizes.xform);
  }
  // a long-string-only input where the move does not pay must not grow either
  const strs = Buffer.from(Array.from({ length: 5 }, (_, i) => `f${i}("${'abcdefghij'.repeat(6)}${i}")`).join(';'));
  const s0 = await packBig(strs, []), s1 = await packBig(strs, [], { xform: true });
  assert.ok(s1.sizes.page <= s0.sizes.page);
});

test('xform: the page that keeps the SVG transform is smaller on real path data', async () => {
  let s = 12345;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  let x = 1600, y = 230;   // outlines: absolute coordinates that wander a few units per point, like logo paths
  const pt = () => { x += (rnd() - 0.5) * 12; y += (rnd() - 0.5) * 12; return `${+x.toFixed(2)} ${+y.toFixed(2)}`; };
  const paths = Array.from({ length: 12 }, () => `<path d="M${pt()}${Array.from({ length: 40 }, () => `C${pt()} ${pt()} ${pt()}`).join('')}Z"/>`).join('');
  const js = Buffer.from(code(`s='${paths}'`));
  const base = await packBig(js, []), r = await packBig(js, [], { xform: true });
  assert.ok(r.sizes.xform?.svg, 'svg kept');
  assert.ok(r.sizes.page < base.sizes.page - 100, `${r.sizes.page} against ${base.sizes.page}`);
  assert.ok(decodeBigPage(r.page).js.equals(js));
});
