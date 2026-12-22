// Self-priming (sp, research 2026-12-22; on in the strong 2 and strong 3 presets): the model runs over the decoder closure's own source
// before the payload. The encoder must prime on exactly the text the page's decoder reads with Function.prototype.toString; one byte
// off and every byte after it decodes wrong, so the round trips below are the guard (chrome.test.mjs runs a strong-2 page in Chrome).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { packBig, decodeBigPage, STRONG2_PARAMS, STRONG3_PARAMS, DEFAULT_PARAMS } from '../src/index.mjs';
import { packBytes } from '../src/big.mjs';
import { primeText, decoderJS, encode } from '../src/sardine.mjs';
import * as C from './corpus.mjs';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const PLAIN = { terse: 0, zop: 0 };
const pageOf = (r) => Buffer.concat([Buffer.from('<meta charset=windows-1252><script type=x id=j>', 'latin1'), r.blob, Buffer.from('</script><script type=x id=k>', 'latin1'), r.pg, Buffer.from(`</script><script>${r.loader}</script>`, 'latin1')]);

// Goldens taken from this code (terser and zopfli off): strong 3 with self-priming, the coded bytes and the decoder text.
const GOLD = { blob: '5d6c4894e07157aa', dec: '828de17210d74721' };
test('strong 3 + sp: golden coded bytes and decoder text', () => {
  const t = C.text(6000), r = packBytes(t, [t.length], { ...STRONG3_PARAMS, ...PLAIN });
  assert.equal(sha(r.blob), GOLD.blob, 'coded bytes changed');
  assert.equal(sha(r.dec), GOLD.dec, 'decoder text changed');
});

test('the priming text is the source of the decoder closure, as the page reads it', () => {
  const O = { ...STRONG3_PARAMS, ...PLAIN }, dec = decoderJS(O, [1000]), p = primeText(dec, O);
  assert.match(p, /^\(\)=>\{let Pr=P\+'',Lp=Pr\.length,/);
  assert.ok(p.endsWith('}') && dec.includes(`(P=${p})()`));
  const f = new Function(`return (${p})`)();   // what the page's decoder gets from P+''
  assert.equal(String(f), p);
  assert.equal(primeText(dec, { ...O, sp: 0 }), '');
});

test('sp is live: it changes the coded bytes and the decoder, and codes a JS text smaller', () => {
  const t = C.jsSample(), on = packBytes(t, [t.length], { ...STRONG2_PARAMS, ...PLAIN }), off = packBytes(t, [t.length], { ...STRONG2_PARAMS, ...PLAIN, sp: 0 });
  assert.notEqual(sha(on.dec), sha(off.dec));
  assert.ok(on.blob.length < off.blob.length, `${on.blob.length} < ${off.blob.length}`);
});

test('break-it: a priming text one byte off does not decode to the input', () => {
  const t = C.jsSample(), O = { ...STRONG3_PARAMS, ...PLAIN, cb: 16 }, good = packBytes(t, [t.length], O);
  assert.deepEqual(Buffer.from(decodeBigPage(pageOf(good)).js), t);
  // the same page, but its blob coded after a priming text with one byte changed
  const p = primeText(good.dec, O), bad = { ...good, blob: encode(t, good.O, p.slice(0, -1) + ' ') };
  assert.notDeepEqual(Buffer.from(decodeBigPage(pageOf(bad)).js), t);
});

const CASES = { js: C.jsSample(), unicode: C.jsUnicode(), glsl: C.glsl(), empty: C.empty(), oneByte: C.oneByte() };
for (const [name, js] of Object.entries(CASES)) {
  for (const [mode, opt] of [['default + sp', { params: { ...DEFAULT_PARAMS, sp: 1 } }], ['strong + sp', { strong: true, params: { sp: 1 } }], ['strong 2', { strong: 2 }], ['strong 3', { strong: 3, boost: false }]]) {
    test(`sp round trip: ${mode}, ${name}`, async () => {
      const r = await packBig(js, [], { ...opt, verify: false, params: { ...(opt.params || {}), ...PLAIN } });
      assert.equal(r.params.sp, 1);
      assert.deepEqual(Buffer.from(decodeBigPage(r.page).js), Buffer.from(js));
    });
  }
}

test('sp: JS + blobs (W0, empty W1, 1-byte W2), onload tail, transforms: every part starts after the priming text', async () => {
  // an SVG path text, so the transform part (between the JS and the blobs) is kept (as in chrome.test.mjs)
  let sd = 99; const rnd = () => ((sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296); let px = 1600, py = 230;
  const pt = () => { px += (rnd() - 0.5) * 12; py += (rnd() - 0.5) * 12; return `${+px.toFixed(2)} ${+py.toFixed(2)}`; };
  const svg = Array.from({ length: 8 }, () => `<path d="M${pt()}${Array.from({ length: 30 }, () => `C${pt()} ${pt()} ${pt()}`).join('')}Z"/>`).join('');
  const js = Buffer.from(C.jsSample().toString() + `\nR.s='${svg}';`), blobs = [C.binary(), C.empty(), Buffer.from([7])];
  for (const strong of [2, 3]) {
    const r = await packBig(js, blobs, { strong, boost: false, verify: false, onload: true, xform: true, params: PLAIN });
    assert.ok(r.sizes.xform?.svg, 'the SVG transform was kept');
    const d = decodeBigPage(r.page);
    assert.deepEqual(Buffer.from(d.js), js);
    blobs.forEach((b, i) => assert.deepEqual(Buffer.from(d.blobs[i]), b, `W${i}`));
    assert.match(d.tail, /onload\(\)$/);
  }
});
