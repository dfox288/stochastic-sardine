// sardine.mjs: the big-file coder (raw-size pages, 64k class). Written for compression rather than golf, because its decoder ships
// deflated (see page.mjs): a short loader inflates it with DecompressionStream('deflate-raw').
// Encoder = decoder: the same generated body runs once with the input bits as an oracle (recording each final probability)
// and once on the page with the rANS state, so the two cannot drift.
// Model (each one more mixer input):
//   - sparse byte contexts (roadroller's selectors) with a fast counter (p, k: rate 1/(k+1/mbc), k <= mc), a slow counter
//     (p2, k2 <= dual) and a 7-bit history per slot mapped through an adaptive table per model (hist)
//   - grammar contexts from a bracket parser over the text (JS and GLSL alike): depth + innermost bracket + previous byte;
//     the identifier that opened the innermost bracket (the called function: vec3( / mix( / for( ...) + bracket + previous
//     byte; the same + the argument / statement index inside it (commas and semicolons)
//   - indirect order-1/2 contexts, statement-start word, token transition (switchable)
//   - a match model (long hash) and a short match model, a word model
//   - four mixers with their own weight-set selectors (match state x previous byte class, match state x previous byte,
//     partial byte, hashed order 2), mixed by a second layer; two interpolated APMs (partial byte; order 1)
// Output: rANS digits in radix 254, written as bytes 1..12, 14..255 (no NUL, no CR) straight into the page.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { ransEncode } from './rans.mjs';
const NSYM = 254, ANS_BITS = 28;
export const sym2byte = (d) => (d + 1 < 13 ? d + 1 : d + 2);   // 0..253 -> 1..12, 14..255

export const DEF = {
  sel: [0, 1, 3, 6, 7, 13, 26, 57, 98, 193, 209, 396], P: 17, mc: 3, mbc: 69, lr: 1000, lr2: 500, cb: 21,
  match: { hb: 24, sh: 3, cap: 7 }, m2: { hb: 24, sh: 6, cap: 15 }, dual: 60, hist: 60, apm: { r1: 64, r2: 64, w: 1 },
  gram: 1,
};

// Strong-mode extras (opt-in through the options; the default model never emits any of this code):
//   x     named number-context presets (XA): the number so far + the char before it, the same + the call and argument index it
//         sits in, and the previous complete number
//   mixs  the mixer list: { n: weight sets, e: selector expression }; a fifth mixer with one weight set (e: '0') is the cm3x choice
//   sb    per-weight-set learning-rate boost: [amount, decay] scales a set's step by 1 + amount / (1 + uses / decay)
//   terse run terser over the generated decoder (when it is on PATH)
const NUM = 'Math.imul(nt+nl,0x9E3779B1)+43', NUMF = 'nt?Math.imul(Math.imul(nt+nl,0x9E3779B1)+SW[d]+SN[d]*31,0x2545F491)+47:0';
export const XA = {
  num4: {
    xs: 'let nt=0,nl=0,np=0',
    xu: '(c>47&&c<58||c==46)&&!(iw[c2]&&!nt)?nt=Math.imul(nt+c+1,0x2545F491):(nt&&(np=nt),nt=0,nl=c);',
    xc: [NUM, NUMF, 'Math.imul(Math.imul(nt+nl,0x9E3779B1)+np,0x2545F491)+49'],
  },
};
function expandX(O) {
  if (!O.x?.length) return O;
  const o = { ...O };
  for (const nm of O.x) {
    const X = XA[nm];
    if (!X) throw new Error(`sardine: unknown context preset ${JSON.stringify(nm)} (known: ${Object.keys(XA).join(', ')})`);
    o.xs = [o.xs, X.xs].filter(Boolean).join(';'); o.xu = (o.xu || '') + (X.xu || ''); o.xc = [...(o.xc || []), ...(X.xc || [])];
  }
  return o;
}

// the model's body: mode 'dec' reads base-254 digits from I and leaves the bytes in o; mode 'enc' reads bits from Z, pushes Y
export function body(O, L, mode) {
  O = expandX({ ...DEF, ...O });
  const P = O.P, t = 2 ** (P + 1), ns = O.sel.length, ng = O.gram ? 3 : 0, ni = O.ind ? 2 : 0, nx = (O.stw ? 1 : 0) + (O.tok ? 1 : 0), nxc = (O.xc || []).length, nh = ns + ng + ni + nx + nxc, n = nh + 2, nd = nh + 1;
  const NIN = n + (O.dual ? nd : 0) + (O.hist ? nd : 0) + (O.m2 ? 1 : 0) + (O.lin ? nh : 0);
  const sels = O.sel.map((sel) => { const b = []; for (let j = 0; (1 << j) <= sel; ++j) if (sel >> j & 1) b.push(j + 1); return b.reverse(); });
  const MASK = (1 << O.cb) - 1, NT = n << O.cb;
  // mixer weight-set offsets: mc2 (24 sets), mo1 (768), c0 (256), o2h (1024)
  const MX = O.mixs || [{ n: 24 }, { n: 768 }, { n: 256 }, { n: 1024 }], NM = MX.length;
  const OFF = MX.map((m, i) => MX.slice(0, i).reduce((a, b) => a + b.n, 0)), NSET = OFF[NM - 1] + MX[NM - 1].n, NW = NSET * NIN;
  const A = O.apm, aw = A.w;
  let s = '';
  s += `let i,j,q,a,c,v,B,S,U,x,y,z,l,R=0,T=0,Mv,Cz,c1,c2,M2i=0,Wd=0,bo,TS=new Float64Array(65536).map((a,i)=>Math.log((i*2+1)/(131071-i*2))),` +
    `o=new Uint8Array(${L}),C=new Int32Array(${nh}),F=new Int32Array(${n}),X=new Int32Array(${nd}),s=new Float64Array(${NIN}),` +
    `p=new Uint${P > 16 ? 32 : 16}Array(${NT}).fill(${1 << (P - 1)}),k=new Uint8Array(${NT}),` +
    (O.dual ? `p2=new Uint16Array(${NT}).fill(32768),k2=new Uint8Array(${NT}),` : '') +
    (O.hist ? `hb=new Uint8Array(${NT}),sm=new Float64Array(${nd * 256}).fill(.5),sn=new Uint16Array(${nd * 256}),` : '') +
    `Wt=new Float64Array(${NW}),Wm=new Float64Array(${NM}).fill(${String(1 / NM).replace(/^0\./, '.')}),mo=new Float64Array(${NM}),mb=new Int32Array(${NM}),` +
    `G=0,Q=0,h=0,E=0,Hm=new Int32Array(${1 << O.match.hb}),` +
    (O.m2 ? `G2=0,Q2=0,h2=0,E2=0,Hn=new Int32Array(${1 << O.m2.hb}),pm=new Float64Array(64).fill(.5),km=new Uint8Array(64),` : '') +
    (O.gram ? `SB=[0],SW=[0],SN=[0],d=0,` : '') + (O.ind ? `t1=new Uint16Array(256),t2=new Uint16Array(65536),` : '') + (O.stw ? `f=0,fr=1,` : '') + (O.tok ? `ps=0,ss=0,` : '') +
    `iw=new Uint8Array(256).map((a,i)=>/\\w/.test(String.fromCharCode(i))),` +
    `A1=new Float32Array(${256 * 33}).map((a,i)=>1/(1+Math.exp(8-i%33/2))),A2=new Float32Array(${65536 * 33}).map((a,i)=>1/(1+Math.exp(8-i%33/2))),` +
    `SL=${JSON.stringify(sels)};` + (O.xs ? O.xs + ';' : '') + (O.sb ? `let Sc=new Float64Array(${NSET});` : '');
  s += `for(l=0;l<${L};l++){c1=l?o[l-1]:0;c2=l>1?o[l-2]:0;`;
  s += `if(l){c=c1;G=G&&o[Q]==c?(Q++,G+1):0;h=h*${1 << O.match.sh}+c&${(1 << O.match.hb) - 1};G||(G=+!!(Q=Hm[h]));Hm[h]=l;`;
  if (O.m2) s += `G2=G2&&o[Q2]==c?(Q2++,G2+1):0;h2=h2*${1 << O.m2.sh}+c&${(1 << O.m2.hb) - 1};G2||(G2=+!!(Q2=Hn[h2]));Hn[h2]=l;`;
  if (O.xu0) s += O.xu0;
  if (O.gram) s += `c==40||c==91||c==123?(SB[++d]=c,SW[d]=Wd,SN[d]=0):(c==41||c==93||c==125)&&d?d--:(c==44||c==59)&&SN[d]++;`;
  if (O.ind) s += `l>1&&(t1[c2]=t1[c2]<<8|c,l>2&&(a=o[l-3]<<8|c2,t2[a]=t2[a]<<8|c));`;
  if (O.stw) s += `iw[c]||(Wd&&fr&&(f=Wd,fr=0),(c==59||c==123||c==125)&&(fr=1,f=0));`;
  if (O.tok) s += `iw[c]?ss&&(ps=ss,ss=0):ss=Math.imul(ss+c,263)&16777215;`;
  if (O.xu) s += O.xu;
  s += `Wd=iw[c]?(Wd+c)*773|0:0}`;
  s += `E=o[Q]|256;${O.m2 ? 'E2=o[Q2]|256;' : ''}`;
  s += `for(i=0;i<${ns};i++){for(a=0,j=0;j<SL[i].length;j++)a=a*997+(o[l-SL[i][j]]|0)|0;C[i]=a}`;
  if (O.gram) s += `x=SB[d];y=SW[d];C[${ns}]=((d<15?d:15)*256+x)*256+c1;C[${ns + 1}]=Math.imul(Math.imul(y,0x2545F491)+x,0x9E3779B1)+c1;` +
    `C[${ns + 2}]=Math.imul(Math.imul(y+x*64+(SN[d]<63?SN[d]:63),0x2545F491)+c1,0x9E3779B1);`;
  if (O.ind) s += `C[${ns + ng}]=(c1*65536+t1[c1])*31+1;a=c2<<8|c1;C[${ns + ng + 1}]=Math.imul(a*65536+t2[a],0x9E3779B1)^2;`;
  let xi = ns + ng + ni;
  if (O.stw) s += `C[${xi++}]=Math.imul(Math.imul(f,0x2545F491)+c1,0x9E3779B1)+33;`;
  if (O.tok) s += `C[${xi++}]=Math.imul(Math.imul(ps,0x2545F491)+Wd*7+ss,0x9E3779B1)+37;`;
  (O.xc || []).forEach((e) => { s += `C[${xi++}]=${e};`; });
  s += `bo=${O.boost ? `(1+${O.boost[0]}*Math.exp(-l/${O.boost[1]}))/${O.lr}` : `1/${O.lr}`};`;
  s += `for(v=1;v<256;){Cz=Math.clz32(v);Mv=(E>>Cz-23)==v&&G;`;
  // renormalise the rANS state before each bit
  if (mode === 'dec') s += `for(;T<${1 << (ANS_BITS - 8)};)T=T*${NSYM}+I[R++];`;
  s += `for(i=0;i<${nh};i++)F[i]=(${MASK}&C[i]*997+v)+(i<<${O.cb});F[${nh}]=(Mv?(G>${O.match.cap}?${O.match.cap}:G)*2+(E>>Cz-24&1)+1:0)+(${nh}<<${O.cb});F[${nh + 1}]=(${MASK}&Wd*997+v)+(${nh + 1}<<${O.cb});`;
  s += `for(i=0;i<${n};i++)s[i]=TS[p[F[i]]];`;
  let off = n;
  if (O.dual) { s += `for(i=0;i<${nd};i++)s[${off}+i]=TS[p2[F[i<${nh}?i:${nh + 1}]]];`; off += nd; }
  if (O.hist) { s += `for(i=0;i<${nd};i++)q=X[i]=i*256+hb[F[i<${nh}?i:${nh + 1}]],s[${off}+i]=TS[sm[q]*65535.99|0];`; off += nd; }
  if (O.m2) { s += `M2i=(E2>>Cz-23)==v&&G2?(G2>${O.m2.cap}?${O.m2.cap}:G2)*2+(E2>>Cz-24&1)+1:0;a=pm[M2i];s[${off}]=Math.log((a+1e-4)/(1.0001-a));`; off++; }
  if (O.lin) s += `for(i=0;i<${nh};i++)s[${off}+i]=(p[F[i]]/${1 << P}-.5)*${O.lin};`;
  // mixers
  s += `z=Mv?(G>3)+1:0;` + (O.mixs ? MX.map((m, q) => `mb[${q}]=(${OFF[q] ? OFF[q] + '+' : ''}(${m.e}))*${NIN};`).join('') :
    `mb[0]=(z*8+(c1>>5))*${NIN};mb[1]=(${OFF[1]}+z*256+c1)*${NIN};mb[2]=(${OFF[2]}+v)*${NIN};mb[3]=(${OFF[3]}+((c2*31+c1)*7&1023))*${NIN};`);
  s += `for(S=0,q=0;q<${NM};q++){for(x=0,a=mb[q],i=0;i<${NIN};i++)x+=Wt[a+i]*s[i];mo[q]=x=x>40?40:x<-40?-40:x;S+=Wm[q]*x}`;
  s += `S=${t - 1}/(1+Math.exp(-S))|1;`;
  // APMs
  s += `x=Math.log(S/(${t}-S))*2+16;x=x<0?0:x>31.99?31.99:x;y=x|0;x-=y;a=v*33+y;c=(v+256*c1)*33+y;` +
    `U=(S/${t}${aw === 1 ? '' : '*' + aw}+${(4 - aw) / 2}*(A1[a]*(1-x)+A1[a+1]*x+A2[c]*(1-x)+A2[c+1]*x))/4*${t}|1;`;
  s += mode === 'dec' ? `B=T%${t}<U;T=T%${t}+(B?U:${t}-U)*(T>>${P + 1})-!B*U;` : `Y.push(U);B=Z[l]>>Math.clz32(v)-24&1;`;
  s += `A1[a]+=(B-A1[a])*(1-x)/${A.r1};A1[a+1]+=(B-A1[a+1])*x/${A.r1};A2[c]+=(B-A2[c])*(1-x)/${A.r2};A2[c+1]+=(B-A2[c+1])*x/${A.r2};`;
  // updates: layer 1 against each mixer's own output, layer 2 against the mixed probability
  s += `for(y=B-S/${t},q=0;q<${NM};q++){for(x=(B-1/(1+Math.exp(-mo[q])))*bo${O.sb ? `*(1+${O.sb[0]}/(1+(Sc[mb[q]/${NIN}]=Sc[mb[q]/${NIN}]+1)/${O.sb[1]}))` : ''},a=mb[q],i=0;i<${NIN};i++)Wt[a+i]+=s[i]*x;Wm[q]+=mo[q]*y/${O.lr2}}`;
  s += `for(i=0;i<${n};i++)a=F[i],p[a]+=(B*${1 << P}-p[a]<<${29 - P})/((k[a]+=k[a]<${O.mc})+1/${O.mbc})>>${29 - P};`;
  if (O.dual) s += `for(i=0;i<${nd};i++)a=F[i<${nh}?i:${nh + 1}],p2[a]+=(B*65536-p2[a])/((k2[a]+=k2[a]<${O.dual})+1.5)|0;`;
  if (O.hist) s += `for(i=0;i<${nd};i++)a=F[i<${nh}?i:${nh + 1}],q=X[i],sm[q]+=(B-sm[q])/((sn[q]+=sn[q]<${O.hist})+.5),q=hb[a],q=q?q*2+B:2+B,hb[a]=q>255?q&127|128:q;`;
  if (O.m2) s += `pm[M2i]+=(B-pm[M2i])/((km[M2i]+=km[M2i]<255)+.5);`;
  s += `v=v*2+B}o[l]=v-256}`;
  return s;
}

export function encode(bytes, O) {
  O = { ...DEF, ...O };   // encode() and body() both expand the presets
  const Y = [];
  new Function('Z', 'Y', body(O, bytes.length, 'enc'))(bytes, Y);
  const bits = new Uint8Array(bytes.length * 8);
  for (let i = 0, b = 0; i < bytes.length; i++) for (let j = 7; j >= 0; j--) bits[b++] = (bytes[i] >> j) & 1;
  return Buffer.from(ransEncode(bits, Y, { radix: NSYM, scaleBits: O.P + 1 }).map(sym2byte));
}

// the decoder program (deflated into the page): base-254 digits from #j through M (built by the loader), then the parts
// blob i is assigned to W<i> inside the decoder closure: no local of the body may be named W<digit> (it would shadow it)
export function decoderJS(O, lens, tail = '(0,eval)(J)') {
  const L = lens.reduce((a, b) => a + b, 0);
  const b = body(O, L, 'dec');
  if (/\b(W\d|J)\b/.test(b)) throw new Error('sardine: the decoder body declares a name the page exports (W<n> or J)');
  let s = `I=[...j.text].map(c=>M[c]-(M[c]>13)-1);(()=>{${b}`;
  let off = 0;
  lens.forEach((len, i) => { s += i ? `W${i - 1}=o.slice(${off},${off + len});` : `J=new TextDecoder().decode(o.subarray(0,${len}));`; off += len; });
  s += `})();`;
  if (O?.terse && hasTerser) {   // strong mode: terser's name mangling over the generated decoder (the globals I, J, W<n> stay). Mangle only: its compress step
    // saves nothing after deflate and makes the decoder about 70 % slower in Chrome (measured on Set-A: 5.6 s against 3.3 s)
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sardine-t-'));
    try {
      fs.writeFileSync(path.join(tmp, 'd.js'), s);
      execFileSync('terser', [path.join(tmp, 'd.js'), '-m', '-o', path.join(tmp, 'o.js')]);
      s = fs.readFileSync(path.join(tmp, 'o.js'), 'utf8').replace(/;?\s*$/, ';');
    } finally { fs.rmSync(tmp, { recursive: true }); }
  }
  return s + tail;
}

// optional external tools of strong mode (nothing is installed or required: without them strong mode still works, a little larger)
const onPath = (cmd, args) => { try { execFileSync(cmd, args, { stdio: 'ignore' }); return true; } catch (e) { return e.status != null && e.code !== 'ENOENT'; } };
export const hasTerser = onPath('terser', ['--version']);
export const hasZopfli = onPath('zopfli', ['-h']);

// deflate the decoder and shift its bytes by K so that the page holds no CR (the HTML parser turns CR into LF; NUL arrives as
// U+FFFD, mapped back to 0 by the loader) and no script hazard. Returns the page bytes and K (the loader adds K back).
const hazard = (b) => /<\/script|<!--|<script/i.test(b.toString('latin1'));
// The search: deflate settings x a few leading ';' (each changes the stream), every shift K that leaves no CR, cheapest
// (deflated length + the digits of K in the loader) first. It widens (up to 64 paddings, ~0.1 s) until the result is as
// short as the smallest raw stream seen, so an unlucky decoder text cannot cost much more than the deflate itself.
const kCost = (K) => (K ? 1 + String(K).length : 0);
const KS = Array.from({ length: 256 }, (_, K) => K);   // already in kCost order
// zopfli (when asked for and on PATH): one more candidate stream per padding, about 2-3 % smaller than zlib -9. It is deterministic for
// a given version and iteration count. Such a stream has a CR-free shift K only about 1 time in 6 (it uses nearly every byte
// value), so the search tries more paddings until one fits.
const ZOPFLI_I = 1000;
function zopfli(buf) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sardine-z-')), f = path.join(tmp, 'd.js');
  try { fs.writeFileSync(f, buf); return execFileSync('zopfli', ['--deflate', `--i${ZOPFLI_I}`, '-c', f], { maxBuffer: 1 << 24 }); } finally { fs.rmSync(tmp, { recursive: true }); }
}
export function deflateClean(js, { useZopfli = false } = {}) {
  useZopfli = useZopfli && hasZopfli;
  let best = null, rawMin = Infinity;
  for (let pad = 0; pad < 64; pad++) {
    if (pad >= 12 && best && best.cost <= rawMin && (!useZopfli || best.zop || pad >= 48)) break;
    const src = ';'.repeat(pad) + js, cands = [];
    if (useZopfli && pad < 48 && !(best && best.zop)) {
      const z = zopfli(Buffer.from(src, 'latin1')); z.zop = 1;
      if (zlib.inflateRawSync(z).toString('latin1') !== src) throw new Error('sardine: the zopfli stream does not round-trip');
      cands.push(z);
    }
    for (const level of [9, 8, 7, 6]) for (const memLevel of [9, 8]) for (const strategy of [0, 1]) cands.push(zlib.deflateRawSync(Buffer.from(src, 'latin1'), { level, memLevel, strategy }));
    for (const z of cands) {
      rawMin = Math.min(rawMin, z.length);
      if (best && z.length >= best.cost) continue;
      const has = new Uint8Array(256);
      for (const b of z) has[b] = 1;
      for (const K of KS) {
        if (best && z.length + kCost(K) >= best.cost) break;
        if (has[(13 + K) & 255]) continue;   // byte 13 + K would become a CR on the page
        const pg = Buffer.from(z.map((b) => (b - K) & 255));
        if (!hazard(pg)) { best = { z, pg, K, src, cost: z.length + kCost(K), zop: !!z.zop }; break; }
      }
    }
  }
  if (!best) throw new Error('sardine: no CR-free deflate found');
  return best;
}

// the page loader: builds M (page char -> byte; U+FFFD is a NUL the parser replaced), inflates #k and runs it
export const loader = (K) => `for(d=new TextDecoder('windows-1252'),M={'\\ufffd':0},b=0;b<256;b++)M[d.decode(new Uint8Array([b]))]=b;` +
  `new Response(new Blob([new Uint8Array([...k.text].map(c=>M[c]${K ? `+${K}` : ''}))]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text().then(eval)`;
