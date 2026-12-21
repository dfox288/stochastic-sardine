// Name search: what may move, that a renaming keeps the program, and the whole path through packBig (needs terser on PATH).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { scan, applyEdits, swap, canon, hasTerserLib } from '../src/names.mjs';
import { packBig, decodeBigPage, searchNames, renameWith } from '../src/index.mjs';

const SRC = '(()=>{const a=1,b=2,Math2=3;function f(c,d){return c*a+d*b+Math.max(c,d)+Math2}const g="uniform vec3 AB;uniform float u_t;void main(){float x=AB.x*u_t;vec3 Q=vec3(x);gl_FragColor=vec4(Q,1.);}";const h=gl.getUniformLocation(p,"u_t");out(f(1,2),g.length,h)})();';
const run = (src) => { const log = []; vm.runInNewContext(src, { gl: { getUniformLocation: (p, n) => n }, p: 0, out: (...a) => log.push(a.join(',')) }); return log.join(';'); };
const have = hasTerserLib();

test('scan finds JS names and GLSL names, and keeps swizzles, builtins and names the JS reads by text', { skip: !have }, async () => {
  const sc = await scan(SRC);
  assert.deepEqual([...sc.js.names].sort(), ['Math2', 'a', 'b', 'c', 'd', 'f', 'g', 'h'].sort());
  assert.deepEqual([...sc.glsl.names].sort(), ['AB', 'Q']);   // x is a swizzle letter, u_t is looked up by text, gl_FragColor and vec3 are builtins
});

test('a swap keeps the program and its structure', { skip: !have }, async () => {
  const sc = await scan(SRC), edits = [...sc.js.edits, ...sc.glsl.edits];
  const out = applyEdits(SRC, edits, swap(swap({}, 'js', 'a', 'b'), 'glsl', 'AB', 'Q'));
  assert.notEqual(out, SRC);
  assert.equal(run(out), run(SRC));
  assert.equal(await canon(out), await canon(SRC));
  assert.ok(out.includes('uniform vec3 Q;') && out.includes('vec3 AB=vec3(x)'));
});

test('a renaming that breaks structure is told apart', { skip: !have }, async () => {
  const bad = SRC.replace('c*a+d*b', 'c*a+d*a');   // b is no longer used where it was
  assert.notEqual(await canon(bad), await canon(SRC));
});

test('the search runs through packBig, the page decodes to the renamed program, and the map re-applies', { skip: !have }, async () => {
  const r = await packBig(SRC, [], { strong: 3, search: 3, workers: 2, params: { cb: 16 } });
  const d = decodeBigPage(r.page);
  const js = d.js.toString('utf8');
  assert.equal(await canon(js), await canon(SRC));
  assert.equal(run(js), run(SRC));
  if (r.names) { const again = await renameWith(SRC, r.names); assert.equal(again.js.toString('utf8'), js); }
});

test('a name the program also uses as a free global (the canvas element by id) is never moved', { skip: !have }, async () => {
  const src = '(()=>{const f=(c,d)=>c+d,e=2;c.title=f(e,3)})();';   // `c` the parameter and `c` the global canvas: another name taking `c` would capture c.title
  const sc = await scan(src);
  assert.ok(!sc.js.names.includes('c'), 'c is excluded');
  assert.ok(sc.js.names.includes('f') && sc.js.names.includes('e'));
});

// Three things the bench inputs showed (each made the structure check throw before the fix)
test('JS names and GLSL names are separate name spaces', { skip: !have }, async () => {
  const src = '(()=>{const e=1,a=2;const g="float e=1.;void main(){float a=e;gl_FragColor=vec4(a);}";out(e+a,g.length)})();';
  const sc = await scan(src), edits = [...sc.js.edits, ...sc.glsl.edits];
  const out = applyEdits(src, edits, swap({}, 'js', 'e', 'a'));   // moves the JS e and a only
  assert.ok(out.includes('float e=1.;void main(){float a=e;'), 'the GLSL text is untouched');
  assert.equal(await canon(out), await canon(src));
});

test('a one-letter name that is the first letter of async: the arrow parameter is found by its own position', { skip: !have }, async () => {
  const src = '(()=>{const f=async a=>a+1,g=async e=>e*2;out(f,g)})();';
  const sc = await scan(src), out = applyEdits(src, sc.js.edits, swap({}, 'js', 'a', 'e'));
  assert.equal(out, '(()=>{const f=async e=>e+1,g=async a=>a*2;out(f,g)})();');
});

test('a template literal\'s ${expressions} are JS and do not make a name read by text', { skip: !have }, async () => {
  const src = '(()=>{const i=1,a=2;const g="float i=1.;void main(){gl_FragColor=vec4(i);}";out(`${a} items`,i,g)})();';
  const sc = await scan(src), out = applyEdits(src, sc.js.edits, swap({}, 'js', 'a', 'i'));
  assert.deepEqual([...(await scan(out)).glsl.names], [...sc.glsl.names]);
  assert.equal(await canon(out), await canon(src));
});
