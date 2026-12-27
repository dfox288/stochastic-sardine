// Big mode: one JS file (+ optional binary blobs) -> one self-unpacking HTML page, measured as raw file size.
//
// Page shape:  [head] <script type=x id=j>BLOB</script><script type=x id=k>DECODER</script><script>LOADER</script>
//   BLOB     sardine coded bytes (radix-254 digits as bytes 1..12, 14..255; read back through a windows-1252 char map)
//   DECODER  the generated decoder program, deflate-raw, every byte shifted by K so that no CR or script hazard appears
//   LOADER   ~250 B: builds the char -> byte map, inflates DECODER with DecompressionStream, evals it
// The decoder rebuilds the input bytes, decodes the JS part as UTF-8 into the global J and runs it with an indirect (global)
// eval. Blob i is a Uint8Array in the global W<i> (W0, W1, ...) before the JS runs.
import { DEF, XA, encode, decoderJS, primeText, deflateClean, deflateBlocks, deflateRaw, loader, fetchLoader, hasTerser, hasZopfli } from './sardine.mjs';

export { hasTerser, hasZopfli };

// sp (self-priming, 2026-12-22, every preset): the model first runs over the decoder's own source; on the bench -0.0 to -0.6 % per page
// (+1 B at worst), see docs/models.md.
// The parameters tuned on our unreleased 64k intro (195 KB of JS + GLSL, 65 KB of wasm); the default for every input, since they were
// within 0.1-0.5 % of per-input tuning on other 64k-class inputs. The context table size cb is chosen per input (autoCb).
export const DEFAULT_PARAMS = Object.freeze({
  ind: 1, P: 16, match: { hb: 22, sh: 2, cap: 5 }, m2: { hb: 22, sh: 6, cap: 23 }, apm: { r1: 96, r2: 24, w: 1 }, lr: 450,
  lr2: 1200, mc: 14, mbc: 60, dual: 120, stw: 1, tok: 1, sel: [0, 1, 3, 6, 7, 13, 16, 26, 36, 57, 98, 136, 209, 356, 387, 396],
  lin: 4, boost: [2, 30000], hist: 110, sp: 1,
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
  sb: [2, 1000], terse: 1, zop: 1, sp: 1,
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

// Strong 3 (--strong3, opt-in; research 2026-12-19/20, three lanes and a combine round). On top of strong 2:
//   skel, brk, stm  contexts from parse state without the previous byte (token skeleton, number shape, call and argument slot, what has been
//                   typed since the bracket / statement opened), see XA in sardine.mjs
//   rn              a run map per context (paq8px ContextMap2): the byte seen last in each context and how often in a row, as one more mixer input
//   mixs            selectors searched per mixer: token state in place of the previous byte and of the grammar bits, the last two skeleton
//                   symbols x partial byte, the last two punctuation bytes, the short match model's expected byte
//   ue              a weight set whose step is under ue / lr is not updated: about 18 % less decode time, and slightly smaller
//   nul             rANS digits in radix 255 (NUL bytes in the page, read back through the U+FFFD entry of the loader's map): -0.07 %
//   out             the linear inputs (lin), the layer-2 weight sets (l2), match recovery, three of the sparse contexts
// Tuned on our unreleased 64k intro (287 KB) with the selector and drop moves of SPACE3; the same parameters on Set-A, 0mix and Decompress of
// Empty are 3.5 to 5.8 % under strong 2 + boost. Decoding is about 40 % slower than strong 2 and takes about 150 MB more (see the README).
// SEL3: the selector candidates --tune tries for each mixer (a selector may read any state of the strong-3 presets).
export const SEL3 = {
  o1: { n: 768, e: 'z*256+c1' }, v: { n: 256, e: 'v' }, o2: { n: 1024, e: '(c2*31+c1)*7&1023' },
  gram: { n: 2048, e: `(${GRAM_BITS})*8+Cz-24` }, call: { n: 4096, e: '(H(SW[d],0)>>>24)*16+(SN[d]<3?SN[d]:3)*4+!!nt*2+!!Wd' },
  tok: { n: 768, e: 'z*256+(sk&63)*4+(tl<3?tl:3)' }, vtok: { n: 2048, e: 'v*8+(nt?4+(nn<3?nn:3):tl<3?tl:3)' },
  pu: { n: 4096, e: 'H(pu&65535,SB[d])>>>20' }, sk2v: { n: 32768, e: '(H(sk&4095,0)>>>25)*256+v' }, skv: { n: 16384, e: '(sk&63)*256+v' },
  m2x: { n: 512, e: '(G2?256:0)+(E2&255)' }, mx: { n: 512, e: '(Mv?256:0)+(E&255)' },
  c2v: { n: 32768, e: '(c2&127)*256+v' }, c3v: { n: 32768, e: '(o[l-3]&127)*256+v' }, nib3: { n: 4096, e: '(c1>>4)*256+(c2>>4)*16+(o[l-3]>>4)' },
  c2: { n: 256, e: 'c2' }, c3: { n: 256, e: 'o[l-3]|0' }, pu1v: { n: 32768, e: '(pu&127)*256+v' }, sk3: { n: 4096, e: 'H(sk&262143,0)>>>20' },
  word: { n: 4093, e: '(Wd>>>0)%4093' }, callw: { n: 1021, e: '(SW[d]>>>0)%1021' }, kb: { n: 4096, e: 'H(KB[d]|0,sk&63)>>>20' },
  depth: { n: 256, e: '(d<15?d:15)*16+(SN[d]<15?SN[d]:15)' }, skip23: { n: 2048, e: '(o[l-3]*31+c2)*7&2047' },
};
export const STRONG3_PARAMS = Object.freeze({
  ...STRONG2_PARAMS, lr: 650, lr2: 4500, mc: 96, hist: 255, apm: { r1: 160, r2: 40, w: 1 }, sb: [3, 500], match: { hb: 22, sh: 2, cap: 3 }, lin: 0,
  fe: 0.8, em: 1, ue: 0.02, nul: 1, sel: [0, 1, 3, 6, 7, 13, 26, 57, 98, 136, 209, 356, 387],
  x: [...STRONG2_PARAMS.x, 'skel', 'brk'], rn: { tb: 18, r: 60 },
  mixs: [SEL3.o1, SEL3.vtok, SEL3.nib3, SEL3.sk2v, SEL3.callw, SEL3.pu, SEL3.c2, SEL3.c3v],
});
// Strong 3 by input size (packBig, unless boost: false): what a smaller input does not earn back in decoder bytes is left out. Measured on cuts
// of Set-A and 0mix and on a js13k entry (net page bytes): the run map (~120 B of decoder) pays from about 96 KB; the bracket history (brk)
// and the error mixer (em) from about 128 KB. What is left below 96 KB (skel, the selectors, nul) is 2.5 to 4 % smaller than strong 2 from
// 37 KB up and about equal to it at 16 to 24 KB.
export function strong3For(n) {
  const P = { ...STRONG3_PARAMS };
  if (n < 131072) { delete P.em; P.x = P.x.filter((x) => x !== 'brk'); }
  if (n < 98304) delete P.rn;
  return P;
}
// Strong 4 (--strong4, opt-in; research 2026-12-26). Strong 3 with a model of where it is:
//   loc    contexts hashed with the start of the current scope, a declared-locals mask and the last new local (see XA in sardine.mjs)
//   mixs   a ninth mixer picked by the statement's first word, the bracket kind, the last token and the word length
//   out    the short match model (m2) and with it mexp, the statement-start context (stw), the first number context, sparse contexts
//   lp     the two bracket depths that loc treats as block and function level: searched per input (findScopes) and written into the params
export const MIX_STMT = Object.freeze({ n: 4096, e: 'H(qf,SB[d]*256+(sk&63)*4+(tl<3?tl:3))>>>20' });
export const STRONG4_PARAMS = Object.freeze({
  ...STRONG3_PARAMS, m2: 0, stw: 0, x: ['num4-0', 'decl', 'windir', 'popped', 'path', 'stmt', 'arg1', 'skel', 'brk', 'loc'],
  match: { hb: 22, sh: 4, cap: 15 }, apm: { r1: 160, r2: 52, w: 1 }, lr: 728, lr2: 6300, mbc: 42, sel: [0, 1, 3, 4, 6, 7, 13, 26, 33, 63, 136, 209, 356, 387, 2047],
  mixs: [...STRONG3_PARAMS.mixs, MIX_STMT], w32: 1, gl: 1,
});
// cut down by input size the way strong 3 is
export function strong4For(n) {
  const P = { ...STRONG4_PARAMS };
  if (n < 131072) { delete P.em; P.x = P.x.filter((x) => x !== 'brk'); }
  if (n < 98304) delete P.rn;
  return P;
}
// the depth pairs findScopes tries: [block, function]; 0 0 = no depth-based scopes (those contexts then count over the whole file)
export const LP_CANDIDATES = Object.freeze([[2, 1], [3, 2], [4, 3], [5, 4], [6, 5], [7, 6], [0, 0]].map(Object.freeze));
// --tune on a strong-3 model: the numeric space, the selector of each mixer (SEL3), and drop-one moves over presets, single contexts of
// skel and sparse contexts (candidates follow the current best, so one round can drop one of each and the next round another)
const dropCtx = (x, nm) => { const i = x.findIndex((y) => y.split('-')[0] === nm); if (i < 0) return []; const [, cut = ''] = x[i].split('-'), gone = cut ? cut.split(',') : [];
  return XA[nm].xc.map((e, j) => j).filter((j) => !gone.includes(String(j))).map((j) => x.map((y, k) => (k === i ? `${nm}-${[...gone, j].join(',')}` : y))); };
export const SPACE3 = {
  lr: [450, 550, 650, 800], lr2: [1500, 2200, 3200, 4500], mc: [48, 96, 160, 255], mbc: [20, 30, 45], hist: [180, 255, 400, 600], dual: [100, 150, 220],
  'apm.r1': [96, 160, 240, 360], 'apm.r2': [24, 40, 64, 96], 'match.cap': [3, 5, 8], 'm2.cap': [15, 19, 27], fe: [0.6, 0.7, 0.8, 0.9], sb: [[3, 1000], [2, 1000], [4, 1000], [3, 2000], [3, 500]],
  'rn.r': [60, 100, 160, 250], 'rn.tb': [16, 18], ue: [0, 0.02, 0.03, 0.05], rn: [0], lin: [0, 4], l2: [0, 1], em: [0, 1], ck: [0, 1], 'match.rec': [0, [2, 8]], stw: [0, 1], ind: [0, 1], sp: [0, 1],
  ...Object.fromEntries(STRONG3_PARAMS.mixs.map((m, i) => [`mixs.${i}`, Object.values(SEL3)])),
  x: (O) => [...['decl', 'windir', 'mexp', 'popped', 'path', 'arg1', 'wtk'].filter((nm) => O.x.includes(nm)).map((nm) => drop(O.x, nm)), ...dropCtx(O.x, 'skel'), ...dropCtx(O.x, 'brk'), ...dropCtx(O.x, 'num4')],
  sel: (O) => O.sel.map((v) => drop(O.sel, v)),
};

// --tune on a strong-4 model: the strong-3 space without the switches it has no code for, its ninth mixer, and lp
const { l2: _l2, lin: _lin, 'match.rec': _rec, stw: _stw, ...SPACE3_BASE } = SPACE3;
export const SPACE4 = {
  ...SPACE3_BASE, 'mixs.8': [MIX_STMT, ...Object.values(SEL3).filter((m) => !/G2|E2/.test(m.e))], lp: LP_CANDIDATES,
  ...Object.fromEntries(STRONG3_PARAMS.mixs.map((m, i) => [`mixs.${i}`, SPACE3[`mixs.${i}`].filter((c) => !/G2|E2/.test(c.e))])),
  // loc reads decl's and windir's state: those two lose their context, not their preset
  x: (O) => [...['popped', 'path', 'arg1'].filter((nm) => O.x.includes(nm)).map((nm) => drop(O.x, nm)), ...dropCtx(O.x, 'decl'), ...dropCtx(O.x, 'windir'), ...dropCtx(O.x, 'skel'), ...dropCtx(O.x, 'brk'), ...dropCtx(O.x, 'loc')],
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
  let blob, dec, tries = 0;
  for (;;) {   // a coded blob that spells a script hazard is re-coded with a nudged learning rate (rare)
    dec = decoderJS(O, lens, tail, xf);   // self-priming (sp) codes after the decoder's own text, so the decoder comes first
    blob = encode(bytes, O, primeText(dec, O));
    if (!hazard(blob)) break;
    if (++tries > 20) throw new Error('sardine: the coded bytes keep spelling an HTML script hazard; change a parameter');
    O = { ...O, lr: O.lr + 1 };
  }
  const { z, pg, K, sh } = (O.raw ? deflateRaw : O.kb ? deflateBlocks : deflateClean)(dec, { useZopfli: !!O.zop });
  return { O, blob, dec, z, pg, K, loader: O.raw ? '' : loader(K, sh), tools: { terser: !!O.terse && hasTerser, zopfli: !!O.zop && hasZopfli } };
}

export function page(head, r) {
  if (r.O.raw) {   // --fetch: [head] <svg onload=LOADER> BLOB DECODER. The loader holds its own end as a number
    const h = Buffer.from(head, 'latin1');
    let at = h.length;
    for (let i = 0; i < 9; i++) at = h.length + (r.loader = fetchLoader(at, r.z.length)).length;
    return Buffer.concat([h, Buffer.from(r.loader, 'latin1'), r.blob, r.z]);
  }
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
  fe: [0, 0.3, 0.5, 0.7], em: [0, 1], l2: [0, 1], sp: [0, 1],
};
