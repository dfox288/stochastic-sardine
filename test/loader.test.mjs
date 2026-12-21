// The decoder stream's page bytes: no CR (the HTML parser turns it into LF), no script hazard, one shift for the whole stream or a
// shift per class of positions (blocks `b++>>sh`, interleaved `b++%n`, two classes as a ternary). The loader counts with `b`, which is
// 256 after its table loop. Break-it: a wrong class function in decode.mjs (position instead of 256 + position) fails the forced-table test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { deflateBlocks, loader } from '../src/sardine.mjs';
import { decodeBigPage } from '../src/decode.mjs';

// a decoder-like text: runs of identifiers and numbers from a seeded generator, ending in the tail the page decoder looks for
const text = (seed, n = 5000) => {
  let s = seed >>> 0; const r = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0), s / 2 ** 32);
  let t = '';
  while (t.length < n) t += `${'abcdefghijklmnopqrstuvwxyz'[(r() * 26) | 0]}${(r() * 1e6) | 0}=${(r() * 1e9) | 0}^${(r() * 255) | 0};`;
  return `J='ok';/*${t}*/(0,eval)(J)`;
};
const page = (pg, K, sh) => Buffer.concat([Buffer.from('<script type=x id=j></script><script type=x id=k>'), pg, Buffer.from(`</script><script>${loader(K, sh)}</script>`, 'latin1')]);
const emulate = (pg, ld) => {   // what the browser does with the loader's map expression, with the page chars as the loader sees them
  const map = ld.match(/\.map\((c=>.*?)\)\)\]\)\.stream/)[1], M = {}, td = new TextDecoder('windows-1252');
  for (let b = 0; b < 256; b++) M[td.decode(new Uint8Array([b]))] = b;
  M['\ufffd'] = 0;
  const K = td.decode(pg).replaceAll('\0', '\ufffd');
  return Buffer.from(new Function('M', 'b', 'K', `return [...K].map(${map})`)(M, 256, K).map((x) => x & 255));
};

test('deflateBlocks: no CR, no hazard, and the loader\'s own map expression gives the stream back', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const t = text(seed), r = deflateBlocks(t, { useZopfli: false });
    assert.ok(!r.pg.includes(13), `seed ${seed}: the page bytes hold a CR`);
    assert.ok(!/<\/script|<!--|<script/i.test(r.pg.toString('latin1')));
    assert.equal(zlib.inflateRawSync(emulate(r.pg, loader(r.K, r.sh))).toString('latin1'), r.src, `seed ${seed}`);
    assert.equal(r.src.endsWith(t), true);
    assert.equal(decodeBigPage(page(r.pg, r.K, r.sh)).tail, '(0,eval)(J)');
  }
});

// every class form, with a forced table (no CR-free requirement here: this is about the loader text and decode.mjs reading the same classes)
const FORMS = [['>>13'], ['>>11', 2], ['>>10', 3], ['>>9', 6], ['&1', 2], ['%3', 3], ['%4', 4], ['%5', 5], ['%6', 6]];
for (const [sel, n] of FORMS) {
  test(`loader form ${sel}: the page decoder and the loader expression agree on the classes`, () => {
    const z = zlib.deflateRawSync(Buffer.from(text(99), 'latin1'), { level: 9 });
    const cls = (p) => (sel.startsWith('>>') ? (p + 256) >> +sel.slice(2) : sel === '&1' ? (p + 256) & 1 : (p + 256) % +sel.slice(1));
    const nb = Math.max(...Array.from(z, (_, p) => cls(p))) + 1, K = n ? Array.from({ length: Math.max(nb, n) }, (_, j) => (j * 37 + 11) & 255) : 0;
    const k = nb === 1 ? 77 : K.slice(0, nb), pg = Buffer.from(z.map((x, p) => (x - (nb === 1 ? 77 : k[cls(p)])) & 255));
    assert.equal(Buffer.compare(emulate(pg, loader(k, nb === 1 ? undefined : sel)), z), 0, 'the loader expression');
    assert.equal(decodeBigPage(page(pg, k, nb === 1 ? undefined : sel)).tail, '(0,eval)(J)', 'decode.mjs');
  });
}
