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

// GLSL inside a JS template string, the kind of input the number contexts are for: literals in vec3(...) / mix(...) calls whose
// values repeat per function and argument position (as constants do in real shaders). Deterministic.
export function glsl(n = 14000, seed = 11) {
  const r = rng(seed), calls = ['vec3', 'mix', 'smoothstep', 'clamp', 'pow', 'vec2', 'dot'];
  const pool = Array.from({ length: 48 }, () => (r() * 2 - 1).toFixed(1 + Math.floor(r() * 3)).replace(/^(-?)0\./, '$1.'));
  const fav = calls.map(() => Array.from({ length: 4 }, () => Array.from({ length: 3 }, () => pool[Math.floor(r() * pool.length)])));
  let s = 'const SHADER=`#version 300 es\nprecision highp float;uniform float t;uniform vec2 R;out vec4 o;\n';
  for (let k = 0; s.length < n; k++) {
    const call = () => { const c = Math.floor(r() * calls.length), a = [0, 1, 2].map((i) => (r() < 0.8 ? fav[c][i][Math.floor(r() * 3)] : (r() * 9).toFixed(2))); return `${calls[c]}(${a.join(',')})`; };
    s += `float f${k}(vec3 p){vec3 q=${call()};float d=${call()}*p.x+${call()};return ${call()}+d;}\nvoid g${k}(){o=vec4(${call()},1);}\n`;
  }
  return Buffer.from(s + 'void main(){o=vec4(1);}`;\n');
}
