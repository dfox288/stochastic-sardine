// Name search, part 2: hill climbing over name swaps, scored by what the coder really produces.
//
//   searchNames(js, { params, rounds, workers, log, seed }) -> { js, map, before, after, rounds, ms }
//
// One round draws `workers` candidates (a swap of two names, drawn from the more often used ones), codes each in its own thread
// (the whole coder, nothing modelled), and keeps the best if it is smaller than the current text. The candidate score is the
// coded size of the JS part alone; the page bytes are measured by packBig afterwards. Deterministic for a given seed.
import os from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { DEF, encode } from './sardine.mjs';
import { autoCb } from './big.mjs';
import { scan, applyEdits, swap, canon } from './names.mjs';

const SELF = new URL(import.meta.url);

// ---- the scoring thread ----
if (!isMainThread && workerData?.nameSearch) {
  const { src, params, cb, extraWords } = workerData;
  const sc = await scan(src, { extraWords });
  const edits = [...(sc.js?.edits || []), ...(sc.glsl?.edits || [])];
  const O = { ...DEF, cb, ...params };
  parentPort.on('message', ({ id, map }) => {
    parentPort.postMessage({ id, size: encode(Buffer.from(applyEdits(src, edits, map)), O).length });
  });
}

// a small deterministic generator (mulberry32), so a search with the same seed draws the same candidates
const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// apply a stored map (from a search) to a text; names the program does not have are ignored, and a map that is not a bijection is refused
export async function renameWith(js, map, { extraWords = [] } = {}) {
  const src = Buffer.from(js).toString('utf8'), sc = await scan(src, { extraWords });
  const m = {};
  for (const kind of ['js', 'glsl']) {
    const have = new Set(sc[kind]?.names || []), mk = {};
    for (const [k, v] of Object.entries(map[kind] || {})) if (have.has(k) && have.has(v)) mk[k] = v;
    const vals = new Set(Object.values(mk));
    if (vals.size !== Object.keys(mk).length || Object.keys(mk).some((k) => !vals.has(k))) throw new Error('names: the stored map does not fit this program (re-run the search)');
    if (Object.keys(mk).length) m[kind] = mk;
  }
  const out = applyEdits(src, [...(sc.js?.edits || []), ...(sc.glsl?.edits || [])], m);
  if ((await canon(out)) !== (await canon(src))) throw new Error('names: the renaming changed the program structure');
  return { js: Buffer.from(out), map: m };
}

export async function searchNames(js, { params = {}, rounds = 20, workers, log = () => {}, seed = 1, topK = 60, nBytes, extraWords = [] } = {}) {
  const t0 = Date.now(), src = Buffer.from(js).toString('utf8');
  let sc;
  try { sc = await scan(src, { extraWords }); } catch (e) {
    if (e?.status !== undefined || /terser|which/i.test(String(e?.message))) { log('names: terser is not on PATH; the name search needs it'); return { js: Buffer.from(js), map: {}, before: 0, after: 0, rounds: 0, ms: 0, pools: [] }; }
    throw e;
  }
  const pools = [['js', sc.js], ['glsl', sc.glsl]].filter(([, p]) => p && p.names.length > 1).map(([kind, p]) => ({ kind, names: [...p.names].sort((a, b) => p.count.get(b) - p.count.get(a)) }));
  for (const n of sc.notes) log('names: ' + n);
  if (!pools.length) { log('names: nothing to search (no movable names found)'); return { js: Buffer.from(js), map: {}, before: 0, after: 0, rounds: 0, ms: 0, pools: [] }; }
  log(`names: ${sc.js ? sc.js.names.length : 0} JS names, ${sc.glsl ? sc.glsl.names.length : 0} GLSL names (${sc.glsl ? sc.glsl.spans : 0} GLSL strings)`);
  const nw = Math.max(1, workers || Math.min(8, os.availableParallelism?.() || os.cpus().length));
  const cb = params.cb ?? autoCb(nBytes ?? Buffer.byteLength(src));
  const ws = Array.from({ length: nw }, () => new Worker(SELF, { workerData: { nameSearch: 1, src, params, cb, extraWords } }));
  const pend = new Map();
  let nid = 0;
  ws.forEach((w) => w.on('message', (r) => pend.get(r.id)(r.size)));
  const evalMap = (wi, map) => new Promise((res) => { const id = nid++; pend.set(id, res); ws[wi].postMessage({ id, map }); });
  const rnd = rng(seed), pick = (n) => Math.floor(rnd() * n);
  let best = {}, bestSize = await evalMap(0, best);
  const before = bestSize;
  log(`names: start ${before} B (coded JS)`);
  let done = 0, combo = null;
  try {
    for (let r = 0; r < rounds; r++) {
      const cands = Array.from({ length: nw }, () => {
        const pl = pools[pools.length > 1 && rnd() < 0.5 ? 1 : 0], pool = pl.names, kind = pl.kind, k = Math.min(pool.length, topK);
        const a = pool[pick(k)], b = pool[pick(Math.min(pool.length, k * 2))];
        return a === b ? null : { kind, a, b, map: swap(best, kind, a, b) };
      });
      if (combo) cands[0] = combo;   // the swaps that helped last round and touch no common name, applied together
      combo = null;
      const sizes = await Promise.all(cands.map((c, i) => (c ? evalMap(i, c.map) : Promise.resolve(Infinity))));
      done = r + 1;
      const order = sizes.map((z, i) => i).filter((i) => sizes[i] < bestSize).sort((x, y) => sizes[x] - sizes[y]);
      if (!order.length) continue;
      const bi = order[0];
      bestSize = sizes[bi]; best = cands[bi].map;
      log(`names: round ${r + 1}: ${bestSize} B (${bestSize - before})`);
      // the other helping swaps on names not touched by the winner: try them together next round (their gains add up when they do not interact)
      if (!cands[bi].swaps) cands[bi].swaps = [[cands[bi].kind, cands[bi].a, cands[bi].b]];
      const used = new Set(cands[bi].swaps.flatMap(([kd, a, b]) => [kd + a, kd + b])), more = [];
      for (const i of order.slice(1)) {
        const c = cands[i];
        if (!c || c.swaps || used.has(c.kind + c.a) || used.has(c.kind + c.b)) continue;
        used.add(c.kind + c.a); used.add(c.kind + c.b); more.push([c.kind, c.a, c.b]);
      }
      if (more.length) { let m = best; for (const [kd, a, b] of more) m = swap(m, kd, a, b); combo = { kind: more[0][0], a: more[0][1], b: more[0][2], map: m, swaps: more }; }
    }
  } finally { await Promise.all(ws.map((w) => w.terminate())); }
  const edits = [...(sc.js?.edits || []), ...(sc.glsl?.edits || [])];
  const out = applyEdits(src, edits, best);
  // the proof: the renamed program has the same canonical form as the input
  if (Object.keys(best.js || {}).length + Object.keys(best.glsl || {}).length && (await canon(out)) !== (await canon(src))) throw new Error('names: the renaming changed the program structure (please report this with the input)');
  return { js: Buffer.from(out), map: best, before, after: bestSize, rounds: done, ms: Date.now() - t0, pools: pools.map((p) => p.names.length) };
}
