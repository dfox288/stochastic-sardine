// Scoring functions the tuners run in worker threads.
import { tuneScore } from './big.mjs';
import { pack } from './sardine13k.mjs';
import { zipSegments } from './zip.mjs';

// big mode: coded bytes + deflated decoder (head, loader and tags do not change with the parameters)
export const big = ({ bytes, lens }, O) => tuneScore(bytes, lens, O);

// js13k mode: the segmented zip, ties broken by the coded size
export const js13k = ({ bytes, head, tail }, O) => {
  const r = pack(Buffer.from(bytes), O, head, tail);
  return zipSegments(r.parts).length * 1e6 + r.blob.length;
};
