// Stochastic Sardine: public API.
//   packBig(js, blobs, opts)  -> { page, params, sizes }      raw-size page (64k class), the big model (sardine.mjs)
//   packJs13k(js, opts)       -> { page, zip, params, sizes } zip-measured page (js13k), the js13k model (sardine13k.mjs)
//   decodeBigPage / decodeJs13kPage: node decoders that return what a browser would run
import { packBytes, boostFor, strong3For, strong4For, page as bigPage, headWithMeta, DEFAULT_PARAMS, STRONG_PARAMS, STRONG2_PARAMS, STRONG3_PARAMS, STRONG4_PARAMS, SPACE, SPACE2, SPACE3, SPACE4, autoCb, onloadTail, hasTerser, hasZopfli } from './big.mjs';
import { pack as pack13 } from './sardine13k.mjs';
import { zipSegments } from './zip.mjs';
import { tuneBig, tuneJs13k, findScopes, JS13K_START } from './tune.mjs';
import { decodeBigPage, decodeJs13kPage } from './decode.mjs';
import { forward as xfForward } from './xform.mjs';
import { searchNames, renameWith } from './search.mjs';

export { searchNames, renameWith };
export { decodeBigPage, decodeJs13kPage, DEFAULT_PARAMS, STRONG_PARAMS, STRONG2_PARAMS, STRONG3_PARAMS, STRONG4_PARAMS, JS13K_START };

export class SardineError extends Error {}

// The JS part is decoded on the page with TextDecoder (UTF-8), so it must be valid UTF-8 without a BOM to come back exact.
export function checkJs(js) {
  const b = Buffer.from(js);
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) throw new SardineError('the JS input starts with a UTF-8 byte order mark; remove it (the page would drop it)');
  if (Buffer.compare(Buffer.from(b.toString('utf8'), 'utf8'), b)) throw new SardineError('the JS input is not valid UTF-8; pass binary data with --bin');
  return b;
}

const sameBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

/**
 * @param {Uint8Array|string} js
 * @param {Uint8Array[]} [blobs]  delivered as W0, W1, ... (Uint8Array globals) before the JS runs
 * @param {{ head?: string, params?: object, strong?: boolean, tune?: number|false, boost?: boolean, xform?: boolean, onload?: boolean, verify?: boolean, workers?: number, log?: Function }} [opts]
 * xform: byte-exact transforms (SVG path deltas, long strings moved behind the code), each kept only if the finished page gets smaller;
 *   the page then is never larger than without. Tuning, when asked for, runs after that choice. Big mode only.
 * strong: true = the stronger model (STRONG_PARAMS; `params` are laid over it): smaller pages, about 25 % slower to decode; 2 = strong 2
 *   (STRONG2_PARAMS): smaller again and slower again; 3 = strong 3 (STRONG3_PARAMS, cut down for small inputs);
 *   4 = strong 4 (STRONG4_PARAMS, strong 3 plus scope-local contexts; params.lp is searched when not given). All use terser and
 *   zopfli when they are on PATH (sizes.tools says which); without them the page is a little larger.
 */
export async function packBig(js, blobs = [], { head = '', params, strong = false, tune = false, onload = false, verify = true, workers, xform = false, boost = true, search = false, names, fetch = false, log = () => {} } = {}) {
  let j = checkJs(js);
  const bl = blobs.map((b) => Buffer.from(b));
  // boost stages (big.mjs boostFor): added to the presets by input size; explicit params (a .params.json, the API) are used as given
  const nIn = j.length + bl.reduce((a, b) => a + b.length, 0), bo = boost && strong !== 3 && strong !== 4 ? boostFor(strong === 2 ? 2 : strong ? 1 : 0, nIn) : {};
  if (strong) {
    // strong 3 carries its own mixer options and is cut down by input size (strong3For); boost: false gives the full preset at any size
    params = { ...(strong === 4 ? (boost ? strong4For(nIn) : STRONG4_PARAMS) : strong === 3 ? (boost ? strong3For(nIn) : STRONG3_PARAMS) : strong === 2 ? STRONG2_PARAMS : STRONG_PARAMS), ...bo, ...(params || {}) };
    if (!hasTerser) log('strong: terser is not on PATH; the decoder names are not mangled (about 50 B larger)');
    if (!hasZopfli) log('strong: zopfli is not on PATH; the decoder is deflated with zlib (about 45 B larger)');
  } else if (!params) params = { ...DEFAULT_PARAMS, ...bo };
  if (fetch) params = { ...params, raw: 1 };
  if (!fetch && /\bid\s*=\s*["']?[jk]\b/i.test(head)) throw new SardineError('the head must not use the element ids j or k (the page reads its data through them)');
  // names (--search / --names): a bijection of the short names, chosen by the coder's own size (names.mjs, search.mjs); the page then carries
  // the renamed program, which has the same structure (checked) and decodes to the renamed text
  let nameMap = null, nameSearch = null, jOrig = null;
  const headWords = [...new Set(head.match(/[A-Za-z_$][\w$]*/g) || [])];   // words of the HTML head may read a global by name
  if (names && search) throw new SardineError('names and search together: a stored map and a new search do not compose; use one');
  if (names) { const r = await renameWith(j, names, { extraWords: headWords }); j = r.js; nameMap = r.map; }
  if (search) {
    const r = await searchNames(j, { params, rounds: search === true ? 20 : search, workers, log, nBytes: nIn, extraWords: headWords });
    nameSearch = { before: r.before, after: r.after, rounds: r.rounds, ms: r.ms, moved: Object.keys(r.map.js || {}).length + Object.keys(r.map.glsl || {}).length };
    if (r.after < r.before) { jOrig = j; j = r.js; nameMap = r.map; }
  }
  // transforms: the inverse is a model-coded part between the JS and the blobs. Each is tried on its own with a quick pack (no terser,
  // zopfli) and kept if it shrinks; the finished pages then decide, so the result is never larger than the plain page.
  const build = (which, quick = false) => {
    const X = which ? xfForward(j, which) : null, xf = !!X?.code, jc = xf ? X.js : j, xb = xf ? [X.code] : [];
    const P = quick ? { ...(params || DEFAULT_PARAMS), terse: 0, zop: 0 } : params || DEFAULT_PARAMS;
    const bytes = Buffer.concat([jc, ...xb, ...bl]), lens = [jc.length, ...xb.map((b) => b.length), ...bl.map((b) => b.length)];
    const r = packBytes(bytes, lens, P, { onload, xf });
    return { X, xf, bytes, lens, r, score: r.blob.length + r.z.length };
  };
  // strong 4: the scope depths, searched once on the input as it is (before any transform), unless the params name them
  if (params?.x?.includes('loc') && !params.lp) {
    const bytes = Buffer.concat([j, ...bl]);
    params = { ...params, lp: await findScopes(bytes, [j.length, ...bl.map((b) => b.length)], { cb: autoCb(bytes.length), ...params }, { workers, log }) };
  }
  let which = null;
  if (xform) {
    let best = build(null, true).score;
    for (const t of ['svg', 'str']) {
      const cand = { ...which, [t]: true }, c = build(cand, true);
      if (!c.X.used[t]) continue;
      log(`xform: ${t} ${c.score - best} B`);
      if (c.score < best) { best = c.score; which = cand; }
    }
  }
  let fin = build(which);
  if (which) {
    const plain = build(null);
    if (bigPage(head, plain.r).length <= bigPage(head, fin.r).length) { fin = plain; log('xform: the plain page is not larger; no transform kept'); }
  }
  if (jOrig) {
    // the search scored the coded bytes; the page also carries the decoder, which holds the part lengths (a renamed text can be a byte longer or
    // shorter) and whose deflate stream is shifted to avoid CR: a few bytes either way. The page must not end up larger than without names.
    const renamed = j; j = jOrig;
    const plain = build(which);
    j = renamed;
    if (bigPage(head, plain.r).length <= bigPage(head, fin.r).length) { fin = plain; j = jOrig; nameMap = null; nameSearch.kept = false; log('names: the plain page is not larger; the renaming is not kept'); }
  }
  const { X, xf, bytes, lens, r: r0 } = fin;
  let r = r0, pg = bigPage(head, r);
  const sizes = { input: j.length + bl.reduce((a, b) => a + b.length, 0), page: pg.length, untuned: pg.length };
  if (tune) {
    const O = await tuneBig(bytes, lens, r.O, { rounds: tune, workers, log, space: strong === 4 ? SPACE4 : strong === 3 ? SPACE3 : strong === 2 ? { ...SPACE, ...SPACE2 } : SPACE });
    const rt = packBytes(bytes, lens, O, { onload, xf }), pt = bigPage(head, rt);
    sizes.tuned = pt.length;
    if (pt.length < pg.length) { r = rt; pg = pt; sizes.page = pt.length; }
  }
  if (xf) sizes.xform = X.used;
  Object.assign(sizes, { tools: r.tools, coded: r.blob.length, decoder: r.z.length, loader: r.loader.length, head: Buffer.byteLength(fetch ? head : headWithMeta(head), 'latin1') });
  if (verify) {
    const d = decodeBigPage(pg);
    if (!sameBytes(d.js, j) || d.blobs.length !== bl.length || d.blobs.some((b, i) => !sameBytes(b, bl[i])))
      throw new SardineError('verify: the page does not decode to the input (please report this with the input)');
    if (d.tail !== '(0,eval)(J)' + (onload ? onloadTail : '')) throw new SardineError('verify: unexpected decoder tail');
    sizes.decodeMs = d.ms;
  }
  if (nameSearch) sizes.names = nameSearch;
  return { page: pg, params: r.O, sizes, names: nameMap };
}

/**
 * @param {Uint8Array|string} js
 * @param {{ head?: string, params?: object, tune?: number|false, verify?: boolean, workers?: number, log?: Function }} [opts]
 * tune: number of candidate evaluations (0/false: none)
 */
export async function packJs13k(js, { head = '', params, tune = false, verify = true, workers, log = () => {} } = {}) {
  const j = checkJs(js);
  if (j.length > 200000) throw new SardineError(`js13k mode is for small inputs (this one is ${j.length} B); use the default (big) mode`);
  if (/<\/script|<!--/i.test(head)) throw new SardineError('the head must not contain </script or <!--');
  const strip = ({ b7, ...O }) => O;
  let O = strip({ ...JS13K_START, ...(params || {}) });
  if (tune) O = strip(await tuneJs13k({ bytes: j, head }, O, { evals: tune, workers, log }));
  const r = pack13(j, O, head);
  const zip = zipSegments(r.parts);
  const sizes = { input: j.length, page: r.page.length, zip: zip.length, coded: r.blob.length, decoder: r.dec.length };
  if (verify) {
    const d = decodeJs13kPage(r.page);
    if (!sameBytes(d.js, j)) throw new SardineError('verify: the page does not decode to the input (please report this with the input)');
    sizes.decodeMs = d.ms;
  }
  return { page: r.page, zip, parts: r.parts, params: strip(r.O), sizes };
}
