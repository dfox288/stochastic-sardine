// The decoder text holds the length of the coded JS, and its deflate stream needs CR-free page bytes (a shift K, or a table of shifts).
// Whether one cheap shift fits depends on the stream, so on that length. This sweeps the length and prints what the deflated decoder
// plus loader cost on the page (pg + loader bytes) per length: the spread is the "loader lottery".
//   node bench/loader-sweep.mjs [--from -60] [--to 40] [--lens 244474,17000] [--zop] [--terse] [--sardine <sardine.mjs>] [--params <params.json>] [--cb 20]
// (the strong 3 parameters; terser and zopfli off by default: they move every length about the same and cost seconds per call)
import path from 'node:path';
import { STRONG3_PARAMS, autoCb } from '../src/big.mjs';
const a = process.argv.slice(2), opt = (k, d) => { const i = a.indexOf(k); return i < 0 ? d : a[i + 1]; };
const { DEF, decoderJS, deflateBlocks, deflateClean, loader } = await import(path.resolve(opt('--sardine', new URL('../src/sardine.mjs', import.meta.url).pathname)));   // --sardine <file>: another version of the coder (before/after)
const [L0, L1] = opt('--lens', '244474,17000').split(',').map(Number), from = +opt('--from', -60), to = +opt('--to', 40);
import fs from 'node:fs';
const P = opt('--params', null) ? JSON.parse(fs.readFileSync(opt('--params'), 'utf8')) : STRONG3_PARAMS;   // --params <json>: another parameter set (e.g. a tuned one)
const O = { ...DEF, cb: +opt('--cb', autoCb(L0 + L1)), ...P, ...(opt('--cb', 0) ? { cb: +opt('--cb', 0) } : {}), terse: a.includes('--terse') ? 1 : 0, zop: a.includes('--zop') ? 1 : 0 };
const cost = [];
for (let d = from; d <= to; d++) {
  const dec = decoderJS(O, [L0 + d, L1], '(0,eval)(J)'), { pg, K, sh } = (O.kb ? deflateBlocks : deflateClean)(dec, { useZopfli: !!O.zop });
  cost.push([d, pg.length + loader(K, sh).length, Array.isArray(K) ? 'table' : 'one']);
}
const c = cost.map((x) => x[1]), min = Math.min(...c), max = Math.max(...c), mean = c.reduce((s, x) => s + x, 0) / c.length;
console.log(`kb=${O.kb} lengths ${L0 + from}..${L0 + to}: min ${min} max ${max} (worst - best = ${max - min}) mean ${mean.toFixed(1)}; one-shift ${cost.filter((x) => x[2] === 'one').length}/${cost.length}`);
console.log(cost.map(([d, x]) => `${d}:${x - min}`).join(' '));
