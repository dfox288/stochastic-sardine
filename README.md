<p align="center"><img src="assets/stochastic-sardine-lockup.png" alt="Stochastic Sardine" width="560"></p>

# Stochastic Sardine

Every context-mixing packer is a tiny language model: it reads your intro one bit at a time and predicts the next byte.

Stochastic Sardine packs one JavaScript file (plus binary blobs, such as wasm or music data) into one self-unpacking HTML
page, for size-limited browser productions:

- **big mode** (default): pages judged on raw file size, such as 64k intros. 8 bits per byte in the page, a ~2 KB decoder.
- **js13k mode** (`--js13k`): pages judged inside a zip. 6-bit text the zip leaves alone, a ~0.6-1 KB decoder, and `--zip`
  writes the submission zip.

Node 20 or later, no dependencies.

## Usage

```sh
sardine intro.js -o intro.html                        # big mode
sardine intro.js --bin music.wasm -o intro.html       # + a blob, arrives as W0 (Uint8Array)
sardine intro.js --strong4 -o intro.html              # the strongest model, for 64k intros
sardine game.js --js13k --tune --zip game.zip -o index.html
```

Not on npm yet: from a checkout run `node bin/sardine.mjs` (or `npm link`). API: `import { packBig, packJs13k } from
'stochastic-sardine'`.

| option | |
|---|---|
| `-o, --out <file>` | the page to write |
| `--bin <file>` | a blob, delivered as a `Uint8Array` in `W0` (then `W1`, ...). Repeatable. `--wasm` is the same. |
| `--head <file>` | HTML before the scripts: doctype, title, style, canvas |
| `--strong`, `--strong2`, `--strong3`, `--strong4` | a larger model, see below |
| `--tune [n]` | search the model options on this input (minutes); writes `<out>.params.json` |
| `--params <file>` | start from a saved `.params.json` |
| `--fetch` | the page fetches its own bytes instead of reading them as text: about 0.2 KB smaller, but `file://` needs `--allow-file-access-from-files`. See below |
| `--xform` | byte-exact transforms (SVG path deltas, long strings moved), kept only if the page gets smaller |
| `--search [n]`, `--names <file>` | experimental: search a renaming of the short names (JS and GLSL) by the coder's own size, n rounds; apply a stored map. 0.03-0.08 % on the bench, see docs/names.md |
| `--onload` | call `window.onload` if your JS assigned one (your JS runs after the page has loaded) |
| `--zip <file>` | js13k mode: also write the submission zip |
| `--no-boost` | big mode without the boost stages, as 0.3.0 packed it |
| `--no-verify` | skip the check below |
| `--workers <n>` | threads for `--tune` |

Every page is decoded again in node and compared with the input byte for byte before `sardine` reports success.

## Which model

| | use it for | against the default |
|---|---|---|
| default | anything from ~8 KB up | |
| `--strong` | 30 KB and up | 0.3-0.7 % smaller, decodes ~25 % slower |
| `--strong2` | 70 KB and up | 2-4 % smaller, decodes ~1.6x slower, ~590 MB while decoding |
| `--strong3` | 64k intros; scales itself down on smaller inputs | 1-10 % smaller (8-10 % on 230-290 KB), decodes ~2.3x slower, ~740 MB while decoding |
| `--strong4` | 64k intros with minified JS or GLSL, when the bytes are worth the wait | another 0.4-2.1 % under `--strong3`, decodes 20-45 % slower than `--strong3`, about 100 MB more while decoding |

The strong models use `terser` and `zopfli` on the decoder when they are on `PATH` (optional, about 100 B). What each model
adds and how it was measured: [docs/models.md](docs/models.md).

## Against Mashi

Page bytes, no HTML head, no tuning, terser and zopfli on `PATH`. Percentages against the smallest Mashi 0.1.7 page
(`--no-progress-bar`):

| input | raw | Mashi 0.1.7 | Sardine default | Sardine `--strong3` | Sardine `--strong4` |
|---|---|---|---|---|---|
| [Set-A](https://github.com/ukonpower/set-a) (ukonpower; MIT) | 232,146 | 43,427 | 40,340 (-7.1 %) | 36,643 (-15.6 %) | **36,135 (-16.8 %)** |
| [Decompress of Empty](https://github.com/ukonpower/Decompress_of_Empty) (ukonpower; MIT) | 190,767 | 48,058 | 45,458 (-5.4 %) | 42,893 (-10.7 %) | **42,544 (-11.5 %)** |
| [Dante](https://github.com/SalvatorePreviti/js13k-2022) (Salvatore Previti, js13k 2022; MIT) | 37,206 | 14,444 | 13,592 (-5.9 %) | 13,415 (-7.1 %) | **13,357 (-7.5 %)** |
| [0mix](https://github.com/0b5vr/0mix) (0b5vr; CC BY-NC 4.0) | 234,625 | 48,062 | 43,657 (-9.2 %) | 39,418 (-18.0 %) | **38,974 (-18.9 %)** |
| our unreleased 64k intro (JS + wasm + music) | 286,742 | 71,697 | 66,698 (-7.0 %) | 61,073 (-14.8 %) | **59,812 (-16.6 %)** |

The price is decode time. In headless Chrome on an M5 Max, Mashi decodes Set-A in 1.25 s and `--strong3` in 4.34 s; our intro
takes 1.71 s against 5.71 s. `--strong4` adds a quarter to a half again (Set-A 7.8 s against 5.5 s for `--strong3` in a noisier
run, median of five loads; see `docs/models.md`). Mashi's decoder is WebAssembly with SIMD, Sardine's is JavaScript. Plan for several times that on
a compo PC. `node bench/run.mjs` reproduces the Sardine numbers for the open inputs.

In a zip (js13k, Dante, Sardine 0.2.0): the shipped page 13,312 B, roadroller 13,460 B, Sardine `--js13k --tune --zip`
**12,864 B**.

## What the page does with your code

**Big mode.** The loader inflates the decoder with `DecompressionStream`. The decoder rebuilds your JS and blobs and runs the
JS with a global `eval` after the page has loaded, so use `--onload` or call your entry point directly. It leaves the globals
`d`, `M`, `b`, `I`, `J`, `P` and `W0`, `W1`, ... behind, and the head must not use the element ids `j` or `k`. The page is read as
windows-1252, so the head needs `<meta charset=windows-1252>`. Works from `file://`.

**`--fetch`.** The page fetches its own URL as bytes, so it needs no charset. Use it on servers that send `charset=utf-8`, such as
GitHub Pages: the header overrides the `<meta>` and pages without `--fetch` do not run there.

**js13k mode.** The decoder runs while the page is parsed and `eval`s your JS in the global scope, so `onload` still fires.
JS only.

## Where it loses

- **Small inputs**: the fixed part is ~2.1 KB in big mode. Under ~8 KB use RegPack, a PNG bootstrap or plain zip.
- **Decode time**: Mashi decodes 1.3-1.9x faster than the default model and about 3.3x faster than `--strong3`. No progress bar.
- **Binary data**: blobs are coded as plain bytes; Mashi has a wasm model.
- **Tooling**: no heat map or size report; measured on one machine; young code.

## How it works

Both modes are bitwise context-mixing coders, PAQ style, feeding a binary rANS coder. The decoder is generated from the model
options, and the encoder runs that same generated code, so the two cannot drift. Most of the gain over other web packers comes
from grammar contexts (a bracket parser that runs over JS and the GLSL inside its strings, so `vec3(` and `mix(` get their own
statistics), scope-local contexts in `--strong4`, two layers of mixing, 8-bit output and per-input tuning. Details: [docs/models.md](docs/models.md).

## Credits

Almost nothing here is new; the combination is. Sardine stands on
[roadroller](https://github.com/lifthrasiir/roadroller) (lifthrasiir: sparse context selectors, the rANS-in-a-page
construction, the in-string flag, per-input search, and the idea of a CM packer for JS; it credits golf.horse),
**PAQ8 / lpaq** (Matt Mahoney and contributors) and [paq8px](https://github.com/hxim/paq8px) (mixer sets, APM/SSE, indirect
contexts, match models, slot checksums, and NestModel, which had the call context first),
[cmix](https://github.com/byronknoll/cmix) (Byron Knoll), [Crinkler](https://github.com/runestubbe/Crinkler) (Mentor and
Blueberry), Squishy (Ferris) and [Mashi](https://github.com/datatrash/mashi) (Sagacity),
[compeko](https://gist.github.com/0b5vr/09ee96ca2efbe5bf9d64dad7220e923b) (0b5vr),
[fetchcrunch](https://github.com/subzey/fetchcrunch) (subzey), [pnginator](https://github.com/gasman/pnginator) (gasman),
JsExe, and Tarhio's "On Compression of Parse Trees". Which idea came from where, in detail: [docs/models.md](docs/models.md).

## Contributors

- [0b5vr](https://github.com/0b5vr): `--fetch` (pages that fetch their own bytes, after compeko), and the CLI tests on Windows.

## How it was made

Stochastic Sardine was built with an AI coding agent, and I want to be upfront about that. The research, the implementation
and the benchmarking were done by Anthropic's Claude (Opus 5.5 as the lead, Fable for the research lanes, Sonnet for parts of
the implementation and measuring), running in Claude Code.

My part was direction and judgement: I set the goal (get our unreleased 64k intro under the limit), chose which ideas to
pursue, ruled on the results, and decided what shipped. The techniques come from the people and projects above; the model's
work was mostly finding, combining and tuning them. Every size here is reproduced by `node bench/run.mjs` from inputs fetched
from their own repositories. If a number or a credit is wrong, please open an issue.

## Licence

MIT, see [LICENSE](LICENSE). The benchmark inputs are not part of this package; `bench/run.mjs` fetches them under their own
licences.
