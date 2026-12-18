// Decode a Sardine page in node the way a browser does, without running the packed program: used by --verify and the tests.
import zlib from 'node:zlib';

const td1252 = new TextDecoder('windows-1252');
function charMap() {   // page char -> byte, as the loader builds it (U+FFFD: a NUL the HTML parser replaced)
  const M = { '�': 0 };
  for (let b = 0; b < 256; b++) M[td1252.decode(new Uint8Array([b]))] = b;
  return M;
}

/** Big-mode page -> { js: Buffer (UTF-8 of J), blobs: Uint8Array[], ms } */
export function decodeBigPage(pg) {
  const s = Buffer.from(pg).toString('latin1');
  const A = '<script type=x id=j>', B = '</script><script type=x id=k>', C = '</script><script>';
  const a = s.indexOf(A) + A.length, b = s.indexOf(B, a), c = b + B.length, e = s.indexOf(C, c);
  if (a < A.length || b < 0 || e < 0) throw new Error('decode: not a big-mode Sardine page');
  const loader = s.slice(e + C.length, s.lastIndexOf('</script>'));
  const kb = loader.match(/M\[c\]\+\[([\d,]+)\]\[i>>(\d+)\]/);   // strong 2: one shift per block of 2^sh bytes
  const K = +(loader.match(/M\[c\]\+(\d+)/)?.[1] || 0), KB = kb && kb[1].split(',').map(Number), M = charMap();
  // the browser decodes the page as windows-1252 text and the HTML parser turns NUL into U+FFFD
  const text = td1252.decode(pg.subarray(a, b)).replaceAll('\0', '�');
  const ktext = td1252.decode(pg.subarray(c, e)).replaceAll('\0', '�');
  const dec = zlib.inflateRawSync(Buffer.from([...ktext].map((ch, i) => (M[ch] + (KB ? KB[i >> kb[2]] : K)) & 255))).toString('latin1');
  const end = dec.lastIndexOf('(0,eval)(J)'), body = dec.slice(0, end);   // the tail is the global eval (+ the onload call); strong pages have a terser-mangled body
  if (end < 0) throw new Error('decode: no (0,eval)(J) tail in the decoder');
  const nb = [...body.matchAll(/\bW(\d+)=/g)].length, ws = Array.from({ length: nb }, (_, i) => 'W' + i);
  const t0 = performance.now();
  const got = new Function('j', 'M', `var I,J${ws.map((w) => ',' + w).join('')};${body};return [J${ws.map((w) => ',' + w).join('')}]`)({ text }, M);
  return { js: Buffer.from(got[0], 'utf8'), blobs: got.slice(1), tail: dec.slice(end), ms: Math.round(performance.now() - t0) };
}

const VARS = 'var z,r,h,I,J,o,p,k,W,V,H,D,K,T,R,l,A,G,Q,w,g,b,c,E,C,v,u,M,S,F,y,t,U,e,a,B,q,m,X;';
/** js13k-mode page -> { js: Buffer (UTF-8 of the text the page evals), ms } */
export function decodeJs13kPage(pg) {
  const s = Buffer.from(pg).toString('latin1');
  const a = s.lastIndexOf("<script>I='");
  if (a < 0) throw new Error('decode: not a js13k-mode Sardine page');
  const src = s.slice(a + 8, s.lastIndexOf('</script>'));
  const i = src.lastIndexOf('eval(');
  if (i < 0) throw new Error('decode: no eval(...) in the decoder');
  let close = i + 5;
  for (let d = 1; d && close < src.length; close++) d += src[close] === '(' ? 1 : src[close] === ')' ? -1 : 0;
  close--;   // index of the matching ')'
  const t0 = performance.now();
  const J = new Function(`${VARS}${src.slice(0, i)};return ${src.slice(i + 5, close)}`)();
  return { js: Buffer.from(J, 'utf8'), tail: src.slice(close + 1), ms: Math.round(performance.now() - t0) };
}
