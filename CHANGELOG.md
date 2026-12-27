# Changelog

## 0.8.0

- `--fetch` (big mode; API `packBig(js, blobs, { fetch: true })`), by [0b5vr](https://github.com/0b5vr) (#1): the page fetches its
  own URL as bytes instead of reading its data from the DOM as text, as compeko and fetchcrunch do. The coded bytes then use all 256
  values and the loader needs no character map, so pages are about 0.2 KB smaller, and the page needs no charset: it runs on servers
  that send `charset=utf-8` (GitHub Pages), where pages without `--fetch` do not. From `file://` Chrome needs
  `--allow-file-access-from-files`. The data ends up as text inside the loader's `<svg>`, which draws none of it (the empty
  `<svg>` still takes its default 300x150 box until your JS removes it). `decodeBigPage` reads both kinds of page. Tests: test/fetch.test.mjs (round trips in every big mode, heads around a
  change of the offset's digits, an edited page refused, and a headless-Chrome run under four charsets).
- The CLI tests run on Windows (#2, by 0b5vr): paths from `fileURLToPath` instead of `URL.pathname`.
- Contributors: a section in the README and `contributors` in package.json.

## 0.7.0

- `--strong4` (big mode; API `packBig(js, blobs, { strong: 4 })`), opt-in: strong 3 plus a model of where it is. Contexts hashed with
  the start of the current scope (so each function and block learns its own names and numbers), a mask of the single-letter locals
  declared in the function, the last new local, and a ninth mixer picked by the statement. Smaller on all five bench inputs, -0.4 to
  -2.1 % against `--strong3`, and slower to decode (about 20-45 % longer in headless Chrome, about 100 MB more while decoding). The default, `--strong`, `--strong2` and
  `--strong3` pages are unchanged by this. Details, measurements and prior art in docs/models.md.
- `params.lp`: the two bracket depths `--strong4` treats as block and function level. When not given, `packBig` searches them (seven
  extra packs) and writes them into the params; `--tune` can move them.
- New options of the coder: `w32` (mixer weights as Float32), `gl` (one `let` for the decoder's declarations); both on in strong 4 only.
- The README table now shows 0.7.0 pages: the default and `--strong3` numbers moved with self-priming (below).
- bench/run.mjs takes `--strong4`. Tests: test/strong4.test.mjs.
- Self-priming (option `sp`, on in every big-mode preset): before the payload, the decoder runs its model over its own source text
  (the decoder closure, read back with Function.prototype.toString) as if it had coded it; the encoder primes on the same text. On the
  bench -43 to -88 B per page with `--strong2` and `--strong3` (-0.1 to -0.6 %), -56 B on our 64k intro, +15 to -70 B with the default
  and `--strong` models; about 0.1 s more decode time. Pages with `sp: 0` are byte-identical to 0.6.0 (the goldens run with it).
  `--tune` may turn it off. The decoder leaves one more global, `P`. Details in docs/models.md.
- Tests: test/selfprime.test.mjs (goldens, the priming text is the closure's source, round trips in every mode with blobs,
  transforms and onload, a break-it with a priming text one byte off).

## 0.6.0

- Loader length lottery (strong 2 and strong 3, `kb` pages): the deflated decoder text holds the JS length, and its stream needs
  CR-free page bytes. One shift for the whole stream (3 B) exists for about 3 % of lengths; the rest paid a per-block table, about
  17 to 21 B more, so a one-byte change of the input could move the page by 20 B. The table is cheaper now: the loader counts with
  its own `b` (no extra callback argument), picks a shift per class of positions (`b++&1`, `b++%3`, `b++>>10`), and the search takes
  the cheapest loader over zopfli and zlib streams, a few paddings and every class form. Measured with `bench/loader-sweep.mjs`
  over 61 consecutive lengths: mean decoder+loader cost 3011 -> 3005 B, worst 3013 -> 3008 B (a lucky single shift is 2992).
  Pages with the old table form (`[..][i>>sh]`) still decode (`decodeBigPage`).
- `bench/loader-sweep.mjs`; tests in `test/loader.test.mjs`.
- Experimental: `--search [n]` (API `packBig(js, blobs, { search: n })`) searches a bijection of the short names (JS names via terser's scope
  analysis, GLSL names in shader strings) by the coder's own size; `--names <file>` applies a stored map. Structure-checked, never larger than
  the page without it. 20 rounds on the bench inputs (strong 3, 10 threads): 0 to 0.08 % smaller pages, 5-8 minutes per 200-300 KB input.
  Details and limits in docs/names.md; `bench/search.mjs`; tests in test/names.test.mjs.

## 0.5.0

- New: `--strong3` (API `packBig(js, blobs, { strong: 3 })`), strong 2 with parse-state contexts without the previous byte, a
  bracket and statement history, a run map per context (inputs of 96 KB and more), searched mixer selectors, skipping of tiny
  mixer updates and rANS radix 255. Against the 0.4.0 default: 1-10 % smaller pages (8-10 % on 230-290 KB inputs), about
  2.3x the decode time, about 150 MB more than `--strong2` while decoding. Details in docs/models.md.
- Unchanged: the default model, `--strong`, `--strong2` and js13k mode give the same pages as 0.4.0 (goldens pin them).
- `bench/run.mjs --strong3`.
- README cut to the essentials; the per-model detail, older benchmarks and full credits moved to docs/models.md.
- Tests: 10 new strong 3 tests (goldens, round trips, size gate).

## 0.4.0

- New: boost stages for big mode, on by default for inputs of 40 KB and more (README "Boost stages"). `fe`: the first-layer
  mixers train partly on the error of the second layer's output (all big models, no decode-time cost); `em` (`--strong`,
  `--strong2`, 128 KB and more): a mixer picked by the recent final error; `l2` (`--strong2`, 128 KB and more): second-layer
  weights picked by the previous byte. Net page bytes, decoder included: -36 to -314 B (0.1-0.5 %) on the 190-310 KB bench
  inputs; `--strong`/`--strong2` decode 10-14 % slower with `em`.
- Behaviour change: default, `--strong` and `--strong2` pages of 40 KB and more are no longer byte-identical to 0.3.0.
  `--no-boost` (API `boost: false`) gives the 0.3.0 page; `.params.json` files from earlier versions still give the
  0.3.0 model (the options are added to presets only, never to given params). Pages under 40 KB and js13k pages are unchanged.
- New: `fe` for the js13k two-layer mixer (`mode: '2l'`) and a tuner move for it. Off in the default js13k model.
- `--tune` can switch `fe`, `em` and `l2` on and off.
- Tests: 91 (was 83): goldens for the new model, a break-it, size thresholds, round trips of every option in every big mode.


## 0.3.0

- New: `--strong2`, a larger model for big inputs: checked context slots, word- and bracket-level contexts, grammar-selected
  mixers, match recovery. 1.7-4.1 % smaller than `--strong` on 190-290 KB inputs; decodes about 1.2x slower than `--strong`
  and needs ~590 MB (`cb: 20` halves it for +15 to +34 B). Not worth it under ~70 KB of input.
- New: `--xform`, byte-exact transforms for big mode: SVG path coordinates as deltas, long strings moved behind the code.
  Each is kept only if the page gets smaller. Set-A with `--strong2`: 39,143 -> 36,674 B.
- Default, `--strong` and js13k pages are byte-identical to 0.2.0.
- Fix: the CR-free deflate search no longer fails on some larger decoders.

## 0.2.0

- New: `--strong` (API `packBig(..., { strong: true })`), a stronger big-mode model. Number contexts (the number so far, the
  call and argument it sits in, the previous number), a fifth mixer with one weight set, a per-weight-set learning-rate
  boost and retuned rates. 35-264 B (0.3-0.7 %) smaller on the bench inputs, decoding 23-28 % slower. See the README.
- With `--strong`, `zopfli` builds the decoder's deflate stream and `terser` mangles the decoder's names, each only when it is on
  `PATH` (optional external programs; Sardine itself still has no dependencies). `sizes.tools` says what was used.
- The default model and its output are unchanged: pages are byte-identical to 0.1.0 (a test pins the coded bytes and the
  decoder text of four inputs against hashes taken from 0.1.0).
- The node decoder (`--verify`, `decodeBigPage`) finds the decoder's tail by its `(0,eval)(J)` end instead of the shape of
  the body, so it handles the mangled decoder of strong pages.
- `npm test` runs `test/*.test.mjs` only (a populated `bench/data/` carries test files of its own).
- `bench/run.mjs --strong` also packs with the strong model.
- Tests: 56 (was 39), the Chrome one skipped without puppeteer.

## 0.1.0

First release: big mode and js13k mode.
