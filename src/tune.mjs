// Per-input parameter searches. Every tuned value is a constant inside the shipped decoder, so the score counts it.
//   big mode:   coordinate search over SPACE (big.mjs), score = coded bytes + deflated decoder
//   js13k mode: seeded hill climbing over contexts, rates, features and weight sets, score = the segmented zip
import { makePool } from './pool.mjs';
import os from 'node:os';
import { SPACE, LP_CANDIDATES } from './big.mjs';
import { DEF as DEF13 } from './sardine13k.mjs';

const SCORES = new URL('./scores.mjs', import.meta.url);
const set = (o, p, v) => { o = structuredClone(o); const k = p.split('.'); let x = o; for (const q of k.slice(0, -1)) x = x[q]; x[k.at(-1)] = v; return o; };
const get = (o, p) => p.split('.').reduce((x, q) => x?.[q], o);

export async function tuneBig(bytes, lens, base, { rounds = 2, workers, log = () => {}, space = SPACE } = {}) {
  const pool = makePool({ module: SCORES, fn: 'big', input: { bytes, lens }, workers });
  try {
    let best = structuredClone(base), bestSize = await pool.score(best);
    log(`tune: start ${bestSize}`);
    for (let r = 0; r < rounds; r++) {
      let any = false;
      for (const [p, cs0] of Object.entries(space)) {
        if (p.includes('.') && typeof get(best, p.slice(0, p.lastIndexOf('.'))) !== 'object') continue;   // the option this one belongs to was dropped
        const cur = get(best, p), cands = typeof cs0 === 'function' ? cs0(best) : cs0;   // a function: candidates that depend on the current best (drop-one lists)
        const cs = cands.filter((c) => JSON.stringify(c) !== JSON.stringify(cur));
        const sizes = await Promise.all(cs.map((c) => pool.score(set(best, p, c))));
        let bi = -1;
        sizes.forEach((z, i) => { if (z < bestSize - 0.5) { bestSize = z; bi = i; } });
        if (bi >= 0) { best = set(best, p, cs[bi]); any = true; log(`tune: ${p} = ${JSON.stringify(cs[bi])} -> ${bestSize}`); }
      }
      if (!any) break;
    }
    if (!best.boost) delete best.boost;
    return best;
  } finally {
    await pool.close();
  }
}

// The loc preset (strong 4) treats two bracket depths as block and function level (lp). Which depths those are is a property of how the input
// is wrapped, so every candidate is packed once and the smallest wins (on a tie the earlier one). The winner is written into the params.
export async function findScopes(bytes, lens, O, { workers, log = () => {} } = {}) {
  const pool = makePool({ module: SCORES, fn: 'big', input: { bytes, lens }, workers: workers || Math.min(LP_CANDIDATES.length, 4, os.availableParallelism?.() || os.cpus().length) });
  try {
    const sizes = await Promise.all(LP_CANDIDATES.map((lp) => pool.score({ ...O, lp: [...lp] })));
    let bi = 0;
    sizes.forEach((z, i) => { if (z < sizes[bi]) bi = i; });
    if (!Number.isFinite(sizes[bi])) throw new Error('sardine: no scope depths could be scored');
    log(`scopes: lp = ${JSON.stringify(LP_CANDIDATES[bi])} (${sizes.map((z, i) => `${LP_CANDIDATES[i].join('/')} ${z}`).join(', ')})`);
    return [...LP_CANDIDATES[bi]];
  } finally {
    await pool.close();
  }
}

// ---- js13k
const POOL = [];   // candidate contexts: up to 4 byte offsets from 1..9 (digit strings, highest offset first)
for (let m = 1; m < 512; m++) { const b = []; for (let j = 8; j >= 0; j--) if (m >> j & 1) b.push(j + 1); if (b.length <= 4) POOL.push(b.join('')); }
const MX = [[['0', 1]], [['0', 1], ['v', 128]], [['0', 1], ['c', 128]], [['0', 1], ['v', 128], ['c', 128]], [['0', 1], ['v', 128], ['c', 128], ['!!A', 2]],
  [['0', 1], ['v', 128], ['c', 128], ['~~o[l-2]', 128]], [['v', 128], ['c', 128]], [['0', 1], ['v', 128], ['c', 128], ['b<7?b:7', 8]]];
const SELS = [['0', 1], ['v', 128], ['c', 128], ['~~o[l-2]', 128], ['!!A', 2], ['b<7?b:7', 8], ['c>>4', 8], ['v>15', 2]];

function moves(rnd) {
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  return [pick, [
    (O) => { const s = [...O.sel]; s[Math.floor(rnd() * s.length)] = pick(POOL); return { ...O, sel: s }; },
    (O) => { const s = [...O.sel]; s[1 + Math.floor(rnd() * (s.length - 1))] = pick(POOL); return { ...O, sel: s }; },
    (O) => (O.sel.length < 15 ? { ...O, sel: [...O.sel, pick(POOL)] } : O),
    (O) => { if (O.sel.length < 4) return O; const s = [...O.sel]; s.splice(1 + Math.floor(rnd() * (s.length - 1)), 1); return { ...O, sel: s }; },
    (O) => ({ ...O, lr: Math.round(O.lr * pick([0.7, 0.85, 1.15, 1.4])) }),
    (O) => ({ ...O, mc: Math.max(1, Math.min(30, O.mc + pick([-2, -1, 1, 2]))) }),
    (O) => ({ ...O, mb: pick([2, 4, 5, 10, 20, 40]) }),
    (O) => ({ ...O, w0: pick([0, 0.15, 0.3, 0.5]) }),
    (O) => ({ ...O, word: 1 - O.word }),
    (O) => ({ ...O, br: 1 - O.br }),
    (O) => ({ ...O, match: 1 - O.match }),
    (O) => ({ ...O, mcap: pick([3, 7, 15, 31]) }),
    (O) => ({ ...O, apm: 1 - O.apm }),
    (O) => ({ ...O, ar: pick([20, 50, 100]) }),
    (O) => ({ ...O, boost: pick([0, [2, 3e4], [4, 1e4], [1, 1e4]]) }),
    (O) => ({ ...O, mx: pick(MX), mode: pick(['sum', '2l']) }),
    (O) => ({ ...O, lr2: pick([300, 1000, 3000]) }),
    (O) => (O.mode === '2l' ? { ...O, fe: pick([0, 0.5, 1]) } : O),   // fe only does anything in the two-layer mixer
    (O) => ({ ...O, dual: pick([0, 0, 16, 32, 64]) }),
    (O) => ({ ...O, q: 1 - O.q }),
    (O) => ({ ...O, mx: pick(MX) }),
    (O) => {   // toggle one weight-set selector
      const S = pick(SELS), has = O.mx.some(([e]) => e === S[0]);
      const mx = has ? O.mx.filter(([e]) => e !== S[0]) : [...O.mx, S];
      return mx.length ? { ...O, mx, br: S[0].includes('b') && !has ? 1 : O.br } : O;
    },
  ]];
}

export const JS13K_START = { ...DEF13, w0: 0 };

export async function tuneJs13k(input, base = JS13K_START, { evals = 600, seed = 1, workers, log = () => {} } = {}) {
  const pool = makePool({ module: SCORES, fn: 'js13k', input, workers });
  let s = seed >>> 0 || 1;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  const [pick, M] = moves(rnd);
  try {
    let best = { ...base }, bs = await pool.score(best), done = 0;
    delete best.b7;
    log(`tune: start ${Math.floor(bs / 1e6)} B zip`);
    const batch = 8;
    while (done < evals) {
      const cands = [];
      for (let i = 0; i < batch && done + i < evals; i++) {
        let C = pick(M)(best);
        if (rnd() < 0.3) C = pick(M)(C);   // sometimes two moves at once
        cands.push(C);
      }
      done += cands.length;
      const sc = await Promise.all(cands.map((C) => pool.score(C)));
      let bi = -1;
      sc.forEach((z, i) => { if (z < bs) { bs = z; bi = i; } });
      if (bi >= 0) { best = cands[bi]; log(`tune: ${done} evals, ${Math.floor(bs / 1e6)} B zip`); }
    }
    return best;
  } finally {
    await pool.close();
  }
}
