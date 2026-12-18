# Changelog

## 0.3.0

- New: `--strong2` (API `packBig(..., { strong: 2 })`), strong mode with a larger model: checked context slots, seven word- and
  bracket-level contexts, two grammar-selected mixers, match recovery, packed slots, and a shift per block for the decoder's
  deflate stream. 776-1,954 B (1.7-4.1 %) smaller than `--strong` on 190-290 KB inputs, larger on inputs under ~70 KB; decodes
  about 1.2 times as slowly as `--strong` and needs ~590 MB (`cb: 20` halves that for +15 to +34 B). See the README.
- New: `--xform` (API `packBig(..., { xform: true })`), byte-exact transforms for any big-mode model: SVG path coordinates as
  deltas and string bodies of 48 characters or more moved behind the code. Each is kept only if the finished page gets
  smaller, so a page is never larger than without it. Set-A: 39,143 -> 36,674 B with `--strong2`. It is a flag because it would
  change `--strong` output. The inverse ships as a model-coded part of the page (`sizes.xform` says what was kept).
- Pages of the default model, `--strong` and js13k mode are byte-identical to 0.2.0 (`test/compat.test.mjs` pins whole
  pages by hash; the bench inputs were compared by sha256 against the 0.2.0 build).
- Fix: the search for a CR-free shift of the decoder's deflate stream no longer gives up after 64 paddings when it has found
  nothing (it threw "no CR-free deflate found" for some decoders of 2.3 KB and more). Pages that packed before are unchanged.
- `bench/run.mjs --strong2 --xform`.
- Tests: 83 (was 56), the Chrome one skipped without puppeteer; it also loads a `--strong2 --xform` page.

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
