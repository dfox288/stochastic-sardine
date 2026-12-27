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
// nul (research 2026-12-19): radix 255, digits written as bytes 0..12, 14..255. The HTML parser turns a NUL in a script body into U+FFFD, which the
// loader's map already reads back as 0 (the deflated decoder relies on the same); only CR cannot be carried. Saves 1 - log 254 / log 255 = 0.07 %.
// raw (--fetch): radix 256, the digits are the bytes: the page reads its own file, so no byte value is out of reach
const nsym = (O) => (O.raw ? 256 : O.nul ? 255 : NSYM);
const digit2byte = (O) => (O.raw ? (d) => d : O.nul ? (d) => (d < 13 ? d : d + 1) : sym2byte);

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
// Strong-3 extras (research 2026-12-19/20; opt-in the same way, see STRONG3_PARAMS in big.mjs):
//   x     skel, brk, wtk: contexts from parse state without the previous byte (see XA); "name-i,j" = a preset without its contexts i and j
//   rn    { tb, r }: a run map per context: 2^tb slots hold the byte seen last in that context and how often in a row; while the bits so far
//         agree with it, an adaptive map (rate 1/r) of (run length, the bit it predicts) is one more mixer input
//   ue    skip a layer-1 weight update whose step is smaller than ue / lr (most bits are predicted well: nothing to learn, time saved)
//   nul   radix-255 digits (see nsym)
// Strong-4 extras (research 2026-12-26; opt-in the same way, see STRONG4_PARAMS in big.mjs):
//   x     loc: scope-local contexts and declared-locals mask (see XA); lp [a, b]: its bracket depths
//   w32   layer-1 weights as Float32 (less memory)        gl  one let for the decoder's declarations
// Self-priming (research 2026-12-22; opt-in the same way, on in the strong 2 and strong 3 presets):
//   sp    before the payload, the model runs over its own source text (the decoder closure P, read with Function.prototype.toString,
//         which gives the exact source slice) as if it had coded it, then decodes. The encoder primes on the same text (primeText).
//         Decoder and payload are both minified JS, so the model starts warm: 90-130 B less coded data for ~45 B of decoder.
// Strong-2 extras (research 2026-12-18; opt-in the same way):
//   x     more presets: decl, windir, mexp, popped, path, stmt, arg1 (see XA)
//   ck    checked context slots: every slot keeps 8 more bits of its context hash; a slot that belongs to another context is not
//         read as if it were ours: the context takes a second slot (index ^ 4660) or replaces the one with fewer observations
//   match.rec [min, budget]: after a match longer than min breaks, keep following the old position for up to budget misses
//   (mixs: two of the mixers pick their weight set by grammar state, see STRONG2_PARAMS in big.mjs)
const NUM = 'Math.imul(nt+nl,0x9E3779B1)+43', NUMF = 'nt?Math.imul(Math.imul(nt+nl,0x9E3779B1)+SW[d]+SN[d]*31,0x2545F491)+47:0';
export const XA = {
  num4: {
    xs: 'let nt=0,nl=0,np=0',
    xu: '(c>47&&c<58||c==46)&&!(iw[c2]&&!nt)?nt=Math.imul(nt+c+1,0x2545F491):(nt&&(np=nt),nt=0,nl=c);',
    xc: [NUM, NUMF, 'Math.imul(Math.imul(nt+nl,0x9E3779B1)+np,0x2545F491)+49'],
  },
  // H(a, b) is a two-word hash the decoder defines once (expandX adds it when a preset uses it).
  // Every context below ends in "+ the word typed so far + the previous byte". They need the bracket parser (gram).
  // decl: the name last assigned (word before a '=', not a property) in the innermost open bracket; a bracket inherits it from the one
  // around it and loses it when it closes. In minified code the next name a scope declares follows from the last one, and the names
  // it uses are the ones declared so far.
  decl: { xs: 'let LD=[0,0],ws=0', xu: '(c==40||c==91||c==123)&&(LD[d]=LD[d-1]);iw[c]?Wd||(ws=c2):c==61&&Wd&&ws!=46&&(LD[d]=Wd);', xc: ['H(LD[d],Wd+c1*71)+59'] },
  // windir: the word that followed the previous word the last time (word-level indirect context; numbers count as words)
  windir: { xs: 'let w1=0,IW=new Int32Array(65536)', xu: 'iw[c]||Wd&&(IW[w1&65535]=Wd,w1=Wd);', xc: ['H(IW[w1&65535],Wd+c1*71)+61'] },
  // mexp: the bytes both match models expect next, with their match lengths
  mexp: { xc: ['H(G?(o[Q]+1)*32+(G>31?31:G):0,G2?(o[Q2]+1)*32+(G2>31?31:G2):0)+73'] },
  // popped: the word that opened the bracket closed last (the previous call) + the word that opened the bracket we are in
  popped: { xs: 'let pw=0', xu: '(c==41||c==93||c==125)&&(pw=SW[d+1]);', xc: ['H(pw,SW[d]+Wd*31)+c1'] },
  // path: the words that opened the two innermost brackets (call inside call)
  path: { xc: ['H(SW[d],(d?SW[d-1]:0)+Wd*31)+c1'] },
  // stmt: the first word of the previous statement + the first word of this one
  stmt: { xs: 'let q1=0,qf=0,qr=1', xu: 'iw[c]||(Wd&&qr&&(qf=Wd,qr=0),(c==59||c==123||c==125)&&(q1=qf,qf=0,qr=1));', xc: ['H(q1,qf+Wd*31)+c1'] },
  // arg1: the first word inside the innermost bracket (the first argument) + the word that opened it
  arg1: { xs: 'let FA=[0]', xu: '(c==40||c==91||c==123)?FA[d]=0:iw[c]||Wd&&!FA[d]&&(FA[d]=Wd);', xc: ['H(FA[d],SW[d]+Wd*31)+c1'] },
  // Strong 3 (research 2026-12-19/20). skel: contexts built from parse state WITHOUT the previous byte (every context above ends in it).
  // Needs num4 (nt), stmt (qf), tok (ss) and the bracket parser. State, one tokenizer for all of it:
  //   nn, nd  digits so far in the number and where its dot was     tl  length of the word so far
  //   cm      2-bit classes of the last 12 bytes (other, digit, dot, letter)
  //   pu      the last 3 non-word bytes (the punctuation skeleton: words and numbers skipped)
  //   sk      the token skeleton: 6 bits per token (the newest lowest), a non-word byte as itself, a word as 1, a number as 2
  skel: {
    xs: 'let nn=0,nd=0,tl=0,cm=0,pu=0,sk=0',
    xu: 'nt?(nn++,c==46&&(nd=nn)):(nn=nd=0);tl=iw[c]?tl+1:0;cm=cm<<2&16777215|(c>47&&c<58?1:c==46?2:iw[c]?3:0);' +
      'iw[c]?iw[c2]||(sk=sk<<6|(c>47&&c<58?2:1)):(pu=pu<<8&16777215|c,sk=sk<<6^c);',
    xc: ['H(nn*8+nd,SW[d]+SN[d]*31)', 'H(nn*8+nd,tl)', 'H(c2,SB[d])', 'H(ss,SW[d]+SN[d]*31)', 'H(SB[d],qf)', 'H(SW[d],pu)', 'H(cm,pu)', 'H(SB[d],sk&16777215)', 'H(SB[d],sk&4095)',
      'H(tl,sk>>6&4095)'],   // the two tokens before this one + how long this word is
  },
  // wtk (needs skel): the word so far + the token before it (max variant)
  wtk: { xc: ['H(Wd,sk>>6&63)'] },
  // brk (needs skel): context 0 = the skeleton symbols since the innermost bracket opened (KB[d], kept per depth, so it resumes after an inner
  // bracket closes) + the token being typed + the word that opened the bracket: where we are inside this call's argument list.
  // Context 1 = the same since the statement began (ks). "brk-1" is the bracket context alone.
  brk: { xs: 'let KB=[0],ks=0', xu: 'iw[c]&&iw[c2]||(KB[d]=H(KB[d]|0,a=sk>>6&63),ks=H(ks,a));(c==40||c==91||c==123)&&(KB[d]=0);(c==59||c==123||c==125)&&(ks=0);',
    xc: ['H(H(KB[d]|0,sk&63),SW[d])', 'H(H(ks,sk&63),SW[d])'] },
  // loc (strong 4, research 2026-12-26): scope-local statistics. Every context above keeps one set of counts for the whole file; a context hashed
  // together with the position where the current scope began starts on fresh slots in each scope, so it learns that scope's own names and numbers.
  // Scope marks: fs / f2 = where the last '}' / '{' was; fm = the last backtick (a template string, such as a shader); f4, f5 = the last '}' that
  // left a bracket depth under lp[0] / lp[1] (block and function level; lp is per input, see findScopes in big.mjs; @0 and @1 stand for it here).
  // lm = the single lower-case letters seen in this function so far, as a bit mask: the first sight of a local is its declaration, so the mask is
  // the set of declared locals (which names can be used, and which comes next when a minifier names them in order). ln = the short lower-case name
  // seen for the first time last in this function (SE: the seen set, keyed by name and function). Needs gram, num4 (nt), decl (ws), windir (w1),
  // skel (pu, nn, nd). "Wd+nt" = the word or number typed so far.
  loc: {
    xs: 'let fs=0,f2=0,f4=0,f5=0,fm=0,lm=0,ln=0,wl=0,wf=0,SE=new Int32Array(65536)',
    xu: 'iw[c]||Wd>74980&&Wd<94307&&ws!=46&&(lm|=1<<Wd/773);iw[c]?wl++||(wf=c):(Wd&&wl<3&&wf>96&&ws!=46&&(a=H(Wd,f5)&65535,SE[a]!=f5+1&&(SE[a]=f5+1,ln=Wd)),wl=0);c==125&&(fs=l,d<@0&&(f4=l,d<@1&&(f5=l,lm=0)));c==123&&(f2=l);c==96&&(fm=l);',
    xc: ['H(Wd+nt,fs)', 'H(Wd+SW[d]*31,f4)', 'H(Wd+nt,f2)', 'H(c1+c2*256,f4)', 'H(Wd+nt,f5)', 'H(H(w1,Wd),f5)', 'H(nn*8+nd,SW[d]+SN[d]*31+f4)',
      'H(lm,Wd+H(pu&255,SB[d]))', 'H(Wd+nt,fm)', 'H(ln,Wd+H(pu&255,SB[d]))'],
  },
};
// the bracket depths of the loc preset when no lp is given
export const LP_DEFAULT = Object.freeze([4, 3]);
function expandX(O) {
  if (!O.x?.length) return O;
  const o = { ...O };
  if (O.x.some((nm) => JSON.stringify(XA[nm.split('-')[0]] || '').includes('H('))) o.xs = [o.xs, 'let H=(a,b)=>Math.imul(Math.imul(a,0x9E3779B1)+b,0x2545F491)'].filter(Boolean).join(';');
  for (const nm0 of O.x) {
    const [nm, cut] = nm0.split('-'), X = XA[nm] && cut ? { ...XA[nm], xc: XA[nm].xc.filter((e, i) => !cut.split(',').includes(String(i))) } : XA[nm];   // "skel-2,3": the preset without its contexts 2 and 3
    if (!X) throw new Error(`sardine: unknown context preset ${JSON.stringify(nm)} (known: ${Object.keys(XA).join(', ')})`);
    o.xs = [o.xs, X.xs].filter(Boolean).join(';'); o.xu = (o.xu || '') + (X.xu || '').replace(/@([01])/g, (m, i) => (O.lp || LP_DEFAULT)[i]); o.xc = [...(o.xc || []), ...(X.xc || [])];
    o.xp = (o.xp || '') + (X.xp || ''); o.xi = [...(o.xi || []), ...(X.xi || [])];   // research hooks: per byte, and extra mixer inputs per bit
  }
  return o;
}

// the model's body: mode 'dec' reads base-254 digits from I and leaves the bytes in o; mode 'enc' reads bits from Z, pushes Y
export function body(O, L, mode) {
  O = expandX({ ...DEF, ...O });
  const P = O.P, t = 2 ** (P + 1), ns = O.sel.length, ng = O.gram ? 3 : 0, ni = O.ind ? 2 : 0, nx = (O.stw ? 1 : 0) + (O.tok ? 1 : 0), nxc = (O.xc || []).length, nh = ns + ng + ni + nx + nxc, n = nh + 2, nd = nh + 1;
  const NXI = (O.xi || []).length, NIN = n + (O.dual ? nd : 0) + (O.hist ? nd : 0) + (O.m2 ? 1 : 0) + (O.lin ? nh : 0) + (O.rn ? nh : 0) + NXI;
  const sels = O.sel.map((sel) => { const b = []; for (let j = 0; (1 << j) <= sel; ++j) if (sel >> j & 1) b.push(j + 1); return b.reverse(); });
  const MASK = (1 << O.cb) - 1, NT = n << O.cb;
  if (O.pk && P !== 16) throw new Error('sardine: packed slots (pk) need P = 16');
  // mixer weight-set offsets: mc2 (24 sets), mo1 (768), c0 (256), o2h (1024)
  const MX = [...(O.mixs || [{ n: 24 }, { n: 768 }, { n: 256 }, { n: 1024 }]), ...(O.em ? [{ n: 24, e: '(Er*24>7?7:Er*24|0)*3+z' }] : [])], NM = MX.length;   // em: a mixer picked by the recent final error
  const OFF = MX.map((m, i) => MX.slice(0, i).reduce((a, b) => a + b.n, 0)), NSET = OFF[NM - 1] + MX[NM - 1].n, NW = NSET * NIN;
  const A = O.apm, aw = A.w, SP = !!O.sp, WF = O.w32 ? 'Float32Array' : 'Float64Array';
  let s = '';
  s += `let ${SP ? `${mode === 'dec' ? "Pr=P+''," : ''}Lp=Pr.length,` : ''}i,j,q,a,c,v,B,S,U,x,y,z,l,R=0,T=0,Mv,Cz,c1,c2,M2i=0,Wd=0,bo,${O.em ? 'Er=.1,' : ''}${O.l2 ? 'Mw=0,' : ''}TS=new Float64Array(65536).map((a,i)=>Math.log((i*2+1)/(131071-i*2))),` +
    `o=new Uint8Array(${SP ? 'Lp+' : ''}${L}),C=new Int32Array(${nh}),F=new Int32Array(${n}),X=new Int32Array(${nd}),s=new Float64Array(${NIN}),` +
    (O.pk ? `D=new Uint16Array(new BigUint64Array(${NT}).fill(2147516416n).buffer),K=new Uint8Array(D.buffer),${O.ck ? 'N=new Uint32Array(D.buffer),' : ''}` :
      `p=new Uint${P > 16 ? 32 : 16}Array(${NT}).fill(${1 << (P - 1)}),k=new Uint8Array(${NT}),` +
      (O.dual ? `p2=new Uint16Array(${NT}).fill(32768),k2=new Uint8Array(${NT}),` : '') + (O.ck ? `ck=new Uint8Array(${NT}),` : '')) +
    (O.hist ? `${O.pk ? '' : `hb=new Uint8Array(${NT}),`}sm=new Float64Array(${nd * 256}).fill(.5),sn=new Uint16Array(${nd * 256}),` : '') +
    `Wt=new ${WF}(${NW}),Wm=new Float64Array(${NM * (O.l2 ? 256 : 1)}).fill(${String(1 / NM).replace(/^0\./, '.')}),mo=new Float64Array(${NM}),mb=new Int32Array(${NM}),` +
    `G=0,Q=0,h=0,E=0,${O.match.rec ? 'Rb=0,' : ''}Hm=new Int32Array(${1 << O.match.hb}),` +
    (O.m2 ? `G2=0,Q2=0,h2=0,E2=0,Hn=new Int32Array(${1 << O.m2.hb}),pm=new Float64Array(64).fill(.5),km=new Uint8Array(64),` : '') +
    (O.gram ? `SB=[0],SW=[0],SN=[0],d=0,` : '') + (O.ind ? `t1=new Uint16Array(256),t2=new Uint16Array(65536),` : '') + (O.stw ? `f=0,fr=1,` : '') + (O.tok ? `ps=0,ss=0,` : '') +
    `iw=new Uint8Array(256).map((a,i)=>/\\w/.test(String.fromCharCode(i))),` +
    `A1=new Float32Array(${256 * 33}).map((a,i)=>1/(1+Math.exp(8-i%33/2))),A2=new Float32Array(${65536 * 33}).map((a,i)=>1/(1+Math.exp(8-i%33/2))),` +
    (O.rn ? `RT=new Uint16Array(${nh}<<${O.rn.tb}),RX=new Int32Array(${nh}),RQ=new Int32Array(${nh}),rm=new Float64Array(${nh * 32}).fill(.5),` : '') +
    `SL=${JSON.stringify(sels)};` + (O.xs ? O.xs + ';' : '') + (O.sb ? `let Sc=new Float64Array(${NSET});` : '');
  if (O.gl) s = s.replace(/;let /g, ',');   // gl: one let for all declarations (decoder golf, 11-15 B)
  s += `for(l=0;l<${SP ? 'Lp+' : ''}${L};l++){c1=l?o[l-1]:0;c2=l>1?o[l-2]:0;`;
  if (O.match.rec) s += `if(l){c=c1;Q&&(o[Q++]==c?G++:(G>${O.match.rec[0]}&&(Rb=${O.match.rec[1]}),G=Rb-->0?1:(Q=0)));h=h*${1 << O.match.sh}+c&${(1 << O.match.hb) - 1};G<2&&Hm[h]&&(Q=Hm[h],G=1);Hm[h]=l;`;
  else s += `if(l){c=c1;G=G&&o[Q]==c?(Q++,G+1):0;h=h*${1 << O.match.sh}+c&${(1 << O.match.hb) - 1};G||(G=+!!(Q=Hm[h]));Hm[h]=l;`;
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
  if (O.xp) s += O.xp;
  // rn: note the byte just coded in each context's run slot (same byte again: one more; another byte: start at 1), then find this byte's slots
  if (O.rn) s += `for(i=0;i<${nh};i++)a=RX[i],q=RT[a],RT[a]=(q&255)==c1?q+(q<3840)*256:c1+256,RX[i]=(Math.imul(C[i],0x9E3779B1)>>>${32 - O.rn.tb})+(i<<${O.rn.tb});`;
  s += `bo=${O.boost ? `(1+${O.boost[0]}*Math.exp(-l/${O.boost[1]}))/${O.lr}` : `1/${O.lr}`};`;
  s += `for(v=1;v<256;){Cz=Math.clz32(v);Mv=(E>>Cz-23)==v&&G;`;
  // renormalise the rANS state before each bit
  if (mode === 'dec') s += `for(;T<${1 << (ANS_BITS - 8)};)T=T*${nsym(O)}+I[R++];`;
  // pk (packed slots): one 8-byte record per slot (p, p2 as Uint16; k, k2, history, check as bytes), so a slot costs one cache line, not six.
  // F[i] is then the Uint16 index of p; the model's arithmetic is the same. Little-endian typed arrays (every browser platform).
  if (O.pk && O.ck) s += `for(i=0;i<${nh};i++)x=C[i]*997+v,a=(${MASK}&x)+(i<<${O.cb})<<3,y=x>>>${O.cb}&255,K[a+7]!=y&&(c=a^37280,K[c+7]==y?a=c:(K[c+4]<K[a+4]&&(a=c),` +
    `N[a>>2]=2147516416,N[(a>>2)+1]=y<<24)),F[i]=a>>1;`;
  else if (O.pk) s += `for(i=0;i<${nh};i++)F[i]=(${MASK}&C[i]*997+v)+(i<<${O.cb})<<2;`;
  else if (O.ck) s += `for(i=0;i<${nh};i++)x=C[i]*997+v,a=(${MASK}&x)+(i<<${O.cb}),y=x>>>${O.cb}&255,ck[a]!=y&&(c=a^4660,ck[c]==y?a=c:(k[c]<k[a]&&(a=c),ck[a]=y,` +
    `p[a]=${1 << (P - 1)},k[a]=0${O.dual ? ',p2[a]=32768,k2[a]=0' : ''}${O.hist ? ',hb[a]=0' : ''})),F[i]=a;`;
  else s += `for(i=0;i<${nh};i++)F[i]=(${MASK}&C[i]*997+v)+(i<<${O.cb});`;
  const PK = O.pk ? '<<2' : '', pA = O.pk ? 'D' : 'p';
  s += `F[${nh}]=(Mv?(G>${O.match.cap}?${O.match.cap}:G)*2+(E>>Cz-24&1)+1:0)+(${nh}<<${O.cb})${PK};F[${nh + 1}]=(${MASK}&Wd*997+v)+(${nh + 1}<<${O.cb})${PK};`;
  s += `for(i=0;i<${n};i++)s[i]=TS[${pA}[F[i]]];`;
  let off = n;
  if (O.dual) { s += `for(i=0;i<${nd};i++)s[${off}+i]=TS[${O.pk ? `D[F[i<${nh}?i:${nh + 1}]+1]` : `p2[F[i<${nh}?i:${nh + 1}]]`}];`; off += nd; }
  if (O.hist) { s += `for(i=0;i<${nd};i++)q=X[i]=i*256+${O.pk ? `K[F[i<${nh}?i:${nh + 1}]*2+6]` : `hb[F[i<${nh}?i:${nh + 1}]]`},s[${off}+i]=TS[sm[q]*65535.99|0];`; off += nd; }
  if (O.m2) { s += `M2i=(E2>>Cz-23)==v&&G2?(G2>${O.m2.cap}?${O.m2.cap}:G2)*2+(E2>>Cz-24&1)+1:0;a=pm[M2i];s[${off}]=Math.log((a+1e-4)/(1.0001-a));`; off++; }
  if (O.lin) { s += `for(i=0;i<${nh};i++)s[${off}+i]=(${pA}[F[i]]/${1 << P}-.5)*${O.lin};`; off += nh; }
  // rn input: while the bits so far agree with the run byte, an adaptive map of (run length, the bit it predicts); else the map's cell 0
  if (O.rn) { s += `for(i=0;i<${nh};i++)q=RT[RX[i]],q=RQ[i]=i*32+(((q&255|256)>>Cz-23)==v?(q>>7&30)+(q>>Cz-24&1):0),s[${off}+i]=TS[rm[q]*65535.99|0];`; off += nh; }
  (O.xi || []).forEach((e, q) => { s += e.replaceAll('@', String(NIN - NXI + q)); });
  // mixers
  s += `z=Mv?(G>3)+1:0;` + (O.mixs ? MX.map((m, q) => `mb[${q}]=(${OFF[q] ? OFF[q] + '+' : ''}(${m.e}))*${NIN};`).join('') :
    `mb[0]=(z*8+(c1>>5))*${NIN};mb[1]=(${OFF[1]}+z*256+c1)*${NIN};mb[2]=(${OFF[2]}+v)*${NIN};mb[3]=(${OFF[3]}+((c2*31+c1)*7&1023))*${NIN};`);
  s += `${O.l2 ? `Mw=c1*${NM};` : ''}for(S=0,q=0;q<${NM};q++){for(x=0,a=mb[q],i=0;i<${NIN};i++)x+=Wt[a+i]*s[i];mo[q]=x=x>40?40:x<-40?-40:x;S+=Wm[${O.l2 ? 'Mw+' : ''}q]*x}`;
  s += `S=${t - 1}/(1+Math.exp(-S))|1;`;
  // APMs
  s += `x=Math.log(S/(${t}-S))*2+16;x=x<0?0:x>31.99?31.99:x;y=x|0;x-=y;a=v*33+y;c=(v+256*c1)*33+y;` +
    `U=(S/${t}${aw === 1 ? '' : '*' + aw}+${(4 - aw) / 2}*(A1[a]*(1-x)+A1[a+1]*x+A2[c]*(1-x)+A2[c+1]*x))/4*${t}|1;`;
  // sp: the first Lp bytes are the priming text: its bits are read, not decoded (the renormalisation above has nothing to do until then)
  s += mode === 'dec' ? (SP ? `l<Lp?B=Pr.charCodeAt(l)>>Cz-24&1:(B=T%${t}<U,T=T%${t}+(B?U:${t}-U)*(T>>${P + 1})-!B*U);` : `B=T%${t}<U;T=T%${t}+(B?U:${t}-U)*(T>>${P + 1})-!B*U;`)
    : `${SP ? 'l<Lp||' : ''}Y.push(U);B=Z[l]>>Math.clz32(v)-24&1;`;
  s += `A1[a]+=(B-A1[a])*(1-x)/${A.r1};A1[a+1]+=(B-A1[a+1])*x/${A.r1};A2[c]+=(B-A2[c])*(1-x)/${A.r2};A2[c+1]+=(B-A2[c+1])*x/${A.r2};`;
  if (O.em) s += `Er+=(Math.abs(B-U/${t})-Er)*.05;`;
  // updates: layer 1 against each mixer's own output, layer 2 against the mixed probability
  s += `for(y=B-S/${t},q=0;q<${NM};q++){for(x=${O.fe ? `((B-(j=1/(1+Math.exp(-mo[q]))))+(j-S/${t})*${O.fe})` : '(B-1/(1+Math.exp(-mo[q])))'}*bo${O.sb ? `*(1+${O.sb[0]}/(1+(Sc[mb[q]/${NIN}]=Sc[mb[q]/${NIN}]+1)/${O.sb[1]}))` : ''},a=mb[q],i=${O.ue ? `x*x<${+((O.ue / O.lr) ** 2).toPrecision(2)}?${NIN}:0` : 0};i<${NIN};i++)Wt[a+i]+=s[i]*x;Wm[${O.l2 ? 'Mw+' : ''}q]+=mo[q]*y/${O.lr2}}`;
  if (O.pk) {
    s += `for(i=0;i<${n};i++)a=F[i],c=a*2+4,D[a]+=(B*65536-D[a]<<13)/((K[c]+=K[c]<${O.mc})+1/${O.mbc})>>13;`;
    if (O.dual) s += `for(i=0;i<${nd};i++)a=F[i<${nh}?i:${nh + 1}]+1,c=a*2+3,D[a]+=(B*65536-D[a])/((K[c]+=K[c]<${O.dual})+1.5)|0;`;
    if (O.hist) s += `for(i=0;i<${nd};i++)a=F[i<${nh}?i:${nh + 1}]*2+6,q=X[i],sm[q]+=(B-sm[q])/((sn[q]+=sn[q]<${O.hist})+.5),q=K[a],q=q?q*2+B:2+B,K[a]=q>255?q&127|128:q;`;
  } else {
  s += `for(i=0;i<${n};i++)a=F[i],p[a]+=(B*${1 << P}-p[a]<<${29 - P})/((k[a]+=k[a]<${O.mc})+1/${O.mbc})>>${29 - P};`;
  if (O.dual) s += `for(i=0;i<${nd};i++)a=F[i<${nh}?i:${nh + 1}],p2[a]+=(B*65536-p2[a])/((k2[a]+=k2[a]<${O.dual})+1.5)|0;`;
  if (O.hist) s += `for(i=0;i<${nd};i++)a=F[i<${nh}?i:${nh + 1}],q=X[i],sm[q]+=(B-sm[q])/((sn[q]+=sn[q]<${O.hist})+.5),q=hb[a],q=q?q*2+B:2+B,hb[a]=q>255?q&127|128:q;`;
  }
  if (O.m2) s += `pm[M2i]+=(B-pm[M2i])/((km[M2i]+=km[M2i]<255)+.5);`;
  if (O.rn) s += `for(i=0;i<${nh};i++)q=RQ[i],rm[q]+=(B-rm[q])/${O.rn.r};`;
  s += `v=v*2+B}o[l]=v-256}`;
  return s;
}

// prime (O.sp): the text the model runs over before the payload (primeText of the decoder). ASCII only: the page reads it back from a JS string.
export function encode(bytes, O, prime = '') {
  O = { ...DEF, ...O };   // encode() and body() both expand the presets
  const Y = [];
  if (O.sp && /[^\x00-\x7f]/.test(prime)) throw new Error('sardine: the priming text must be ASCII');
  new Function('Z', 'Y', 'Pr', body(O, bytes.length, 'enc'))(O.sp ? Buffer.concat([Buffer.from(prime, 'latin1'), bytes]) : bytes, Y, prime);
  const bits = new Uint8Array(bytes.length * 8);
  for (let i = 0, b = 0; i < bytes.length; i++) for (let j = 7; j >= 0; j--) bits[b++] = (bytes[i] >> j) & 1;
  return Buffer.from(ransEncode(bits, Y, { radix: nsym(O), scaleBits: O.P + 1 }).map(digit2byte(O)));
}

// the decoder program (deflated into the page): base-254 digits from #j through M (built by the loader), then the parts
// blob i is assigned to W<i> inside the decoder closure: no local of the body may be named W<digit> (it would shadow it)
// xf (transforms, see xform.mjs): part 1 is the inverse transform, a function body over J that returns J. Blobs follow it.
export function decoderJS(O, lens, tail = '(0,eval)(J)', xf = false) {
  const L = lens.reduce((a, b) => a + b, 0);
  const b = body(O, L, 'dec');
  if (/\b(W\d|J)\b/.test(b)) throw new Error('sardine: the decoder body declares a name the page exports (W<n> or J)');
  // sp: the closure is kept in the global P, so the body can read its own source (P+'') as the priming text. (A named function expression,
  // `function Pf(){..}`, is as short but decoded strong 2 pages 1.7x slower in Chrome 160; the arrow is as fast as without sp.)
  let s = `${O?.raw ? '' : `I=[...j.text].map(c=>M[c]-(M[c]>13)${O?.nul ? '' : '-1'});`}(${O?.sp ? 'P=' : ''}()=>{${b}`;
  let off = 0;
  // sp: o holds the priming text first, so every part starts Lp later; the last part runs to the end of o
  const rg = (a, len, last) => (O?.sp ? (last ? (a ? `Lp+${a}` : 'Lp') : `${a ? `Lp+${a}` : 'Lp'},Lp+${a + len}`) : `${a},${a + len}`);
  lens.forEach((len, i) => {
    const last = i === lens.length - 1;
    if (!i) s += `J=new TextDecoder().decode(o.subarray(${rg(0, len, last)}));`;
    else if (xf && i === 1) s += `J=Function("J",new TextDecoder().decode(o.subarray(${rg(off, len, last)})))(J);`;
    else s += `W${i - 1 - !!xf}=o.slice(${rg(off, len, last)});`;
    off += len;
  });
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

// the priming text the page's decoder reads (sp): the source of its closure `()=>{...}`, which the decoder keeps in P
export function primeText(dec, O) {
  if (!O.sp) return '';
  const a = dec.indexOf('(P=()=>{') + 3, e = dec.lastIndexOf('})()') + 1;
  if (a < 3 || e < a) throw new Error('sardine: no decoder closure to prime on');
  return dec.slice(a, e);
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
function zopfli(buf, iters = ZOPFLI_I) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sardine-z-')), f = path.join(tmp, 'd.js');
  try { fs.writeFileSync(f, buf); return execFileSync('zopfli', ['--deflate', `--i${iters}`, '-c', f], { maxBuffer: 1 << 24 }); } finally { fs.rmSync(tmp, { recursive: true }); }
}
export function deflateClean(js, { useZopfli = false } = {}) {
  useZopfli = useZopfli && hasZopfli;
  let best = null, rawMin = Infinity;
  for (let pad = 0; pad < 64 || (!best && pad < 4096); pad++) {   // a stream of 2.3 KB or more uses nearly every byte value: keep padding until one has a CR-free shift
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

// --fetch: any byte may stand in the page, so the shortest stream is taken as it is
export function deflateRaw(js, { useZopfli = false } = {}) {
  const cands = [];
  for (const pad of BPADS) {
    const buf = Buffer.from(pad + js, 'latin1');
    if (useZopfli && hasZopfli) cands.push(zopfli(buf, pad ? 15 : ZOPFLI_I));
    for (const level of [9, 8, 7, 6]) for (const memLevel of [9, 8]) for (const strategy of [0, 1]) cands.push(zlib.deflateRawSync(buf, { level, memLevel, strategy }));
  }
  const z = cands.filter((c) => !hazard(c)).sort((a, b) => a.length - b.length)[0];
  if (!z || zlib.inflateRawSync(z).toString('latin1').replace(/^[; \n]+/, '') !== js) throw new Error('sardine: no usable deflate stream found');
  return { z, pg: z, K: 0 };
}

// --fetch: the page fetches itself as bytes (as compeko and fetchcrunch do), so the charset it is served with does not matter.
// The coded bytes start at `at`, the deflated decoder is the last `n` bytes. The decoder reads the digits from the global I
export const fetchLoader = (at, n) => `<svg onload="fetch\`#\`.then(t=>t.bytes()).then(t=>new Response(new Blob([(I=t.slice(${at})).slice(-${n})])` +
  `.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text()).then(eval)">`;

// Strong 2 (O.kb): when one CR-free shift does not fit the whole stream (a deflate stream of 2 to 3 KB uses every byte value about 99 times
// in 100), the shift depends on the position. The loader counts with `b` (256 after the table loop, so it needs no counter of its own;
// the position is b - 256) and picks the shift by `b++>>sh` (blocks of 2^sh bytes) or `b++%n` (n interleaved classes). A class or block
// needs a byte value that does not occur in it: two classes of 1.4 KB have one about half the time, three of 0.9 KB nearly always, and a
// shift costs 1 to 3 digits. The search takes the cheapest page: every candidate stream (zopfli, zlib settings, a few paddings that
// change the stream) x every selector, the loader's real length counted. A single shift for the whole stream (3 B) wins whenever the
// stream has one, which is luck of about 1 % per stream.
const BPADS = ['', ';', ' ', '\n', ';;', '; ', ';\n'];
const SELECTORS = [...[13, 12, 11, 10, 9].map((sh) => ({ sel: `>>${sh}`, cls: (p) => (p + 256) >> sh })), ...[2, 3, 4, 5, 6].map((n) => ({ sel: n === 2 ? '&1' : `%${n}`, cls: (p) => (p + 256) % n }))];
export function deflateBlocks(js, { useZopfli = false } = {}) {
  useZopfli = useZopfli && hasZopfli;
  const cands = [];   // [z, src]
  BPADS.forEach((pad, pi) => {
    const src = pad + js, buf = Buffer.from(src, 'latin1');
    if (useZopfli) for (const it of pi ? [15] : [15, ZOPFLI_I]) {   // the full iteration count for the plain text, a quick one for the paddings (30 ms, about 2 B longer)
      const z = zopfli(buf, it);
      if (zlib.inflateRawSync(z).toString('latin1') !== src) throw new Error('sardine: the zopfli stream does not round-trip');
      cands.push([z, src]);
    }
    for (const level of [9, 8]) for (const memLevel of [9, 8]) cands.push([zlib.deflateRawSync(buf, { level, memLevel }), src]);
  });
  let best = null;
  const lim = () => (best ? best.cost : Infinity);
  for (const [z, src] of cands) {
    if (z.length >= lim()) continue;
    for (const { sel, cls } of SELECTORS) {
      const cl = Array.from(z, (_, p) => cls(p)), nb = Math.max(...cl) + 1, has = Array.from({ length: nb }, () => new Uint8Array(256));
      if (nb > 12) continue;
      z.forEach((x, p) => { has[cl[p]][x] = 1; });
      const free = has.map((h) => KS.filter((K) => !h[(13 + K) & 255]).sort((x, y) => kCost(x) - kCost(y) || x - y));
      if (free.some((f) => !f.length)) continue;
      for (let tryN = 0; tryN < 40; tryN++) {   // a script hazard in the shifted bytes: take other shifts
        const K = free.map((f, j) => f[(tryN * (j + 1)) % f.length]), pg = Buffer.from(z.map((x, p) => (x - K[cl[p]]) & 255));
        if (hazard(pg)) continue;
        const k = nb === 1 ? K[0] : K, cost = z.length + loader(k, sel).length;
        if (cost < lim()) best = { z, pg, K: k, sh: nb === 1 ? undefined : sel, src, cost };
        break;
      }
    }
  }
  if (!best) throw new Error('sardine: no CR-free block shifts found');
  return best;
}

// the page loader: builds M (page char -> byte; U+FFFD is a NUL the parser replaced), inflates #k and runs it
// K: one shift for the whole stream, or (strong 2) an array of shifts, one per class; sh: the class selector `>>10`, `%3`, `&1` (a number n means `>>n`)
// (a two-class table is written as the shorter of `(sel?B:A)` and `[A,B][sel]`; the class index is b++ at the position 256 + p)
export const loader = (K, sh) => {
  const sel = typeof sh === 'number' ? `>>${sh}` : sh, t = Array.isArray(K) ? K : null;
  const shift = !t ? (K ? `+${K}` : '') : t.length === 2 && /^(>>|&)/.test(sel) ? `+(b++${sel}?${t[1]}:${t[0]})` : `+[${t}][b++${sel}]`;
  return `for(d=new TextDecoder('windows-1252'),M={'\\ufffd':0},b=0;b<256;b++)M[d.decode(new Uint8Array([b]))]=b;` +
    `new Response(new Blob([new Uint8Array([...k.text].map(c=>M[c]${shift}))]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text().then(eval)`;
};
