// Binary rANS encoder with an arbitrary output radix (Duda's asymmetric numeral systems, range variant, one bit at a time).
//
// The state x lives in [LOW, LOW * radix) with LOW = 2^(28 - ceil(log2 radix)). A bit with probability u / 2^scaleBits of
// being 1 owns the slot range [0, u) when it is 1 and [u, 2^scaleBits) when it is 0. rANS is last-in first-out, so the
// encoder walks the bits backwards and the decoder (generated JS in the page) reads them forwards:
//
//   decoder, per bit:   while (x < LOW) x = x * radix + nextDigit();
//                       slot = x % 2^scaleBits; bit = slot < u;
//                       x = (bit ? u : 2^scaleBits - u) * (x >> scaleBits) + slot - (bit ? 0 : u);
//
// The output is the final state as big-endian digits followed by the renormalisation digits in reading order. Both page
// decoders in this package start from x = 0 and read digits until x >= LOW, so the state header needs no length field.
// (The same construction as roadroller's AnsEncoder, which first showed it working with a non-power-of-two radix in a page.)

const STATE_BITS = 28;

const ceilLog2 = (n) => {
  let b = 0;
  while (2 ** b < n) b++;
  return b;
};

/**
 * @param {ArrayLike<number>} bits   0 or 1 per coded bit, in decoding order
 * @param {ArrayLike<number>} probs  per bit, P(bit = 1) * 2^scaleBits, an integer in [1, 2^scaleBits - 1]
 * @param {{ radix: number, scaleBits: number }} opts
 * @returns {number[]} digits in [0, radix)
 */
export function ransEncode(bits, probs, { radix, scaleBits }) {
  const n = bits.length;
  if (probs.length !== n) throw new Error('rans: bits and probs differ in length');
  const lowBits = STATE_BITS - ceilLog2(radix), low = 2 ** lowBits, total = 2 ** scaleBits;
  if (lowBits < scaleBits) throw new Error('rans: probability scale too fine for this radix');
  const shift = lowBits - scaleBits;
  const tail = [];
  let x = low;
  for (let i = n - 1; i >= 0; i--) {
    const u = probs[i];
    if (!(u >= 1 && u < total) || u !== Math.floor(u)) throw new Error(`rans: bad probability ${u} at bit ${i}`);
    const bit = bits[i];
    const size = bit ? u : total - u, start = bit ? 0 : u;
    // keep x below size * LOW * radix / total so that the coded state stays below LOW * radix
    const max = size * radix * 2 ** shift;
    while (x >= max) {
      tail.push(x % radix);
      x = Math.floor(x / radix);
    }
    x = Math.floor(x / size) * total + (x % size) + start;
  }
  const head = [];
  for (; x > 0; x = Math.floor(x / radix)) head.push(x % radix);
  head.reverse();
  tail.reverse();
  return head.concat(tail);
}
