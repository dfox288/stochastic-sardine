// sardine13k.mjs: the js13k coder, a small context-mixing coder for zip-measured compos. The decoder is hand-golfed text, shipped as plain JS
// (the zip deflates it), and the coded data is 6-bit text (radix 64, chars ?@A..~): deflate's Huffman stage codes 64 equally
// likely symbols in exactly 6 bits, so inside a zip the payload costs what the model coded, and no char is an HTML hazard.
// Encoder = decoder: the same generated body runs once with the input bits as an oracle (recording each probability) and
// once on the page with the rANS state, so the two cannot drift.
// Model (flags in O; every flag also removes its code from the decoder):
//   contexts: sparse byte contexts (roadroller's selectors: a string of offset digits per context), plus optional
//     word (hash of the identifier being written), match (expected bit and length of the longest recent match),
//     bracket (innermost open bracket + depth); every context also sees roadroller's "inside a string literal" flag
//   counters: one 16-bit probability + hit count per slot, rate 1/(n+1/mb), n <= mc (roadroller's)
//   mixer: one logistic mixer, optional weight sets selected by the match state (ws)
//   apm: optional interpolated APM on (partial byte, previous byte)
import { ransEncode } from './rans.mjs';

// shortest JS literal for a number (1000 -> 1e3, 0.1 -> .1)
export const num = (x) => { const a = String(x).replace(/^0\./, '.'), m = String(x).match(/^(\d+?)(0{3,})$/); return m ? m[1] + 'e' + m[2].length : a; };

export const DEF = { sel: ['', '1', '2', '21', '3', '321', '4', '54', '7', '61', '851', '943'], cb: 22, mc: 4, mb: 10, lr: 1000,
  q: 1, word: 0, match: 0, mcap: 15, apm: 0, ar: 50, br: 0, mx: [['0', 1]], mode: 'sum', lr2: 1000, w0: 0.3, boost: 0, dual: 0, fe: 0 };

// The decoder body (probabilities in 17 bits: h = 2^17; rANS state in [2^22, 2^28), 6-bit digits).
// mode 'dec': digits from the string I, output in o; mode 'enc': bits from Z, probabilities pushed to Y.
// O.mx: weight sets, each [selector expression, number of sets]. O.mode 'sum': one mixer whose weight per input is the sum
// of the selected weights (all updated with the same error); '2l': one mixer per set and a learned second layer.
export function body(O, L, mode) {
  O = { ...DEF, ...O };
  const k7 = O.b7 ? 1 : 0, top = 256 >> k7;   // b7: ASCII input, 7 coded bits per byte
  const sel = O.sel.join(0);   // contexts as one digit string split on 0 (roadroller's trick)
  const extra = [];
  if (O.word) extra.push('w');
  if (O.br) extra.push('K[b]*16+b');
  const NC = O.sel.length + extra.length + (O.match ? 1 : 0), mask = 2 ** O.cb - 1;
  if (!O.br && O.mx.some(([e]) => /\bb\b/.test(e))) throw new Error('sardine js13k: a weight-set selector uses the bracket depth b but br is off');
  const NI = O.dual ? 2 * NC : NC;   // mixer inputs: one per context, two with dual-rate counters
  let base = 0;
  const offs = O.mx.map(([e, n]) => { const x = /^[\w.]+$/.test(e) ? e : `(${e})`, r = e === '0' ? `${base * NI}` : base ? `${NI}*(${base}+${x})` : `${NI}*${x}`; base += n; return r; });
  const one = O.mx.length === 1 && O.mx[0][0] === '0', two = O.mode === '2l' && O.mx.length > 1;
  const NT = NC << O.cb, nt = Math.ceil(NT / 1e6) + 'e6';
  const lr = O.boost ? `*(1+${O.boost[0]}*Math.exp(-l/${num(O.boost[1])}))/${num(O.lr)}` : `/${num(O.lr)}`;
  let s = (O.dual ? 'z=U=>(U=U*2+1,Math.log(U/(h-U)));' : '') + `h=131072;o=new Uint8Array(${L});p=new Uint16Array(${nt}).fill(h/4);k=new Uint8Array(${nt});W=new Float64Array(${NI * base})${O.w0 ? `.fill(${num(O.w0)})` : ''}`;
  if (O.dual) s += `;r=new Uint16Array(${nt}).fill(h/4)`;
  if (two) s += `;V=new Float64Array(${O.mx.length}).fill(${1 / O.mx.length})`;
  if (O.match) s += `;H=new Int32Array(1<<22)`;
  if (O.apm) s += `;D=new Float64Array(${33 << 16}).map((a,i)=>1/(1+Math.exp(8-i%33/2)))`;
  if (O.br) s += `;K=[0]`;
  s += `;for(T=R=l=A=${O.match ? 'G=g=' : ''}${O.word ? 'w=' : ''}${O.br ? 'b=' : ''}0;l<${L};o[l++]=v${k7 ? '-128' : ''}){`;
  // per byte: c = previous byte; string state; match; word; bracket
  s += `c=~~o[l-1];` + (O.q ? `A=A?c-A&&A:(c==34|c==39|c==96)&&c;` : '');
  if (O.match) s += `G=G&&o[Q]==c?(Q++,G+1):0;g=g*8+c&4194303;G||(G=+!!(Q=H[g]));H[g]=l;E=o[Q]|${top};`;
  if (O.word) s += `w=c>47&c<58|c>64&c<91|c>96&c<123|c==95|c==36?(w+c)*773|0:0;`;
  if (O.br) s += `c==40|c==91|c==123?K[++b]=c:(c==41|c==93|c==125)&&b&&b--;`;
  s += `C='${sel}'.split(0).map(n=>[...n].reduce((U,n)=>U*997+~~o[l-n]|0,0))${extra.length ? `.concat(${extra})` : ''};`;
  s += `for(v=1;v<${top};v=v*2+B){`;
  if (mode === 'dec') s += `for(;T<1<<22;)T=T*64|I.charCodeAt(R++)&63;`;
  if (O.match) s += `u=Math.clz32(v);M=(E>>u-${23 + k7})==v&&G;`;
  s += `y=(F=C.map((U,x)=>(U*997+v${O.q ? '+!!A*129' : ''}&${mask})*${NC}+x)`;
  if (O.match) s += `.concat((M?(G>${O.mcap}?${O.mcap}:G)*2+(E>>u-${24 + k7}&1)+1:0)*${NC}+${NC - 1})`;
  if (O.dual) s += `).map(f=>z(p[f])).concat(F.map(f=>z(r[f])));`;
  else s += `).map(f=>(U=p[f]*2+1,Math.log(U/(h-U))));`;
  if (one) s += `S=y.reduce((S,u,x)=>S+W[x]*u,0);`;
  else if (two) s += `m=[${offs}];X=m.map(q=>y.reduce((S,u,x)=>S+W[q+x]*u,0));S=X.reduce((S,u,j)=>S+V[j]*u,0);`;
  else s += `m=[${offs}];S=y.reduce((S,u,x)=>m.reduce((S,q)=>S+W[q+x]*u,S),0);`;
  s += `t=~-h/(1+Math.exp(-S))|1;`;
  if (O.apm) {
    // interpolate between the two nearest of 33 stretch buckets for context (c, v); average with the mixer output
    s += `U=Math.log(t/(h-t))*2+16;U=U<0?0:U>31.99?31.99:U;e=U|0;U-=e;a=(c*256+v)*33+e;t=(t+(D[a]*(1-U)+D[a+1]*U)*h)/2|1;`;
  }
  s += mode === 'dec' ? `T=(e=T%h)+((B=e<t)?t:h-t)*(T>>17)-!B*t;` : `Y.push(t);B=Z[l]>>Math.clz32(v)-${24 + k7}&1;`;
  if (O.apm) s += `D[a]+=(B-D[a])*(1-U)/${O.ar};D[a+1]+=(B-D[a+1])*U/${O.ar};`;
  const cu = `p[f]+=(B*h/2-p[f]<<13)/((k[f]+=k[f]<${O.mc})+${num(1 / O.mb)})>>13` + (O.dual ? `,r[f]+=(B*h/2-r[f]<<13)/${O.dual}>>13` : '');
  if (one && !O.dual) s += `F.map((f,x)=>(${cu},W[x]+=y[x]*(B-t/h)${lr}))}}`;
  else if (one) s += `e=(B-t/h)${lr};F.map(f=>(${cu}));y.map((u,x)=>W[x]+=u*e)}}`;
  else if (two) s += `F.map(f=>${cu});m.map((q,j)=>{e=${O.fe ? `(B-(U=1/(1+Math.exp(-X[j])))+(U-1/(1+Math.exp(-S)))*${O.fe})` : '(B-1/(1+Math.exp(-X[j])))'}${lr};y.map((u,x)=>W[q+x]+=u*e);V[j]+=X[j]*(B-t/h)/${num(O.lr2)}})}}`;
  else if (!O.dual) s += `e=(B-t/h)${lr};F.map((f,x)=>(${cu},m.map(q=>W[q+x]+=y[x]*e)))}}`;
  else s += `e=(B-t/h)${lr};F.map(f=>(${cu}));y.map((u,x)=>m.map(q=>W[q+x]+=u*e))}}`;
  return s;
}

const VARS = 'var z,r,h,o,p,k,W,V,H,D,K,T,R,l,A,G,Q,w,g,b,c,E,C,v,u,M,S,F,y,t,U,e,a,B,q,m,X;';
export function encode(bytes, O) {
  O = { ...DEF, ...O };
  const Y = [];
  new Function('Z', 'Y', VARS + body(O, bytes.length, 'enc'))(bytes, Y);
  const nb = O.b7 ? 7 : 8, bits = new Uint8Array(bytes.length * nb);
  for (let i = 0, b = 0; i < bytes.length; i++) for (let j = nb - 1; j >= 0; j--) bits[b++] = (bytes[i] >> j) & 1;
  // probabilities are odd 17-bit values (t|1), digits 0..62 -> '@'..'~', 63 -> '?'
  return Buffer.from(ransEncode(bits, Y, { radix: 64, scaleBits: 17 }).map((d) => (d === 63 ? 63 : 64 + d)));
}

// Input preparation: ASCII stays as is (7-bit coding). Text with a few distinct non-ASCII chars stays 7-bit too: each such
// char becomes an unused control byte (1, 2, ...) and the decoder puts the chars back (lossless; the char list ships as
// \u escapes). Otherwise the UTF-8 bytes are coded with 8 bits.
export function prepare(bytes) {
  if (!bytes.some((b) => b > 127)) return { bytes, b7: 1, map: '' };
  const s = bytes.toString('utf8');
  if (Buffer.compare(Buffer.from(s, 'utf8'), bytes)) return { bytes, b7: 0, map: '' };   // not valid UTF-8: raw bytes
  const chars = [...new Set([...s].filter((c) => c.charCodeAt(0) > 127))], free = [];
  for (let i = 1; i < 32 && free.length < chars.length; i++) if (i !== 9 && i !== 10 && i !== 13 && !s.includes(String.fromCharCode(i))) free.push(i);
  if (free.length < chars.length || free[free.length - 1] !== free.length) return { bytes, b7: 0, map: '' };   // need 1..n free
  let t = s;
  chars.forEach((c, i) => { t = t.split(c).join(String.fromCharCode(i + 1)); });
  const esc = chars.map((c) => [...c].map((u) => { const x = u.codePointAt(0); return x < 256 ? '\\x' + x.toString(16).padStart(2, '0') : x < 65536 ? '\\u' + x.toString(16).padStart(4, '0') : `\\u{${x.toString(16)}}`; }).join('')).join('');
  return { bytes: Buffer.from(t, 'latin1'), b7: 1, map: esc, n: chars.length };
}

// the decoder program: digits in the string I (the page puts the data there), text in J, run with eval. The digit chars are
// ?@A..~ except backslash, which is sent as \x1c (same low 6 bits), so the data is a plain '...' literal.
export function decoderJS(O, P, tail) {
  const txt = P.b7 ? 'String.fromCharCode(...o)' : 'new TextDecoder().decode(o)';
  if (!tail && !P.map) return `${body(O, P.bytes.length, 'dec')}eval(${txt})`;
  let s = `${body(O, P.bytes.length, 'dec')}J=${txt};`;
  if (P.map) s += `[...'${P.map}'].map((c,i)=>J=J.split(String.fromCharCode(i+1)).join(c));`;
  return s + (tail || 'eval(J)');
}

// page parts: [head + "<script>I='", data, "';" + decoder + "</script>"] (the zipper compresses them as separate segments)
export function parts(head, blob, dec) {
  if (/<\/script|<!--/i.test(dec)) throw new Error('sardine js13k: decoder text holds a script hazard');
  const L = (x) => Buffer.from(x, 'latin1');
  return [L(head + "<script>I='"), Buffer.from(blob.map((b) => (b === 92 ? 28 : b))), L(`';${dec}</script>`)];
}
export const page = (head, blob, dec) => Buffer.concat(parts(head, blob, dec));

export function pack(input, O = {}, head = '', tail) {
  const P = prepare(input);
  O = { ...DEF, ...O, b7: P.b7 };   // b7 follows the input, never a stored option
  const blob = encode(P.bytes, O), dec = decoderJS(O, P, tail);
  return { blob, dec, parts: parts(head, blob, dec), page: page(head, blob, dec), O };
}
