// Stochastic Sardine: public API.
//   packBig(js, blobs, opts)  -> { page, params, sizes }      raw-size page (64k class), the big model (sardine.mjs)
//   packJs13k(js, opts)       -> { page, zip, params, sizes } zip-measured page (js13k), the js13k model (sardine13k.mjs)
//   decodeBigPage / decodeJs13kPage: node decoders that return what a browser would run
import { packBytes, page as bigPage, headWithMeta, DEFAULT_PARAMS, STRONG_PARAMS, STRONG2_PARAMS, SPACE, SPACE2, onloadTail, hasTerser, hasZopfli } from './big.mjs';
import { pack as pack13 } from './sardine13k.mjs';
import { zipSegments } from './zip.mjs';
import { tuneBig, tuneJs13k, JS13K_START } from './tune.mjs';
import { decodeBigPage, decodeJs13kPage } from './decode.mjs';

export { decodeBigPage, decodeJs13kPage, DEFAULT_PARAMS, STRONG_PARAMS, STRONG2_PARAMS, JS13K_START };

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
 * @param {{ head?: string, params?: object, strong?: boolean, tune?: number|false, onload?: boolean, verify?: boolean, workers?: number, log?: Function }} [opts]
 * strong: true = the stronger model (STRONG_PARAMS; `params` are laid over it): smaller pages, about 25 % slower to decode; 2 = strong 2
 *   (STRONG2_PARAMS): smaller again and slower again. Both use terser and
 *   zopfli when they are on PATH (sizes.tools says which); without them the page is a little larger.
 */
export async function packBig(js, blobs = [], { head = '', params, strong = false, tune = false, onload = false, verify = true, workers, log = () => {} } = {}) {
  if (strong) {
    params = { ...(strong === 2 ? STRONG2_PARAMS : STRONG_PARAMS), ...(params || {}) };
    if (!hasTerser) log('strong: terser is not on PATH; the decoder names are not mangled (about 50 B larger)');
    if (!hasZopfli) log('strong: zopfli is not on PATH; the decoder is deflated with zlib (about 45 B larger)');
  }
  const j = checkJs(js), bl = blobs.map((b) => Buffer.from(b));
  if (/\bid\s*=\s*["']?[jk]\b/i.test(head)) throw new SardineError('the head must not use the element ids j or k (the page reads its data through them)');
  const bytes = Buffer.concat([j, ...bl]), lens = [j.length, ...bl.map((b) => b.length)];
  let r = packBytes(bytes, lens, params || DEFAULT_PARAMS, { onload }), pg = bigPage(head, r);
  const sizes = { input: bytes.length, page: pg.length, untuned: pg.length };
  if (tune) {
    const O = await tuneBig(bytes, lens, r.O, { rounds: tune, workers, log, space: strong === 2 ? { ...SPACE, ...SPACE2 } : SPACE });
    const rt = packBytes(bytes, lens, O, { onload }), pt = bigPage(head, rt);
    sizes.tuned = pt.length;
    if (pt.length < pg.length) { r = rt; pg = pt; sizes.page = pt.length; }
  }
  Object.assign(sizes, { tools: r.tools, coded: r.blob.length, decoder: r.z.length, loader: r.loader.length, head: Buffer.byteLength(headWithMeta(head), 'latin1') });
  if (verify) {
    const d = decodeBigPage(pg);
    if (!sameBytes(d.js, j) || d.blobs.length !== bl.length || d.blobs.some((b, i) => !sameBytes(b, bl[i])))
      throw new SardineError('verify: the page does not decode to the input (please report this with the input)');
    if (d.tail !== '(0,eval)(J)' + (onload ? onloadTail : '')) throw new SardineError('verify: unexpected decoder tail');
    sizes.decodeMs = d.ms;
  }
  return { page: pg, params: r.O, sizes };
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
