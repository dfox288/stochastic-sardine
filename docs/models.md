# Models in detail

The README has the short version. This page has the long one: what each big-mode model adds, what it costs, and the numbers each
release measured. Numbers in a section are from the release that added it.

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

## Strong 3 mode

`--strong3` (big mode only; API: `packBig(js, blobs, { strong: 3 })`) is strong 2 with a larger model. The default model,
`--strong` and `--strong2` stay byte for byte what they were in 0.4.0 (tests pin all of them). It adds:

- **parse-state contexts without the previous byte**: bracket kind, argument index and the statement's first words as contexts
  of their own, so the grammar state predicts even where the byte before it has never been seen in that state; plus a bracket
  and statement history;
- **a run map per context** (does this context keep predicting the same byte?), only for inputs of 96 KB or more;
- **mixer weight-set selectors found by search** on a set of inputs, in place of hand-picked ones;
- **skipping tiny mixer updates**: a weight set whose step would be under 0.02 / learning rate is not updated. Most bits are
  predicted well, so this removes about 18 % of the decode time and makes the page about 80 B smaller, not larger;
- the rANS radix 255 in place of 254.

It is cut down by input size, so it does not lose on small inputs the way strong 2 does.

Page bytes, no HTML head, terser and zopfli on `PATH`, no tuning, against Mashi 0.1.7 `--no-progress-bar`:

| input | raw | Mashi | 0.4.0 default | `--strong2` | `--strong3` |
|---|---|---|---|---|---|
| Set-A | 232,146 | 43,427 | 40,339 (-7.1 %) | 38,956 (-10.3 %) | **36,720 (-15.4 %)** |
| Decompress of Empty | 190,767 | 48,058 | 45,479 (-5.4 %) | 44,537 (-7.3 %) | **42,965 (-10.6 %)** |
| Dante (big mode) | 37,206 | 14,444 | 13,647 (-5.5 %) | 13,840 (-4.2 %) | **13,488 (-6.6 %)** |
| 0mix | 234,625 | 48,062 | 43,707 (-9.1 %) | 41,633 (-13.4 %) | **39,502 (-17.8 %)** |
| our unreleased 64k intro (JS + wasm + music) | 286,742 | 71,697 | 66,662 (-7.0 %) | 64,411 (-10.2 %) | **61,136 (-14.7 %)** |

Decode time in headless Chrome on an M5 Max, best of 3, Mashi / `--strong2` / `--strong3`: Set-A 1.25 / 3.29 / 4.34 s,
Decompress of Empty 1.09 / 2.84 / 3.79 s, Dante 0.25 / 0.58 / 0.70 s, 0mix 1.29 / 3.18 / 4.42 s, the intro 1.71 / 3.93 / 5.71 s.

**The cost:** about 3.3 times Mashi's decode time and about 1.4 times strong 2's, and about 150 MB more typed arrays than strong 2
while decoding (the intro's page peaked at about 1.4 GB of browser memory, strong 2 at 1.2 GB). On a compo PC plan for several times
the decode times above. Our unreleased 64k intro now ships with it: 3,275 B smaller than with strong 2, same pixels, same audio.

## Strong 4 mode

`--strong4` (big mode only; API: `packBig(js, blobs, { strong: 4 })`) is strong 3 with a model of **where it is**. Up to strong 3
every context keeps one set of counts for the whole file, so the names and constants of one function are mixed with those of all
others. It adds:

- **scope-local contexts**: the word or number typed so far (and a few other contexts) hashed together with the position where the
  current scope began: the last `}`, the last `{`, the last backtick (a shader in a template string), the last end of a block and of
  a function. Each scope starts on fresh slots and learns its own statistics;
- **a declared-locals mask**: which single lower-case letters this function has used so far. The first sight of a local is its
  declaration, so this is the set of names that can be used; where a minifier names locals in order of declaration it also says which
  name comes next;
- **the last new local** of the function, for one- and two-letter names;
- **a ninth mixer** whose weight set is picked by the statement's first word, the bracket kind, the last token and the word length.

It drops what these make redundant or what no longer pays: the short match model (and with it the expected-bytes context), the
statement-start context, one number context and a few sparse contexts, with retuned rates. Weights are Float32. Like strong 3 it is
cut down by input size.

**lp.** "End of a block" and "end of a function" are bracket depths, and which depths those are depends on how the input is wrapped
(an outer IIFE or an array of shader strings shifts them). They are not fixed: when `params.lp` is not given, `packBig` packs the input
once with each of seven candidates (`[2,1]` to `[7,6]`, and `[0,0]` = no depth-based scopes) on up to four threads, takes the smallest
and writes it into the params, so a saved `.params.json` does not search again.

What lp is worth (page bytes, terser and zopfli on `PATH`; "worst depth pair" leaves `[0,0]` out):

| input | `--strong3` | strong 4, `[0,0]` | strong 4, worst depth pair | strong 4, searched |
|---|---|---|---|---|
| Set-A | 36,643 | 36,241 | 36,185 | 36,135 `[2,1]` |
| Decompress of Empty | 42,893 | 42,645 | 42,587 | 42,544 `[6,5]` |
| Dante (big mode) | 13,415 | 13,383 | 13,370 | 13,357 `[2,1]` |
| 0mix | 39,418 | 39,115 | 39,082 | 38,974 `[7,6]` |
| our unreleased 64k intro | 61,073 | 60,399 | 60,371 | 59,812 `[6,5]` |

So the scope contexts help without any depth (`[0,0]`), the searched depths add up to 0.4 % on the open inputs and about 1 % on our
intro, whose shader functions sit deeper than a fixed guess would look.

**What it does not do.** It is a lexical guess, not a parser: the scopes are positions of brackets in the byte stream, and the mask
only knows single lower-case letters. Hand-written, unminified code with long names gains less from the mask.

**The cost.** Decode time in headless Chrome on an M5 Max, median of 5 loads (the fastest in brackets), against the 0.6.0 `--strong3`
page of the same input:

| input | `--strong3` 0.6.0 | `--strong4` | |
|---|---|---|---|
| Set-A | 5.5 s (4.9) | 7.8 s (7.4) | +41 % |
| Decompress of Empty | 5.9 s (4.7) | 7.4 s (6.4) | +24 % |
| Dante (big mode) | 1.1 s (1.0) | 1.6 s (1.4) | +43 % |
| 0mix | 7.3 s (5.6) | 10.4 s (7.2) | +42 % |
| our unreleased 64k intro | 9.4 s (7.2) | 11.3 s (10.0) | +20 % |

The loads of one page spread widely (up to a factor of two), so read the percentages as "a quarter to a half longer", not to the
digit; the absolute times are higher than the ones in the README, which are from a quieter run. Memory: the typed arrays grow from
870 to 965 MB on the 190-290 KB inputs, and the browser's peak by about 120 MB (1.48 to 1.60 GB over all its processes).

Prior art: cache and locality language models (Kuhn and De Mori, "A cache-based natural language model for speech recognition",
IEEE PAMI 12(6), 1990; for program text, Tu, Su and Devanbu, "On the localness of software", FSE 2014); identifiers coded through
separate local and global symbol tables in a JavaScript compressor (Burtscher, Livshits, Sinha and Zorn, "JSZap: compressing
JavaScript code", USENIX WebApps 2010); PAQ8's column and record contexts and mixer selector contexts (Matt Mahoney and
contributors), which key statistics to a position in the structure. None of these, as far as we know, hashes a context with the
start of the current scope inside a context-mixing coder; we would not be surprised if something does.

## Self-priming

Every big-mode preset (default, `--strong`, `--strong2`, `--strong3`, `--strong4`; option `sp`) primes the model before it decodes: the decoder
runs its model over its own source text, updating it as if it had coded those bytes, and only then decodes the payload. The text is
the decoder closure, which the page has anyway: the decoder keeps it in the global `P` and reads `P+''` (Function.prototype.toString
returns the exact source text). The encoder primes on the same text, cut from the generated decoder (`primeText`). The decoder is
minified JS like the payload, so the model starts warm: the word, bracket and number statistics, `Math.`, `new Float64Array(`,
`.length` are not new any more.

It costs 35 to 44 B of deflated decoder and nothing in the loader, and saves 37 to 132 B of coded data. Page bytes, no head,
terser and zopfli on `PATH`, against the same preset without `sp`:

| input | default | `--strong` | `--strong2` | `--strong3` |
|---|---|---|---|---|
| Set-A | +1 | -6 | -43 | -70 |
| Decompress of Empty | -21 | -45 | -60 | -66 |
| Dante (big mode) | -55 | -70 | -88 | -73 |
| 0mix | -50 | -55 | -82 | -79 |
| our unreleased 64k intro (JS + wasm + music, strong 3) | | | | -56 |

Decode time in headless Chrome: about 0.1 s more (the priming text is about 5 KB, run through the full model while the JIT warms up),
0-4 % on the 190-290 KB inputs.

What was tried and dropped (strong 3 and the default model, Dante and Set-A): a lower or higher learning rate while priming (x0.25,
x0.5, x2), no mixer updates or no APM updates while priming: all equal or worse. A fixed dictionary of frequent intro words (20 or 60
words, chosen leave-one-out) in the decoder as a comment: it costs about 110 / 280 B of deflated decoder and saves 30 / 90 B. Handing
the whole inflated decoder text over from the loader (`.then(t=>(0,eval)(D=t))`) primes on a little more text but costs ~12 B of
loader: about equal. A named function expression (`function f(){..}`) in place of the arrow in `P` is as short, but made strong 2
pages decode 1.7x slower in Chrome 160.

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

## Benchmarks of 0.2.0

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
