// Name search, part 1: which names may be permuted, and applying a permutation.
//
// An intro's identifiers are free to be called anything, so which short name goes where is a free choice the coder has an opinion
// about (a name after `vec3 `, after `(`, after `.`: a name that the model has seen in that place before is cheaper). A permutation
// of the names is a bijection, so the program stays the program; search.mjs picks the permutation by the real coder's size.
//
// Two kinds of names, both found without running anything:
//   js    declared names of the JS (variables, parameters, functions) that are not global: found with terser's scope analysis
//         (terser must be on PATH; without it there is no JS part). A name used as an object shorthand ({a}) or `arguments` stays.
//   glsl  identifiers inside string literals that look like GLSL, kept only when nothing else in the program could refer to them:
//         the name is not a GLSL keyword or builtin, not a swizzle, and appears nowhere in the JS as a property name or inside a
//         string that is not recognised as GLSL (a uniform looked up by name, a name glued together at run time is the one thing that
//         cannot be seen: the page must be run to know).
// A map is { old: new } and must be a bijection over the names it moves; applying it rewrites every declaration and reference.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

let TE = null;
export function hasTerserLib() {
  try { terserRoot(); return true; } catch { return false; }
}
function terserRoot() {
  return fs.realpathSync(execFileSync('which', ['terser'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()).replace(/\/bin\/terser$/, '');
}
async function terser() {
  if (TE) return TE;
  const root = terserRoot();
  await import(root + '/lib/scope.js');
  const { parse } = await import(root + '/lib/parse.js'), { TreeWalker } = await import(root + '/lib/ast.js');
  return (TE = { parse, TreeWalker });
}

// ---- GLSL ----
const WORDS = (s) => new Set(s.split(/\s+/).filter(Boolean));
const RESERVED = WORDS(`attribute const uniform varying break continue do for while if else in out inout float int uint void bool true false
invariant discard return mat2 mat3 mat4 mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 vec2 vec3 vec4 ivec2 ivec3 ivec4
uvec2 uvec3 uvec4 bvec2 bvec3 bvec4 sampler2D sampler3D samplerCube sampler2DShadow samplerCubeShadow sampler2DArray sampler2DArrayShadow
isampler2D isampler3D isamplerCube isampler2DArray usampler2D usampler3D usamplerCube usampler2DArray struct lowp mediump highp precision
layout location centroid flat smooth switch case default main es version define undef ifdef ifndef elif endif error pragma extension line
defined require enable disable warn buffer shared coherent volatile restrict readonly writeonly image2D iimage2D uimage2D
radians degrees sin cos tan asin acos atan sinh cosh tanh asinh acosh atanh pow exp log exp2 log2 sqrt inversesqrt abs sign floor trunc round
roundEven ceil fract mod modf min max clamp mix step smoothstep isnan isinf floatBitsToInt floatBitsToUint intBitsToFloat uintBitsToFloat
packSnorm2x16 unpackSnorm2x16 packUnorm2x16 unpackUnorm2x16 packHalf2x16 unpackHalf2x16 length distance dot cross normalize faceforward
reflect refract matrixCompMult outerProduct transpose determinant inverse lessThan lessThanEqual greaterThan greaterThanEqual equal notEqual
any all not textureSize texture textureProj textureLod textureOffset texelFetch texelFetchOffset textureProjOffset textureLodOffset
textureProjLod textureProjLodOffset textureGrad textureGradOffset textureProjGrad textureProjGradOffset dFdx dFdy fwidth texture2D
texture2DLod texture2DProj textureCube textureCubeLod texture3D texture2DGrad gl_FragColor gl_FragData varying`);
const isReserved = (n) => RESERVED.has(n) || /^(gl_|GL_|__)/.test(n);
const SWIZ = /^[xyzwrgbastpq]{1,4}$/;
// a token: an escape (skipped), a number with its suffix (skipped), an identifier
const TOK = /\\.|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?[a-zA-Z]*|[A-Za-z_]\w*/g;
const looksGlsl = (s) => s.length >= 12 && (/#version|\bvoid\s+\w+\s*\(|\bgl_\w+|\buniform\s+\w+/.test(s) || (/\b(?:vec[234]|float|mat[234]|sampler2D)\b/.test(s) && /[;{}]/.test(s)));

// where the name really starts: terser's position for the single parameter of an arrow function (`async e=>`) is the start of `async`, which
// can begin with the very letter of a one-letter name, so the name must stand alone as a word, else it is the one before `=>`
const isWord = (c) => c !== undefined && /[\w$]/.test(c);
function locate(src, pos, name) {
  if (src.startsWith(name, pos) && !isWord(src[pos + name.length]) && !isWord(src[pos - 1])) return pos;
  const k = src.indexOf(name + '=>', pos);
  return k >= 0 && k - pos < 12 ? k : -1;
}

// ---- scan ----
// Returns what a map needs: the edits (position, length, name) of both kinds, and the name pools with their use counts.
export async function scan(src, { js = true, glsl = true, extraWords = [] } = {}) {
  const { parse, TreeWalker } = await terser();
  const top = parse(src);
  top.figure_out_scope({});
  const defs = new Set(), fixed = new Set(['arguments']), strings = [], props = new Set();
  let evalSeen = false, withSeen = false;
  top.walk(new TreeWalker((n) => {
    if (n.variables) for (const d of n.variables.values()) defs.add(d);
    if (n.thedef && n.name && /^Symbol/.test(n.TYPE) && !n.thedef.undeclared) defs.add(n.thedef);
    if ((n.TYPE === 'ObjectKeyVal' || n.TYPE === 'DestructuredKeyVal') && n.value && n.value.name && n.key === n.value.name && n.value.start.pos === n.start.pos) fixed.add(n.value.name);
    if (n.TYPE === 'Call' && n.expression.name === 'eval') evalSeen = true;
    if (n.TYPE === 'With') withSeen = true;
    if (n.TYPE === 'TemplateSegment' && typeof n.raw === 'string') for (const w of n.raw.matchAll(/[A-Za-z_$][\w$]*/g)) props.add(w[0]);   // the literal parts of a template (not the ${expressions}: those are JS, renamed with it)
    if (n.TYPE === 'String') {   // the token has no end offset: scan to the closing quote
      const a = n.start.pos, q = src[a];
      if (q === '"' || q === "'") { let e = a + 1; while (e < src.length && src[e] !== q) e += src[e] === '\\' ? 2 : 1; strings.push({ a, b: e + 1 }); }
    }
    if ((n.TYPE === 'Dot' || n.TYPE === 'DotHash') && typeof n.property === 'string') props.add(n.property);
    if (/^(ObjectKeyVal|ObjectGetter|ObjectSetter|ConciseMethod|DestructuredKeyVal|ClassProperty)$/.test(n.TYPE) && typeof n.key === 'string') props.add(n.key);
  }));
  const out = { js: null, glsl: null, notes: [] };
  // strings: the ones that look like GLSL are spans (their words are GLSL names); in every other string, in template literals, in property
  // names and in the HTML head, a word may be a reference to a name by text (window.x, getUniformLocation('x'), an onclick attribute)
  const spans = [], other = new Set([...props, ...extraWords]);
  for (const s of strings) {
    const q = src[s.a];
    if ((q !== '"' && q !== "'") || src[s.b - 1] !== q) continue;
    const body = src.slice(s.a + 1, s.b - 1);
    if (glsl && looksGlsl(body)) spans.push({ a: s.a + 1, b: s.b - 1 });
    else for (const m of body.matchAll(/[A-Za-z_$][\w$]*/g)) other.add(m[0]);
  }
  // JS: declared, not global
  if (js) {
    if (evalSeen || withSeen) out.notes.push('the program uses eval or with: JS names are left alone');
    else {
      // a name that is free somewhere (an undeclared global like Math, a fixed name, a global-scope declaration something may refer to by text) is never moved or moved to:
      // another name taking it would capture those references
      const blocked = new Set([...fixed, ...top.globals.keys(), ...[...defs].filter((d) => (d.global || d.undeclared) && other.has(d.name)).map((d) => d.name)]);
      const cnt = new Map(), edits = [], seenAt = new Set();
      for (const d of defs) {
        if (blocked.has(d.name)) continue;
        for (const q of [...d.orig, ...d.references]) {
          const pos = locate(src, q.start.pos, d.name);
          if (pos < 0) throw new Error(`names: position mismatch for ${d.name} at ${q.start.pos}`);
          if (seenAt.has(pos)) continue;
          seenAt.add(pos);
          edits.push({ pos, len: d.name.length, name: d.name, k: 'js' });
          cnt.set(d.name, (cnt.get(d.name) || 0) + 1);
        }
      }
      // two declarations of one name in different scopes are one name for the map (it is a rename of text): fine, the map is by text
      out.js = { edits, count: cnt, names: [...cnt.keys()] };
    }
  }
  // GLSL
  if (glsl) {
    const cnt = new Map(), edits = [], bad = new Set();
    for (const sp of spans) {
      const text = src.slice(sp.a, sp.b);
      let line0 = 0;
      for (const m of text.matchAll(TOK)) {
        const t = m[0];
        if (!/^[A-Za-z_]/.test(t)) continue;
        if (isReserved(t) || SWIZ.test(t) || other.has(t)) { bad.add(t); continue; }
        edits.push({ pos: sp.a + m.index, len: t.length, name: t, k: 'glsl' });
        cnt.set(t, (cnt.get(t) || 0) + 1);
      }
    }
    // a name that is both usable and a reserved or swizzle-looking token elsewhere cannot happen (the test is by text), but a name seen as
    // a string the program uses ('other') must not be moved anywhere in GLSL either: it was dropped above on every occurrence.
    out.glsl = { edits, count: cnt, names: [...cnt.keys()], spans: spans.length };
  }
  out.props = props; out.other = other;   // words the program may read by text (for diagnostics)
  return out;
}

// the program with a map applied: edits of both kinds on one text, back to front. A map is { js: { old: new }, glsl: { old: new } }: the two
// kinds are separate name spaces (a JS variable `a` and a GLSL local `a` are unrelated and may be moved differently)
export function applyEdits(src, edits, map) {
  const to = (e) => map[e.k]?.[e.name];
  const sorted = edits.filter((e) => to(e) !== undefined && to(e) !== e.name).sort((a, b) => b.pos - a.pos);
  let out = src;
  for (const e of sorted) out = out.slice(0, e.pos) + to(e) + out.slice(e.pos + e.len);
  return out;
}

// swap two names of one kind in a map (keeps it a bijection)
export function swap(map, kind, a, b) {
  const m = { ...(map[kind] || {}) }, ia = m[a] ?? a, ib = m[b] ?? b;
  m[a] = ib; m[b] = ia;
  for (const k of [a, b]) if (m[k] === k) delete m[k];
  return { ...map, [kind]: m };
}

// ---- proof that a renaming changed no structure ----
// The program with every movable name replaced by the order of its first appearance (JS names per declaration, GLSL names per text):
// two texts with the same canonical form differ only by a consistent renaming of those names.
export async function canon(src) {
  const sc = await scan(src);
  let out = src;
  const ids = new Map(), tag = (kind, name) => { const k = kind + name; if (!ids.has(k)) ids.set(k, '\u0001' + kind + ids.size + '\u0002'); return ids.get(k); };
  const edits = [];
  if (sc.js) {
    // per declaration: scan() merged by text, canon must not (two scopes may reuse a name): use terser again for the definition identity
    const { parse, TreeWalker } = await terser();
    const top = parse(src); top.figure_out_scope({});
    const defs = new Set();
    top.walk(new TreeWalker((n) => { if (n.variables) for (const d of n.variables.values()) defs.add(d); if (n.thedef && n.name && /^Symbol/.test(n.TYPE) && !n.thedef.undeclared) defs.add(n.thedef); }));
    const names = new Set(sc.js.names), seenAt = new Set(), per = [];
    for (const d of defs) {
      if (!names.has(d.name)) continue;
      for (const q of [...d.orig, ...d.references]) {
        const pos = locate(src, q.start.pos, d.name);
        if (pos < 0) throw new Error(`names: position mismatch for ${d.name} at ${q.start.pos}`);
        if (seenAt.has(pos)) continue;
        seenAt.add(pos); per.push({ pos, len: d.name.length, def: d });
      }
    }
    per.sort((a, b) => a.pos - b.pos);
    const dmap = new Map();
    for (const e of per) { if (!dmap.has(e.def)) dmap.set(e.def, '\u0001j' + dmap.size + '\u0002'); edits.push({ pos: e.pos, len: e.len, to: dmap.get(e.def) }); }
  }
  if (sc.glsl) {
    const order = [...sc.glsl.edits].sort((a, b) => a.pos - b.pos);
    for (const e of order) edits.push({ pos: e.pos, len: e.len, to: tag('g', e.name) });
  }
  edits.sort((a, b) => b.pos - a.pos);
  for (const e of edits) out = out.slice(0, e.pos) + e.to + out.slice(e.pos + e.len);
  return out;
}
