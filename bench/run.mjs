// Reproduce the README benchmark on the openly licensed inputs.
//   node bench/run.mjs [--data <dir>] [--tune] [--strong] [--strong2] [--strong3] [--strong4] [--xform] [names...]
//   (--strong, --strong2, --strong3, --strong4: also pack with those models; --xform: also pack each requested model with the transforms)
// Clones each source repo (git clone --depth 1, pinned commit checked) into <dir> (default bench/data/) unless it is there,
// reads the pre-pack JS from committed files (no repo code is run: JsExe pages are unpacked by parsing their PNG), packs it
// with Sardine and checks every page decodes to the input. Prints one JSON line per input.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { packBig, packJs13k } from '../src/index.mjs';
import { unpng } from './unpng.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const di = argv.indexOf('--data'), DATA = path.resolve(di >= 0 ? argv[di + 1] : path.join(HERE, 'data'));
const TUNE = argv.includes('--tune'), STRONG = argv.includes('--strong'), STRONG2 = argv.includes('--strong2'), STRONG3 = argv.includes('--strong3'), STRONG4 = argv.includes('--strong4'), XFORM = argv.includes('--xform'), only = argv.filter((x, i) => !x.startsWith('--') && argv[i - 1] !== '--data');

const INPUTS = [
  { name: 'seta', title: 'Set-A (ukonpower), MIT', repo: 'ukonpower/set-a', dir: 'set-a', commit: '1d894ff', js: (d) => unpng(fs.readFileSync(path.join(d, 'pages/set-a.html'))) },
  { name: 'doe', title: 'Decompress of Empty (ukonpower), MIT', repo: 'ukonpower/Decompress_of_Empty', dir: 'Decompress_of_Empty', commit: 'ccba706', js: (d) => unpng(fs.readFileSync(path.join(d, 'pages/decompress_of_empty.html'))) },
  { name: 'dante', title: 'Dante (Salvatore Previti, js13k 2022), MIT', repo: 'SalvatorePreviti/js13k-2022', dir: 'js13k-2022', commit: 'b88e159', js: (d) => fs.readFileSync(path.join(d, 'dist/2-minify/index.js')), js13k: true },
  // 0mix by 0b5vr (Revision 2023), CC BY-NC 4.0; the unpacked bundle is Mashi's test file (datatrash/mashi)
  { name: '0mix', title: '0mix (0b5vr), CC BY-NC 4.0', repo: 'datatrash/mashi', dir: 'mashi', commit: '40be917', js: (d) => fs.readFileSync(path.join(d, 'tests/data/0mix-by-0b5vr-unpacked.js')) },
];

function fetchRepo(E) {
  const d = path.join(DATA, E.dir);
  if (!fs.existsSync(d)) {
    fs.mkdirSync(DATA, { recursive: true });
    execFileSync('git', ['clone', '-q', '--depth', '1', `https://github.com/${E.repo}.git`, d], { stdio: 'inherit' });
  }
  const head = execFileSync('git', ['-C', d, 'rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
  if (head !== E.commit) console.error(`note: ${E.repo} is at ${head}, the README numbers are for ${E.commit}`);
  return d;
}

for (const E of INPUTS) {
  if (only.length && !only.includes(E.name)) continue;
  const js = E.js(fetchRepo(E)), R = { name: E.name, input: js.length };
  const big = await packBig(js, []);
  Object.assign(R, { page: big.page.length, decodeMs: big.sizes.decodeMs });
  if (TUNE) R.tuned = (await packBig(js, [], { tune: 2 })).page.length;
  if (STRONG) {
    const st = await packBig(js, [], { strong: true });
    R.strong = { page: st.page.length, decodeMs: st.sizes.decodeMs, tools: st.sizes.tools };
    if (TUNE) R.strong.tuned = (await packBig(js, [], { strong: true, tune: 2 })).page.length;
  }
  if (STRONG2) {
    const st = await packBig(js, [], { strong: 2 });
    R.strong2 = { page: st.page.length, decodeMs: st.sizes.decodeMs, tools: st.sizes.tools };
    if (TUNE) R.strong2.tuned = (await packBig(js, [], { strong: 2, tune: 2 })).page.length;
  }
  if (STRONG3) {
    const st = await packBig(js, [], { strong: 3 });
    R.strong3 = { page: st.page.length, decodeMs: st.sizes.decodeMs, tools: st.sizes.tools };
    if (TUNE) R.strong3.tuned = (await packBig(js, [], { strong: 3, tune: 2 })).page.length;
  }
  if (STRONG4) {
    const st = await packBig(js, [], { strong: 4 });
    R.strong4 = { page: st.page.length, lp: st.params.lp, decodeMs: st.sizes.decodeMs, tools: st.sizes.tools };
    if (TUNE) R.strong4.tuned = (await packBig(js, [], { strong: 4, tune: 2 })).page.length;
  }
  if (XFORM) {
    R.xform = {};
    for (const [k, strong] of [['page', false], ...(STRONG ? [['strong', true]] : []), ...(STRONG2 ? [['strong2', 2]] : []), ...(STRONG3 ? [['strong3', 3]] : []), ...(STRONG4 ? [['strong4', 4]] : [])]) {
      const x = await packBig(js, [], { strong, xform: true });
      R.xform[k] = { page: x.page.length, kept: x.sizes.xform || {} };
    }
  }
  if (E.js13k) {
    const z = await packJs13k(js, { tune: TUNE ? 600 : 0 });
    R.js13k = { page: z.page.length, zipSegmented: z.zip.length };
  }
  console.log(JSON.stringify(R));
}
