// Small deterministic test corpus.
import fs from 'node:fs';

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

export function text(n = 6000, seed = 7) {
  const r = rng(seed), words = ['the', 'sardine', 'predicts', 'next', 'byte', 'parrot', 'context', 'mixing', 'of', 'a', 'tiny', 'model'];
  let s = '';
  while (s.length < n) s += words[Math.floor(r() * r() * words.length)] + (r() < 0.1 ? '.\n' : ' ');
  return Buffer.from(s.slice(0, n));
}

export const jsSample = () => fs.readFileSync(new URL('../src/sardine.mjs', import.meta.url));

// non-ASCII JS: exercises the UTF-8 path (big mode) and the char map (js13k mode)
export const jsUnicode = () => Buffer.from(`const greet='Grüße, café — 🐟';console.log(greet.length,"ñ");\n`.repeat(20));

export function binary(n = 4000, seed = 3) {
  const r = rng(seed), b = Buffer.alloc(n);
  for (let i = 0; i < n; i++) b[i] = i % 3 ? Math.floor(r() * 256) : (128 + 100 * Math.sin(i / 17)) | 0;
  return b;
}

export const empty = () => Buffer.alloc(0);
export const oneByte = () => Buffer.from('x');
