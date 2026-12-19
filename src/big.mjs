// Big mode: one JS file (+ optional binary blobs) -> one self-unpacking HTML page, measured as raw file size.
//
// Page shape:  [head] <script type=x id=j>BLOB</script><script type=x id=k>DECODER</script><script>LOADER</script>
//   BLOB     sardine coded bytes (radix-254 digits as bytes 1..12, 14..255; read back through a windows-1252 char map)
//   DECODER  the generated decoder program, deflate-raw, every byte shifted by K so that no CR or script hazard appears
//   LOADER   ~250 B: builds the char -> byte map, inflates DECODER with DecompressionStream, evals it
// The decoder rebuilds the input bytes, decodes the JS part as UTF-8 into the global J and runs it with an indirect (global)
// eval. Blob i is a Uint8Array in the global W<i> (W0, W1, ...) before the JS runs.
import { DEF, encode, decoderJS, deflateClean, deflateBlocks, loader, hasTerser, hasZopfli } from './sardine.mjs';

export { hasTerser, hasZopfli };

// The parameters tuned on our unreleased 64k intro (195 KB of JS + GLSL, 65 KB of wasm); the default for every input, since they were
// within 0.1-0.5 % of per-input tuning on other 64k-class inputs. The context table size cb is chosen per input (autoCb).
export const DEFAULT_PARAMS = Object.freeze({
  ind: 1, P: 16, match: { hb: 22, sh: 2, cap: 5 }, m2: { hb: 22, sh: 6, cap: 23 }, apm: { r1: 96, r2: 24, w: 1 }, lr: 450,
  lr2: 1200, mc: 14, mbc: 60, dual: 120, stw: 1, tok: 1, sel: [0, 1, 3, 6, 7, 13, 16, 26, 36, 57, 98, 136, 209, 356, 387, 396],
  lin: 4, boost: [2, 30000], hist: 110,
});

// Strong mode (--strong, opt-in; the default above is unchanged): the 0.1.0 model plus number contexts (the number so far with the
// function and argument it sits in, and the previous number), a fifth mixer with one weight set, a learning-rate boost per
// weight set, and retuned rates; terser over the decoder and zopfli for its deflate stream, each only when it is on PATH.
// Decoding is about 25 % slower. Tuned on the same intro as the default.
export const STRONG_PARAMS = Object.freeze({
  ind: 1, P: 16, match: { hb: 22, sh: 2, cap: 3 }, m2: { hb: 22, sh: 6, cap: 19 }, apm: { r1: 96, r2: 24, w: 1 }, lr: 450,
  lr2: 1500, mc: 28, mbc: 30, dual: 150, stw: 1, tok: 1, sel: [0, 1, 3, 6, 7, 13, 16, 26, 36, 57, 98, 136, 209, 356, 387, 396],
  lin: 4, boost: 0, hist: 180, x: ['num4'],
  mixs: [{ n: 24, e: 'z*8+(c1>>5)' }, { n: 768, e: 'z*256+c1' }, { n: 256, e: 'v' }, { n: 1024, e: '(c2*31+c1)*7&1023' }, { n: 1, e: '0' }],
  sb: [2, 1000], terse: 1, zop: 1,
});

// Strong 2 (--strong2, opt-in; research 2026-12-18): strong plus checked context slots, seven word- and bracket-level contexts, match recovery,
// and two mixers that pick their weight set by grammar state in place of two of strong's five. Decoding is slower again (see the README).
const GRAM_BITS = '(SB[d]>>5)*64+(SN[d]<15?SN[d]:15)*4+!!nt*2+!!Wd';   // bracket kind, argument index, inside a number, inside a word
export const STRONG2_PARAMS = Object.freeze({
  ...STRONG_PARAMS, match: { hb: 22, sh: 2, cap: 3, rec: [2, 8] }, ck: 1, pk: 1, kb: 1,
  x: ['num4', 'decl', 'windir', 'mexp', 'popped', 'path', 'stmt', 'arg1'],
  mixs: [{ n: 768, e: 'z*256+c1' }, { n: 256, e: 'v' }, { n: 1024, e: '(c2*31+c1)*7&1023' },
    { n: 2048, e: `(${GRAM_BITS})*8+Cz-24` },   // grammar state x bit position
    { n: 4096, e: '(H(SW[d],0)>>>24)*16+(SN[d]<3?SN[d]:3)*4+!!nt*2+!!Wd' }],   // the call we are in x argument index
});
// --tune on a strong-2 model may also drop what does not pay for its decoder code on a small input
const drop = (a, x) => a.filter((y) => y !== x);
export const SPACE2 = {
  ck: [0, 1], 'match.rec': [0, [2, 8]],
  x: STRONG2_PARAMS.x.slice(1).map((nm) => drop(STRONG2_PARAMS.x, nm)),
};

// Boost stages (research 2026-12-19, options of the coder; packBig adds them to the presets by input size, see README "Boost stages"):
//   fe  layer-1 mixers learn from (1-fe) x their own error + fe x the error of the layer-2 output (before the APMs): each weight set is
//       trained as one part of the ensemble, not alone (0 = off, as before). Costs ~10 B of decoder, no time, no memory.
//   em  a mixer whose weight set is picked by the recent size of the final error (and the match state): +14 % decode time, ~50 B of decoder
//   l2  the layer-2 weights are picked by the previous byte (256 sets): ~13 B of decoder
// Measured against the presets on our unreleased 64k intro, Set-A, 0mix, Decompress of Empty (net page bytes): fe -36..-193; with em and l2 on
// strong 2 -161..-314; below 40 KB they cost more than they save, so presets get none there (em, l2: none below 128 KB).
export function boostFor(level, n) {
  if (n < 40960) return {};
  return level >= 1 && n >= 131072 ? { fe: 0.5, em: 1, ...(level === 2 ? { l2: 1 } : {}) } : { fe: 0.5 };
}

// context table size: 2^cb slots per context; 21 for big inputs (~410 MB of tables while decoding), less for small ones
export const autoCb = (n) => Math.max(16, Math.min(21, Math.ceil(Math.log2(n + 1)) + 5));
const hazard = (b) => /<\/script|<!--|<script/i.test(b.toString('latin1'));
const META = '<meta charset=windows-1252>';

// head: the input's own HTML outside its script (title, canvas, style). The charset meta goes after a doctype, else first.
export function headWithMeta(head = '') {
  const m = head.match(/^\s*<!doctype[^>]*>/i);
  return m ? m[0] + META + head.slice(m[0].length) : META + head;
}

export const onloadTail = `;document.readyState=='complete'&&self.onload&&onload()`;

/**
 * Code the bytes (JS part first, then the blobs) and build the decoder.
 * @param {Uint8Array} bytes  all parts concatenated
 * @param {number[]} lens     part lengths, JS first
 * @param {object} [params]   model options (DEFAULT_PARAMS when omitted)
 */
export function packBytes(bytes, lens, params = DEFAULT_PARAMS, { onload = false, xf = false } = {}) {
  let O = { ...DEF, cb: autoCb(bytes.length), ...params };
  const tail = '(0,eval)(J)' + (onload ? onloadTail : '');
  let blob, tries = 0;
  for (;;) {   // a coded blob that spells a script hazard is re-coded with a nudged learning rate (rare)
    blob = encode(bytes, O);
    if (!hazard(blob)) break;
    if (++tries > 20) throw new Error('sardine: the coded bytes keep spelling an HTML script hazard; change a parameter');
    O = { ...O, lr: O.lr + 1 };
  }
  const dec = decoderJS(O, lens, tail, xf), { z, pg, K, sh } = (O.kb ? deflateBlocks : deflateClean)(dec, { useZopfli: !!O.zop });
  return { O, blob, dec, z, pg, K, loader: loader(K, sh), tools: { terser: !!O.terse && hasTerser, zopfli: !!O.zop && hasZopfli } };
}

export function page(head, r) {
  return Buffer.concat([Buffer.from(headWithMeta(head) + '<script type=x id=j>', 'latin1'), r.blob,
    Buffer.from('</script><script type=x id=k>', 'latin1'), r.pg, Buffer.from(`</script><script>${r.loader}</script>`, 'latin1')]);
}

// what the tuner minimises: the parts that change with the parameters (coded bytes + deflated decoder)
// (strong mode scores without terser and zopfli: they cost seconds per candidate and move every candidate about the same)
export const tuneScore = (bytes, lens, O) => { const r = packBytes(bytes, lens, { ...O, terse: 0, zop: 0 }); return r.blob.length + r.z.length; };

// coordinate search space for --tune; the feature switches let small inputs drop models that do not pay for their code
export const SPACE = {
  lr: [300, 450, 650, 900], lr2: [600, 1200, 2400], mc: [8, 14, 24], mbc: [30, 60, 120],
  'apm.r1': [48, 96, 160], 'apm.r2': [12, 24, 48], 'match.cap': [3, 5, 8], 'm2.cap': [15, 23, 31], lin: [0, 2, 4, 8],
  boost: [0, [2, 30000], [2, 5000], [4, 2000]],
  gram: [0, 1], ind: [0, 1], stw: [0, 1], tok: [0, 1], hist: [0, 60, 110, 200], dual: [0, 60, 120, 200],
  fe: [0, 0.3, 0.5, 0.7], em: [0, 1], l2: [0, 1],
};
