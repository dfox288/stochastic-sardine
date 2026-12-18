// Transforms (opt-in, --xform): change what gets coded, with the inverse shipped as a model-coded part of the page.
// Each transform rewrites the JS text J (a string) before coding and contributes code that turns the decoded J back.
// Both are byte-exact: the decoded page is the input byte for byte, and the encoder runs the inverse itself to check it.
//   svg  absolute SVG path data -> chained deltas
//   str  string bodies of 48 characters or more move behind the code
const unused = (J, from) => { for (let c = from; c < 32; c++) if (c !== 9 && c !== 10 && c !== 13 && !J.includes(String.fromCharCode(c))) return c; return -1; };

// ---- svg -------------------------------------------------------------------------------------------------------------
// One walker for both directions. D=1: values -> deltas (encoder), D=0: deltas -> values (decoder; only this one ships).
// Upper-case (absolute) commands: each number against the last absolute number on its axis (x: even index, y: odd; H: x, V: y).
// Lower-case c, s, q (only with rel): each pair against the previous pair of the same segment. Other numbers: unchanged.
// Numbers are handled as integers at scale 1e7 and printed by JS number formatting, which is exact for path coordinates.
// The coded text always has one space between two numbers and writes ".5" (dropping the separators cost ~120 B on Set-A: the
// model's number contexts use them). The decoder writes one of two styles, and only the code an input needs is generated:
//   A  "0.5", one space between numbers (Figma)             B  ".5", a space only where two numbers would run together (SVGO)
// With both styles in one input the marker that replaces the leading M tells them apart (A: the lower one).
const svgWalk = (D, { A = 1, B = 0, rel = 1, MB = '' } = {}) => {
  const sp = D || B, both = !D && A && B, compact = 'replace(/^(-?)0\\./,"$1.")', runs = '!(r[0]=="-"||r[0]=="."&&p.includes("."))';
  return `(s=>{let c=[0,0]${rel ? ',g=[0,0],P' : ''},m,n=0${sp ? ',p' : ''}${both ? `,k=s<"${MB}"` : ''};return("M"+s.slice(1)).replace(/[a-zA-Z]|${sp ? ' ?' : ''}-?\\d*\\.?\\d+/g,t=>{` +
    `if(t>"@")return m=t,n=${sp ? 'p=' : ''}0,${rel ? 'P={c:6,s:4,q:4}[t],' : ''}t;` +
    `let x={h:0,H:0,v:1,V:1}[m]??n&1,v=Math.round(t*1e7),r=v;` +
    `if(m<"a")r=${D ? 'v-c[x],c[x]=v' : 'c[x]+=v'};${rel ? `else if(P)n%P<2&&(g[x]=0),r=${D ? 'v-g[x],g[x]=v' : 'g[x]+=v'};` : ''}n++;` +
    (D ? `r=(r/1e7+"").${compact};t=(p?" ":"")+r;p=1;return t`
      : !B ? 'return r/1e7'
        : both ? `r=r/1e7+"";k||(r=r.${compact});t=(p&&(k||${runs})?" ":"")+r;p=r;return t`
          : `r=(r/1e7+"").${compact};t=(p&&${runs}?" ":"")+r;p=r;return t`) + '})})';
};
const SVG_REGION = '[^"\'\\\\<]*';   // a path runs to the next quote, backslash or <

function svgForward(J, { rel = 'auto' } = {}) {
  const m1 = unused(J, 1), m2 = m1 < 0 ? -1 : unused(J, m1 + 1);
  if (m2 < 0) return null;
  const MA = String.fromCharCode(m1), MB = String.fromCharCode(m2), F = (src) => new Function('return ' + src)();
  const re = new RegExp(`(\\bd=\\\\?["'])(M${SVG_REGION})`, 'g'), ok = (d) => d.length >= 24 && !/[Aa]/.test(d);   // arcs carry flags and radii: left alone
  // pass 1: which styles occur, and are there relative curves at all
  let hasRel = false; const st = { A: 0, B: 0 }, invA = F(svgWalk(0, { A: 1, B: 0 })), invB = F(svgWalk(0, { A: 0, B: 1 })), fwd1 = F(svgWalk(1));
  const style = (d) => { const t = fwd1(d).slice(1); return invA(MA + t) === d ? 'A' : invB(MA + t) === d ? 'B' : null; };
  for (const m of J.matchAll(re)) if (ok(m[2])) { const k = style(m[2]); if (k) { st[k]++; hasRel ||= /[csq]/.test(m[2]); } }
  if (!st.A && !st.B) return null;
  const o = { A: +!!st.A, B: +!!st.B, rel: rel === 'auto' ? +hasRel : +rel, MB }, fwd = F(svgWalk(1, o)), inv = F(svgWalk(0, o));
  let n = 0;
  const out = J.replace(re, (all, pre, d) => {
    if (!ok(d)) return all;
    const t = fwd(d).slice(1);
    for (const M of [MA, MB]) if ((M === MA ? o.A : o.B) && inv(M + t) === d) { n++; return pre + M + t; }
    return all;                                         // a path the inverse does not reproduce stays as it is
  });
  if (!n) return null;
  const code = `J=J.replace(/${o.A && o.B ? `[${MA}${MB}]` : o.A ? MA : MB}${SVG_REGION}/g,${svgWalk(0, o)});`;
  if (new Function('J', code + 'return J')(out) !== J) return null;
  return { J: out, code, n };
}

// ---- str -------------------------------------------------------------------------------------------------------------
// String bodies of at least `min` characters move behind the code, in their order; a marker stays in their place. The code is
// then coded without long interruptions (its bracket and statement contexts carry on) and the strings (shaders, markup) are
// coded back to back. The scanner is naive (it knows nothing of regex literals or template holes): a wrong span costs
// compression only, since any set of spans is put back exactly.
function strForward(J, min = 48) {
  const m1 = unused(J, 1), m2 = m1 < 0 ? -1 : unused(J, m1 + 1);
  if (m2 < 0) return null;
  const A = String.fromCharCode(m1), B = String.fromCharCode(m2), head = [], tail = [];
  let p = 0, i = 0;
  while (i < J.length) {
    const q = J[i];
    if (q !== '"' && q !== "'" && q !== '`') { i++; continue; }
    let e = i + 1;
    while (e < J.length && J[e] !== q) e += J[e] === '\\' ? 2 : 1;
    if (e >= J.length) break;
    if (e - i - 1 >= min) { head.push(J.slice(p, i + 1), A); tail.push(J.slice(i + 1, e)); p = e; }
    i = e + 1;
  }
  if (!tail.length) return null;
  head.push(J.slice(p));
  return { J: head.join('') + B + tail.join(B), code: `{let a=J.split("${B}"),n=1;J=a[0].replace(/${A}/g,()=>a[n++])}`, n: tail.length };
}

/**
 * @param {Buffer} js  the input JS (UTF-8)
 * @param {{ svg?: boolean, str?: boolean|number }} which   which transforms to apply (applied svg, then str; undone in reverse)
 * @returns {{ js: Buffer, code: Buffer|null, used: object }}  code: the inverse, a function body over J that returns J
 */
export function forward(js, which = {}) {
  let J = js.toString('utf8'), code = '', used = {};
  if (which.svg) { const r = svgForward(J); if (r) { J = r.J; code = r.code; used.svg = r.n; } }
  if (which.str) { const r = strForward(J, which.str === true ? undefined : which.str); if (r) { J = r.J; code = r.code + code; used.str = r.n; } }
  if (!code) return { js, code: null, used };
  // The inverse is coded by the model as its own part after the JS (about a third of what it would cost inside the deflated
  // decoder) and run with Function().
  return { js: Buffer.from(J, 'utf8'), code: Buffer.from(code + 'return J', 'utf8'), used };
}
