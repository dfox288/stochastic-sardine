# Name search (`--search`)

An intro's short names are free: which of `a`, `e`, `Au`, `BM` a variable gets changes nothing about what the program does,
but it changes what the coder sees (a name that has been seen after `vec3 ` or after `(` before is cheaper there). `--search`
picks a permutation of the movable names by the size the coder really produces, not by a model of it.

```
sardine intro.js --strong3 --search 40 -o intro.html     # 40 rounds; writes intro.names.json next to the page
sardine intro.js --strong3 --names intro.names.json -o intro.html   # apply the stored map, no search
```

API: `packBig(js, blobs, { strong: 3, search: 40 })` returns `names` (the map) and `sizes.names`;
`searchNames(js, { params, rounds, workers })` and `renameWith(js, map)` are exported on their own.

## What moves

- **JS names**: declared variables, parameters and functions, found with terser's scope analysis (terser must be on PATH; without it
  there are no JS names). Not moved: `arguments`, a name used as an object shorthand (`{a}`), every name that the program also uses
  as a free global (`Math`, an element reached by its id), and a global-scope declaration that is also read by text
  (`window.x`, a property name, a string).
- **GLSL names**: identifiers inside string literals that look like GLSL (`#version`, `void f(`, `uniform x`, `vec3` with a
  statement). Not moved: GLSL keywords and builtins, `gl_*`, swizzle-looking names (`x`, `rgb`, `st`), and any name that also appears
  as a property name, in a string that is not recognised as GLSL, or in a template literal (a uniform looked up by name).

A map is a bijection over the names it moves. The search checks that the renamed program has the same canonical form as the input
(every movable name replaced by the order of its first appearance), so a renaming that changed structure is a hard error. What it
cannot see: a name built at run time (`"u" + i`), a global read by another script or an HTML attribute (pass the HTML with `--head`
and its words count as read by text). Run the page.

## How it searches

Hill climbing over swaps of two names, scored by coding the JS part with the model of the run (so strong 3 means strong 3). One round
codes one candidate per worker thread (default up to 8, `--workers`), keeps the best if it is smaller, and tries the other helping swaps
that touch no common name together in the next round. A round costs about one coding of the input (5-20 s for a 200-300 KB input;
slower with many threads at once: the coder is memory-bound). Names are drawn from the more often used ones. Deterministic for a given
seed.

Measured (strong 3, 20 rounds, 10 threads; see `bench/search.mjs`): 0 to 0.08 % smaller pages, 5-8 minutes per 200-300 KB input; a 40-round search on a GLSL-heavy 64k input gave 0.1 %. The page is never larger than without the search (the decoder holds the part lengths, so the page is compared, not only the coded bytes).

The gain is small and bounded: strong 3 already models most of what a good naming would give, and the search only reorders what the
names are called. See the numbers in the changelog entry; the cost is minutes to an hour of search once, and a map file that must be
re-searched after the source changes much.
