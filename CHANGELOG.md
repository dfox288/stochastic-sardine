# Changelog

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
