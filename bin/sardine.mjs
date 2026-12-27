#!/usr/bin/env node
// sardine: the Stochastic Sardine command line.
import fs from 'node:fs';
import path from 'node:path';
import { packBig, packJs13k, SardineError } from '../src/index.mjs';

const HELP = `Stochastic Sardine: a context-mixing packer for JavaScript intros.

usage: sardine <in.js> -o <out.html> [options]

modes
  (default)          big mode: raw-size page for 32-256 KB inputs (64k intros). 8-bit coded data, deflated decoder.
  --js13k            js13k mode: a page meant to be zipped (6-bit text, small golfed decoder). JS only, no blobs.

options
  -o, --out <file>   the page to write (required)
  --bin <file>       binary blob, delivered as a Uint8Array in the global W0 (the next one W1, ...). Repeatable. Big mode.
  --wasm <file>      the same as --bin (no WASM-specific model; compile it yourself: WebAssembly.instantiate(W0)).
  --head <file>      HTML to put before the scripts (doctype, title, style, canvas). Not counted as input.
  --tune [n]         search the model parameters on this input (big mode: n rounds, default 2; js13k: n candidates,
                     default 600). Slower; the tuned options are written to <out>.params.json.
  --params <file>    start from these options (a .params.json from an earlier --tune).
  --strong           big mode: a stronger model (number contexts, a fifth mixer, boosted weight sets): smaller pages, about 25 %
                     slower to decode. Also uses terser and zopfli on the decoder when they are on PATH (optional).
  --strong2          big mode: strong plus word- and bracket-level contexts, checked context slots and grammar-selected mixers:
                     1.6-4 % smaller than --strong on 190-290 KB inputs, about 25 % slower to decode than --strong, ~590 MB while
                     decoding. Loses on inputs under ~70 KB.
  --strong3          big mode: strong 2 plus parse-state contexts without the previous byte, a run map per context and searched mixer
                     selectors: 3.5-5.8 % smaller than --strong2 on 190-290 KB inputs, about 40 % slower to decode, ~150 MB more while
                     decoding. Cut down by input size (no run map under 96 KB); about equal to --strong2 under 30 KB.
  --strong4          big mode: strong 3 plus contexts that restart in every scope and a declared-locals mask: smaller than --strong3 on
                     inputs of minified code, slower to decode. Two bracket depths it needs are searched per input (seven extra packs).
  --xform            big mode: byte-exact transforms, each kept only if the page gets smaller (never larger): SVG path
                     coordinates as deltas, long strings moved behind the code. Helps inputs with SVG paths; costs 2-3 extra packs.
  --search [n]       big mode: search a renaming of the short names (JS names with terser on PATH, GLSL names in shader strings) by the coder's
                     own size, n rounds (default 20, one candidate per worker thread per round); the page carries the renamed program, whose
                     structure is checked to be the same. The map is written to <out>.names.json.
  --names <file>     big mode: apply a map from an earlier --search (names the program does not have are ignored).
  --onload           big mode: the JS runs after the page has loaded, so a window.onload it assigns would never fire;
                     with --onload the page calls it (about +40 B).
  --fetch            big mode: the page fetches its own bytes: smaller, but file:// needs --allow-file-access-from-files.
  --zip <file>       js13k mode: also write the submission zip (index.html in a segmented deflate stream).
  --no-boost         big mode: leave out the boost stages (final-error mixer training, error mixer, layer-2 sets) that inputs of 40 KB and
                     more get by default; the page is then the same as with 0.3.0.
  --no-verify        skip decoding the page in node after packing (it is checked by default).
  --workers <n>      threads for --tune (default: up to 8).
  -q, --quiet        print nothing but errors.
  -h, --help         this text.

the page
  big mode:   your JS runs through a global (indirect) eval after the page is parsed; blobs are W0, W1, ...;
              globals the loader leaves: d, M, b, I, J (the JS source) and W0...; your declarations win.
  js13k mode: your JS runs through eval while the page is parsed (onload still fires later).
`;

function fail(msg, code = 2) {
  process.stderr.write(`sardine: ${msg}\n`);
  process.exit(code);
}

function parse(argv) {
  const a = { bins: [], verify: true };
  const need = (i, f) => { if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) fail(`${f} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '-h' || x === '--help') a.help = true;
    else if (x === '-o' || x === '--out') a.out = need(i++, x);
    else if (x === '--bin' || x === '--wasm') a.bins.push(need(i++, x));
    else if (x === '--head') a.head = need(i++, x);
    else if (x === '--params') a.params = need(i++, x);
    else if (x === '--zip') a.zip = need(i++, x);
    else if (x === '--workers') { a.workers = +need(i++, x); if (!(a.workers >= 1)) fail('--workers needs a number >= 1'); }
    else if (x === '--tune') a.tune = /^\d+$/.test(argv[i + 1] || '') ? +argv[++i] : true;
    else if (x === '--js13k') a.js13k = true;
    else if (x === '--search') a.search = /^\d+$/.test(argv[i + 1] || '') ? +argv[++i] : true;
    else if (x === '--names') a.names = need(i++, x);
    else if (x === '--onload') a.onload = true;
    else if (x === '--fetch') a.fetch = true;
    else if (x === '--xform') a.xform = true;
    else if (x === '--strong') a.strong = true;
    else if (x === '--strong2') a.strong = 2;
    else if (x === '--strong3') a.strong = 3;
    else if (x === '--strong4') a.strong = 4;
    else if (x === '--no-boost') a.boost = false;
    else if (x === '--no-verify') a.verify = false;
    else if (x === '-q' || x === '--quiet') a.quiet = true;
    else if (x.startsWith('-') && x !== '-') fail(`unknown option ${x} (sardine --help)`);
    else if (a.input) fail(`one input file only (got ${a.input} and ${x}); binary data goes in with --bin`);
    else a.input = x;
  }
  return a;
}

const read = (f, what) => {
  try { return fs.readFileSync(f); } catch (e) { fail(`cannot read ${what} ${f}: ${e.code || e.message}`); }
};

const a = parse(process.argv.slice(2));
if (a.help) { process.stdout.write(HELP); process.exit(0); }
if (!a.input) fail('no input file (sardine --help)');
if (!a.out) fail('no output file: give -o <out.html>');
if (a.js13k && a.bins.length) fail('js13k mode takes JS only; --bin / --wasm need the default (big) mode');
if (a.js13k && a.strong) fail('--strong is for big mode; the js13k model has its own --tune');
if (!a.js13k && a.zip) fail('--zip belongs to js13k mode (add --js13k)');
if (a.js13k && a.fetch) fail('--fetch is for big mode');
if (a.js13k && a.xform) fail('--xform is for big mode');
if (a.js13k && (a.search || a.names)) fail('--search and --names are for big mode');
if (a.search && a.names) fail('--search and --names do not combine: use one');
if (a.js13k && a.onload) fail('--onload is for big mode; a js13k page runs your JS before the load event');
const log = a.quiet ? () => {} : (m) => process.stderr.write(m + '\n');

let params;
if (a.params) {
  try { params = JSON.parse(read(a.params, 'params file').toString('utf8')); } catch (e) { fail(`${a.params} is not JSON: ${e.message}`); }
}
const js = read(a.input, 'input');
const head = a.head ? read(a.head, 'head file').toString('latin1') : '';
const bins = a.bins.map((f) => read(f, 'blob'));

const t0 = Date.now();
try {
  const opts = { head, params, verify: a.verify, workers: a.workers, log };
  const r = a.js13k
    ? await packJs13k(js, { ...opts, tune: a.tune === true ? 600 : a.tune })
    : await packBig(js, bins, { ...opts, strong: a.strong, xform: a.xform, onload: a.onload, fetch: a.fetch, boost: a.boost, search: a.search, names: a.names ? JSON.parse(read(a.names, 'names file').toString('utf8')) : undefined, tune: a.tune === true ? 2 : a.tune });
  fs.writeFileSync(a.out, r.page);
  if (a.zip) fs.writeFileSync(a.zip, r.zip);
  if (a.search && r.names) fs.writeFileSync(a.out.replace(/\.html?$/i, '') + '.names.json', JSON.stringify(r.names) + '\n');
  if (a.tune) fs.writeFileSync(a.out.replace(/\.html?$/i, '') + '.params.json', JSON.stringify(r.params) + '\n');
  const s = r.sizes, sec = ((Date.now() - t0) / 1000).toFixed(1);
  if (!a.quiet) {
    const parts = [`${path.basename(a.input)}${bins.length ? ` + ${bins.length} blob${bins.length > 1 ? 's' : ''}` : ''}: ${s.input} B -> ${a.out} ${s.page} B`];
    if (a.js13k) parts.push(`zip ${s.zip} B${a.zip ? ` (${a.zip})` : ''}`);
    if (s.names) parts.push(`names: ${s.names.moved} moved, coded JS ${s.names.before} -> ${s.names.after} B in ${s.names.rounds} rounds (${(s.names.ms / 1000).toFixed(0)} s)`);
    if (s.tuned) parts.push(`untuned ${s.untuned} B, tuned ${s.tuned} B`);
    parts.push(a.verify ? `verified (node decode ${s.decodeMs} ms)` : 'not verified');
    process.stdout.write(parts.join('; ') + ` [${sec} s]\n`);
  }
} catch (e) {
  if (e instanceof SardineError) fail(e.message, 1);
  throw e;
}
