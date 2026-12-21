// The name search on the bench inputs: strong 3 as it is, then strong 3 with --search.
//   node bench/search.mjs [--rounds n] [--workers n] [--data <dir>] [--file <name>=<path>]... [names...]
// --file adds an input of your own (a minified JS file); inputs are the ones of bench/run.mjs (already cloned into the data dir).
// Prints one JSON line per input: page bytes plain / searched, the coded JS, the search time, and the proofs: the decoded page equals the
// renamed program, and the renamed program has the same structure (canonical form) as the input.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packBig, decodeBigPage } from '../src/index.mjs';
import { canon } from '../src/names.mjs';
import { unpng } from './unpng.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2), opt = (f, d) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : d; };
const DATA = path.resolve(opt('--data', path.join(HERE, 'data'))), ROUNDS = +opt('--rounds', 20), WORKERS = +opt('--workers', 8);
const files = argv.flatMap((x, i) => (x === '--file' ? [argv[i + 1]] : []));
const only = argv.filter((x, i) => !x.startsWith('--') && !['--rounds', '--workers', '--data', '--file'].includes(argv[i - 1]));
const INPUTS = {
  seta: () => Buffer.from(unpng(fs.readFileSync(path.join(DATA, 'set-a/pages/set-a.html')))),
  doe: () => Buffer.from(unpng(fs.readFileSync(path.join(DATA, 'Decompress_of_Empty/pages/decompress_of_empty.html')))),
  dante: () => fs.readFileSync(path.join(DATA, 'js13k-2022/dist/2-minify/index.js')),
  '0mix': () => fs.readFileSync(path.join(DATA, 'mashi/tests/data/0mix-by-0b5vr-unpacked.js')),
};
for (const f of files) { const [n, p] = f.split('='); INPUTS[n] = () => fs.readFileSync(p); }

for (const [name, load] of Object.entries(INPUTS)) {
  if (only.length && !only.includes(name)) continue;
  const js = load(), R = { name, input: js.length };
  let t = Date.now();
  const plain = await packBig(js, [], { strong: 3 });
  R.plain = plain.page.length; R.plainMs = Date.now() - t;
  t = Date.now();
  const found = await packBig(js, [], { strong: 3, search: ROUNDS, workers: WORKERS });
  R.searched = found.page.length; R.totalMs = Date.now() - t;
  Object.assign(R, { gain: R.plain - R.searched, gainPct: +(100 * (R.plain - R.searched) / R.plain).toFixed(3), names: found.sizes.names, kept: found.sizes.names ? found.sizes.names.kept !== false : false });
  const d = decodeBigPage(found.page);
  R.decodesToRenamed = true;   // packBig verifies the page against the program it packed (it throws otherwise)
  R.sameStructure = (await canon(d.js.toString('utf8'))) === (await canon(js.toString('utf8')));
  console.log(JSON.stringify(R));
}
