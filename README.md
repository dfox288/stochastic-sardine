<p align="center"><img src="assets/stochastic-sardine-lockup.png" alt="Stochastic Sardine" width="560"></p>

# Stochastic Sardine

Every context-mixing packer is a tiny language model: it reads your intro one bit at a time and predicts the next byte.

Stochastic Sardine packs one JavaScript file (plus binary blobs, such as wasm or music data) into one self-unpacking HTML
page. It is meant for size-limited browser productions:

- **big mode** (default): pages judged on raw file size, 32-256 KB of JS + GLSL in, 64k intros. Coded data is 8 bits per
  byte straight in the page, the ~1.8 KB decoder ships deflated behind a 250 B loader.
- **js13k mode** (`--js13k`): pages judged inside a zip. Coded data is 6-bit text that the zip's deflate leaves alone,
  the decoder is a ~0.6-1 KB golfed script, and `--zip` writes the submission zip with the payload in its own deflate block.

It runs on Node 20 or later and has no dependencies.

## Usage

```sh
sardine intro.js -o intro.html                        # big mode
sardine intro.js --bin music.wasm -o intro.html       # + a blob, arrives as W0 (Uint8Array)
sardine intro.js --strong -o intro.html               # the stronger model: 0.3-0.7 % smaller, decodes ~25 % slower
sardine intro.js --strong2 -o intro.html              # the strongest model, for inputs of ~70 KB and up: 1-4 % smaller than --strong
sardine intro.js --xform -o intro.html                # + SVG path deltas and long strings moved: only if the page gets smaller
sardine intro.js --head head.html --tune -o intro.html
sardine game.js --js13k --tune --zip game.zip -o index.html
```

Not on npm yet: from a checkout run `node bin/sardine.mjs` (or `npm link` for the `sardine` command).

| option | |
|---|---|
| `-o, --out <file>` | the page to write |
| `--bin <file>` | a binary blob, delivered as a `Uint8Array` in the global `W0` (the next one `W1`, ...). Repeatable. Big mode. |
| `--wasm <file>` | the same as `--bin`: there is no WASM-specific model. `WebAssembly.instantiate(W0)` it yourself. |
| `--head <file>` | HTML that goes before the scripts: doctype, title, style, canvas |
| `--tune [n]` | search the model options on this input. Big mode: n rounds (default 2), a few minutes for 200 KB. js13k: n candidates (default 600, ~3 min for 37 KB). The result goes to `<out>.params.json`. |
| `--params <file>` | start from saved options (a `.params.json`) |
| `--strong` | big mode: the stronger model, see [Strong mode](#strong-mode). The default model and its output are unchanged. |
| `--strong2` | big mode: the strongest model, see [Strong 2 mode](#strong-2-mode). For inputs of about 70 KB or more. |
| `--xform` | big mode: byte-exact transforms (SVG path deltas, long strings moved), kept only if the page gets smaller, see [Transforms](#transforms). Combines with any model. |
| `--onload` | big mode: also call `window.onload` if your JS assigned one (see below) |
| `--zip <file>` | js13k mode: write the submission zip too |
| `--no-boost` | big mode: leave out the [boost stages](#boost-stages) that inputs of 40 KB and more get by default (pages as in 0.3.0) |
| `--no-verify` | skip decoding the page in node after packing (every page is checked by default) |
| `--workers <n>` | threads for `--tune` (default up to 8) |

Every page is decoded again in node before `sardine` reports success, and compared with the input byte for byte.

API: `import { packBig, packJs13k } from 'stochastic-sardine'` (see `src/index.mjs`).

## Strong mode

`--strong` (big mode only; API: `packBig(js, blobs, { strong: true })`) packs with a stronger model; the default model and
its output stay the 0.1.0 ones, byte for byte. It adds:

- **number contexts**: the number typed so far with the character before it, the same with the call and argument index it
  sits in (`vec3(` first argument), and the previous complete number. About a quarter of the coded bytes of a JS + GLSL
  intro are numeric literals;
- **a fifth mixer** with a single weight set under the second layer;
- **a learning-rate boost per weight set** (`1 + 2 / (1 + uses / 1000)` times the base rate), so rarely used sets warm up
  quickly; it replaces the global time-based boost;
- retuned rates and counters (`--tune` works on top).

Two optional programs on `PATH` shrink its decoder; neither is required or installed for you, and without them the page is
a little larger and a note says so. `sizes.tools` of the API result says which were used.

- `zopfli`: the decoder's deflate stream with 1000 iterations (about 45 B on Set-A; deterministic per zopfli version).
- `terser`: name mangling inside the generated decoder only (about 50 B on Set-A). Its `compress` step saves nothing after
  deflate and made the decoder about 70 % slower in Chrome.

**The cost:** decoding is 23-28 % slower and the decoder ~40 B bigger with both tools (~140 B without). It pays from roughly
30 KB of input with numeric literals (GLSL, parameter tables); on 1-8 KB inputs use the default or something else (see
"Where it loses"). Without zopfli and terser Set-A is 40,281 B (-164 instead of -264).

Page bytes, no HTML head, both tools on `PATH` (Sardine 0.2.0, same bytes as the benchmark table; "tuned" is `--tune`):

| input | default | `--strong` | difference | default tuned | `--strong` tuned | decode, default / `--strong` |
|---|---|---|---|---|---|---|
| Set-A | 40,445 | **40,181** | -264 | 40,423 | **40,170** | 2.27 s / 2.90 s (+28 %) |
| Decompress of Empty | 45,515 | **45,388** | -127 | 45,483 | **45,381** | 1.90 s / 2.38 s (+25 %) |
| Dante (big mode) | 13,647 | **13,612** | -35 | 13,505 | **13,500** | 0.47 s / 0.57 s (+23 %) |
| 0mix | 43,779 | **43,646** | -133 | 43,716 | **43,636** | 2.95 s / 3.74 s (+27 %) |

Decode times: node decoder (`sizes.decodeMs`), median of 3 on an M5 Max that was not idle, so read them as ratios.
`node bench/run.mjs --strong [--tune]` reproduces the sizes.

## Strong 2 mode

`--strong2` (big mode only; API: `packBig(js, blobs, { strong: 2 })`) is strong mode with a larger model. The default model
and `--strong` stay byte for byte what they were (tests pin both). It adds:

- **checked context slots**: every slot keeps 8 more bits of its context hash, so a context never predicts from another
  context's statistics; on 230-290 KB inputs the tables are full enough that this alone is worth 150-600 B;
- **seven word- and bracket-level contexts**: the name last assigned in the enclosing bracket, the word that followed the
  previous word last time, the bytes both match models expect, the call that closed last, the two innermost calls, the first
  words of the previous and this statement, the first argument of the call we are in;
- **two mixers whose weight set follows the grammar state** (bracket kind, argument index, inside a number or word) in place of
  two of strong's five;
- **match recovery** after a match breaks, **packed slots** (one 8-byte record per slot, about 10 % faster), and **one deflate
  shift per 1 KB block** of the decoder, so the best decoder stream is always usable.

Page bytes, no HTML head, terser and zopfli on `PATH`, Sardine 0.3.0 (`node bench/run.mjs --strong --strong2`); decode times
are node CPU ratios against the default, measured on a busy machine:

| input | raw | default | `--strong` | `--strong2` | against `--strong` | `--strong2`, `cb: 20` | decode, strong / strong2 |
|---|---|---|---|---|---|---|---|
| Set-A | 232,146 | 40,445 | 40,181 | **39,143** | -1,038 (-2.6 %) | 39,174 | 1.28 / 1.59 |
| Decompress of Empty | 190,767 | 45,515 | 45,388 | **44,612** | -776 (-1.7 %) | 44,646 | 1.25 / 1.56 |
| 0mix | 234,625 | 43,779 | 43,646 | **41,862** | -1,784 (-4.1 %) | 41,880 | 1.23 / 1.53 |
| Dante (big mode) | 37,206 | 13,647 | **13,612** | 13,840 | +228 | 13,855 | 1.20 / 1.67 |

Two inputs that were not looked at while the model was built: d3 7.9.0 `d3.min.js` (279,706 B) 60,999 -> 59,045
(-3.2 %), regl 2.1.0 `regl.min.js` (86,891 B) 21,299 -> 21,202 (-0.5 %).

**The cost:** the decoder is about 410 B larger than strong's, so strong 2 pays from roughly 70 KB of input and loses below
that (Dante above). It decodes 1.5-1.7 times as slowly as the default and needs about 590 MB of typed arrays for inputs of
64 KB or more (default: 410 MB). `params: { cb: 20 }` (a `--params` file with `{"cb":20}`) halves the tables for +15 to +34 B.

## Boost stages

Three options of the mixers, taken from boosting (train each stage on what the ensemble still gets wrong), added automatically
to big-mode pages by input size. `--no-boost` (API: `boost: false`) leaves them out; the page is then the 0.3.0 page.

- `fe` (every big mode, inputs of 40 KB or more): each first-layer mixer learns from half its own error and half the error of
  the second layer's output, so a weight set is trained as one part of the ensemble, not alone. About 10 B of decoder, no
  extra decode time or memory. (With `fe` at 1, pure ensemble error, the big models diverge: +2.6 kB on the 310 KB test.)
- `em` (`--strong`, `--strong2`, inputs of 128 KB or more): one more mixer whose weight set is picked by the size of the recent
  final error and the match state. About 50 B of decoder, 10-14 % slower decoding.
- `l2` (`--strong2`, inputs of 128 KB or more): the second layer's weights are picked by the previous byte (13 B of decoder).

Net page bytes against 0.3.0 (decoder growth included, terser and zopfli on `PATH`, presets as shipped, no tuning):

| input | default | `--strong` | `--strong2` |
|---|---|---|---|
| our unreleased 64k intro (JS + wasm, 310 KB) | -93 | -220 | -314 |
| Set-A | -106 | -133 | -187 |
| 0mix | -72 | -124 | -229 |
| Decompress of Empty | -36 | -62 | -75 |

Under 40 KB they are off: on Dante (37 KB) and `sardine.mjs` (23 KB) `fe` costs 0 to 20 B and `em`/`l2` 30 to 80 B. After
`--tune` (one round) the gain is the same: on the 190-310 KB inputs the 0.3.0 tuner finds only 3 to 20 B over the shipped
presets, the boosted tuned page is 106 to 344 B below the 0.3.0 page with `--strong2`; `--tune` also switches the options
off where they do not pay. The js13k coder has `fe` as an option of its two-layer mixer (`mode: '2l'`, 1 means pure
ensemble error: -0.9 to -2.9 % against the two-layer mixer without it, one extra expression in the decoder); the js13k tuner
tries it, the default js13k model (`mode: 'sum'`) does not use it.

## Transforms

`--xform` (big mode, any model; API: `packBig(js, blobs, { xform: true })`) rewrites the input before coding and ships the
inverse inside the page, as a small model-coded part (about 35 B for the string move, 125-220 B for the SVG one). Both
transforms are byte-exact: the page decodes to your input, byte for byte, and the packer checks that.

- **SVG path deltas**: absolute path coordinates (`M1606.75 230C1612.2 230 ...`, as Figma and most editors write them)
  become the difference to the previous number on the same axis, computed in exact decimal arithmetic. A path the inverse would
  not reproduce exactly (arcs, exponents, odd separators) is left alone.
- **Long strings behind the code**: string bodies of 48 characters or more (shaders, markup) move behind the code, in their
  order, so the code is coded without interruption.

Each is tried on its own and kept only if the finished page gets smaller, so a page is never larger than without `--xform`
(`--tune` runs after that choice; it costs 2-3 extra packs). That is why it is a flag and not part of any model: it
would change `--strong` output, and it does nothing on pure code. Page bytes, `node bench/run.mjs --strong --strong2 --xform`:

| input | default | + `--xform` | `--strong` | + `--xform` | `--strong2` | + `--xform` | kept |
|---|---|---|---|---|---|---|---|
| Set-A | 40,445 | 37,951 | 40,181 | 37,709 | 39,143 | **36,674** | 16 SVG paths, 71 strings |
| Decompress of Empty | 45,515 | 45,251 | 45,388 | 45,133 | 44,612 | **44,464** | 73 strings |
| 0mix | 43,779 | 43,700 | 43,646 | 43,567 | 41,862 | **41,812** | 26 strings |
| Dante (big mode) | 13,647 | 13,647 | 13,612 | 13,612 | 13,840 | 13,840 | nothing |

The large gain is one input: Set-A carries four SVG logos, 8.8 KB of its coded bytes. An author can get most of it by hand
(SVGO, then optimise the paths); `--xform` saves the work. Not done on purpose: recoding base64 PNGs (it changes the data URL,
the image stays; -9.8 KB on Decompress of Empty, but not byte-exact).

## What the page does with your code

**Big mode.** The page is `[head]<script type=x id=j>DATA</script><script type=x id=k>DECODER</script><script>LOADER</script>`.
The loader maps the page's characters back to bytes (the page is read as windows-1252, so a `<meta charset=windows-1252>`
goes into the head), inflates the decoder with `DecompressionStream('deflate-raw')` and runs it. The decoder rebuilds the
input, puts blob *i* into the global `W`*i* as a `Uint8Array`, decodes the JS as UTF-8 into the global `J` and runs it with
a global (indirect) `eval`.

- Your JS runs after the page has been parsed, usually after the `load` event. Code that does `onload = start` would never
  start: pack it with `--onload` (the page then calls `onload()` itself when the document has already loaded), or call
  your entry point directly.
- Globals left behind: `d`, `M`, `b`, `I`, `J` (your source) and `W0`, `W1`, ...; your own declarations override them.
  The head must not use the element ids `j` or `k`.
- Decoding takes time and memory: about 8 microseconds per input byte in Chrome on an M5 Max (~2 s for 230 KB; plan for
  several times that on a compo PC), and up to ~410 MB of typed arrays, freed after decoding.
- The page works from `file://` (no fetch).

**js13k mode.** The page is `[head]<script>I='DATA';DECODER</script>`. The decoder runs while the page is parsed and
`eval`s your JS in the global scope, so `onload` handlers still fire. JS only: no blobs. Non-ASCII characters are fine
(a few distinct ones are mapped to spare control bytes and put back by the decoder).

## Benchmarks

Openly licensed inputs, packed on the same bytes by each packer, decoder and loader included. Every Sardine page decodes to
the exact input in node (the pre-release pages of every input were also checked in headless Chrome). Page bytes, no HTML head (lower is better).
`node bench/run.mjs [--tune]` reproduces the Sardine numbers for the public inputs.

| input | raw | roadroller 2.1.0 -O2 | Mashi 0.1.7 | Sardine | Sardine `--tune` |
|---|---|---|---|---|---|
| [Set-A](https://github.com/ukonpower/set-a) (ukonpower, TDF 16ms #0, 1st in the combined PC demo compo; MIT) | 232,146 | 63,539 | 43,427 | **40,445** | 40,423 |
| [Decompress of Empty](https://github.com/ukonpower/Decompress_of_Empty) (ukonpower, SESSIONS in C4 LAN 2023 Spring, 1st in the combined PC demo compo; MIT) | 190,767 | 66,375 | 48,058 | **45,515** | 45,483 |
| [Dante](https://github.com/SalvatorePreviti/js13k-2022) (Salvatore Previti, js13k 2022, 1st; MIT) | 37,206 | 17,454 | 14,444 | **13,647** | 13,505 |
| [0mix](https://github.com/0b5vr/0mix) (0b5vr, Revision 2023; CC BY-NC 4.0) | 234,625 | 67,149 | 48,062 | **43,779** | 43,716 |
| our unreleased 64k intro (196 KB JS + 67 KB wasm) | 262,440 | - | 55,896 | **51,824** | 51,785 |

- Mashi column: `--no-progress-bar` (its smallest page; the default page with progress bar is ~70 B bigger). For our intro
  Mashi got the two wasm modules as one `--bin` (its `--wasm` takes one module).
- What shipped: Set-A and Decompress of Empty shipped as JsExe PNG pages of 62,026 and 58,719 B, so Sardine frees 21.6 KB
  and 13.2 KB on them. Dante shipped as a roadroller page in a 13,312 B zip (see below). The 0mix input is the unpacked
  bundle Mashi uses as its test file.
- roadroller and Mashi numbers for Set-A, Decompress of Empty and our intro, and all Mashi numbers, were measured on
  2026-12-16 on the same bytes; our intro is not in `bench/run.mjs`.
- roadroller writes 6 bits per character (its output is meant to be zipped), which costs it a quarter on a raw-size compo.

**In a zip (js13k).** Dante, `zip -9 -X` of the page (no head) as `index.html` unless noted:

| | bytes |
|---|---|
| shipped (roadroller + their zip pipeline, with their HTML head) | 13,312 |
| roadroller 2.1.0 -O2 | 13,460 |
| Mashi 0.1.7 (no progress bar) | 14,562 |
| Sardine big mode | 13,723 |
| Sardine `--js13k --tune` | **13,194** (segmented zip from `--zip`: 12,864) |

The default js13k search (600 candidates, ~3 min) stops at 12,864 B segmented; a longer search during development reached
12,741 B on the same input, so `--tune 2000` can pay on a final build.

**Decode time** in headless Chrome, M5 Max, median of 3: Set-A 2.8 s (Mashi without progress bar 1.4 s, with it 7.6 s),
Decompress of Empty 1.6 s (1.1 / 6.1 s), Dante 0.4 s (0.26 / 1.2 s). Measured on the pre-release pages, which run the same decoder.

## Where it loses

- **Small inputs.** The fixed part (deflated decoder + loader + charset meta) is ~2.1 KB in big mode and the js13k decoder
  is ~0.6-1 KB inside the zip. Between 1 and 8 KB of raw JS that is most of the budget: on two 1k intros Sardine's best page
  was ~1,250 B against ~1,010 B from RegPack, on a 2k zip entry 2,384 against 2,031 B, on an 8k raw-size intro (CRTeCK)
  6,473 B against its 6,410 B PNG page. Use RegPack, a PNG bootstrap or plain zip there.
- **Decode time.** Mashi's decoder is WebAssembly with SIMD and decodes 1.3-1.9x faster than Sardine's JavaScript decoder
  (with Mashi's default progress bar the order flips). Sardine has no progress bar.
- **Binary data.** Mashi models WASM code with a disassembler context and was ~130 B better on our intro's wasm; Sardine is
  ~4 KB better on the JS. Sardine treats blobs as plain bytes.
- **Tooling.** No progress bar, heat map or size report; one machine's measurements; young code.

## How it works

Both modes are bitwise context-mixing coders whose decoder is generated from the model options, so the encoder can run the
very same generated code as an oracle and the two cannot drift. Probabilities go to a binary rANS coder (radix 254 in big
mode, radix 64 in js13k mode).

The big model (`--strong` adds to it, see above): hashed sparse byte contexts (roadroller's selectors) with a fast and a slow counter and a short bit history
per slot; grammar contexts from a bracket parser that runs over JS and the GLSL in its strings alike (depth and innermost
bracket; the identifier that opened the bracket, so `vec3(` and `mix(` get their own statistics; the same plus the argument
index); indirect, statement-start-word and token-transition contexts; two match models; four mixers with their own
weight-set selectors under a second mixing layer; two APMs. `--tune` searches learning rates, counter limits and which
models to drop: their constants live in the shipped decoder and are counted.

The js13k model is smaller: sparse contexts chosen per input, word and bracket contexts, roadroller's in-string flag, and
one mixer whose weight per input is the sum of several weight sets. Its tuner scores candidates by the real zip size.

On the 64k inputs the grammar contexts are worth about 1.5 %; most of the gain over roadroller comes from the PAQ-style
mixing architecture and from 8-bit output, and over Mashi from the grammar contexts and per-input tuning.

## Prior art and credits

Almost nothing here is new; the combination is. Stochastic Sardine stands on:

- **[roadroller](https://github.com/lifthrasiir/roadroller)** (lifthrasiir, MIT): the sparse context selectors, the
  bitwise rANS coder in a page with a non-power-of-two radix (Sardine has its own encoder, written for this package, but it
  is the same construction), the in-string flag, the multi-input layout, the per-input parameter search, and the very idea
  of a CM packer for JS. Roadroller credits golf.horse (Hasegawa Sayuri) for its origins.
- **PAQ8 / lpaq** (Matt Mahoney and contributors) and **[paq8px](https://github.com/hxim/paq8px)**: mixer sets under a second
  layer, APM/SSE stages, indirect contexts, match models, bit histories. paq8px's **NestModel** (commit 0b976430,
  2026-12-07) hashes the word adjacent to an open bracket and counts the items inside the group. That is the call context
  Sardine uses, published nine days before Sardine's model was written. Sardine arrived at it independently and combines
  identifier, bracket, argument index and the previous byte in one context, but the idea is paq8px's first.
- **[cmix](https://github.com/byronknoll/cmix)** (Byron Knoll): bracket contexts (innermost open bracket).
- **[Crinkler](https://github.com/runestubbe/Crinkler)** (Mentor and Blueberry): searched model masks and weights for size-coded executables.
- **Squishy** (Ferris) and **[Mashi](https://github.com/datatrash/mashi)** (Sagacity, built on Squishy): the 64k-intro CM
  packers for the web Sardine is measured against.
- **[compeko](https://gist.github.com/0b5vr/09ee96ca2efbe5bf9d64dad7220e923b)** (0b5vr), **[fetchcrunch](https://github.com/subzey/fetchcrunch)** (subzey),
  **[pnginator](https://github.com/gasman/pnginator)** (gasman) and JsExe: self-unpacking pages and the `DecompressionStream` loader.
- Tarhio, "On Compression of Parse Trees", for syntax-aware coding of program text.

Strong 2 adds: slot check bytes with replacement (paq8px's context-slot checksums, and lpaq before it); match recovery and the
expected byte as a context (both in paq8px's MatchModel, in a richer form); the closed-group idea from paq8px's **NestModel**, which uses the content of the
group just closed for the next four bytes where Sardine uses the word that opened it together with the word that opened the
enclosing group; and an indirect context at word level (paq8px's IndirectModel and WordModel keep byte histories per byte context
or per token; Sardine's keeps the next word per word).

What may be new, small as it is: a call-context model inside a JS/GLSL packer, and reading raw coded bytes out of the
HTML text through a windows-1252 character map (NUL arriving as U+FFFD, CR avoided by construction). In strong 2: the
declaration-scope context for minified code (the name last assigned in the enclosing bracket as a context for which name
comes next), and mixer weight sets chosen by the call the coder is inside.

Transforms: delta filters before a coder are old (PNG filters, kkrunchy's x86 transform); SVGO rewrites absolute paths as
relative ones, which changes the text for good and saves less here. Shipping the inverse as model-coded code, and doing it
reversibly for SVG paths in a JS packer, is the small new part.

## How it was made

Stochastic Sardine was built with an AI coding agent, and I want to be upfront about that. The research, the
implementation and the benchmarking were done by Anthropic's Claude Opus 5.5. It ran in Claude Code, with Claude Sonnet 5.5
sub-agents for parts of the implementation and measuring. The 0.3 work was done the same way: Opus 5.5 as the lead, Fable research
agents for the model and transform research, Sonnet for the implementation.

My part was direction and judgement. I set the goal (a packer to get our unreleased 64k intro under the limit), chose
which ideas to pursue, ruled on the results, and decided what shipped and how it is released.

That is also why the credits section above is long. The techniques come from the people and projects listed there, and
the model's work was mostly finding, combining and tuning them. Nothing in this README asks to be taken on trust: every
size in the tables is reproduced by `node bench/run.mjs`, from inputs fetched from their own repositories. If a number or
a credit is wrong, please open an issue.

## Licence

MIT, see [LICENSE](LICENSE). The benchmark inputs are not part of this package; `bench/run.mjs` fetches them from their
own repositories under their own licences.
