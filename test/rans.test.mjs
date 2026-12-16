// The rANS encoder against a straight transcription of the page decoders' step, for both radices the pages use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ransEncode } from '../src/rans.mjs';

function decode(digits, probs, radix, scaleBits) {
  const low = 2 ** (28 - Math.ceil(Math.log2(radix))), t = 2 ** scaleBits, out = [];
  let x = 0, r = 0;
  for (const u of probs) {
    while (x < low) x = x * radix + digits[r++];
    const slot = x % t, bit = slot < u ? 1 : 0;
    x = (bit ? u : t - u) * Math.floor(x / t) + slot - (bit ? 0 : u);
    out.push(bit);
  }
  return out;
}

for (const [radix, scaleBits] of [[254, 17], [254, 18], [64, 17]]) {
  test(`radix ${radix}, ${scaleBits}-bit probabilities: random bits round-trip`, () => {
    let s = 12345;
    const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
    const n = 20000, bits = [], probs = [];
    for (let i = 0; i < n; i++) {
      // skewed and extreme probabilities, odd as the models make them
      const p = i % 7 === 0 ? (rnd() < 0.5 ? 1 : 2 ** scaleBits - 1) : (Math.floor(rnd() * 2 ** scaleBits) | 1);
      probs.push(Math.min(p, 2 ** scaleBits - 1));
      bits.push(rnd() < probs[i] / 2 ** scaleBits ? 1 : 0);
    }
    const d = ransEncode(bits, probs, { radix, scaleBits });
    assert.ok(d.every((x) => x >= 0 && x < radix && Number.isInteger(x)));
    assert.deepEqual(decode(d, probs, radix, scaleBits), bits);
  });
}

test('empty input codes to the initial state only', () => {
  assert.deepEqual(decode(ransEncode([], [], { radix: 254, scaleBits: 17 }), [], 254, 17), []);
  assert.equal(ransEncode([], [], { radix: 64, scaleBits: 17 }).length, 4);   // 2^22 in radix 64
});

test('bad probabilities are rejected', () => {
  assert.throws(() => ransEncode([1], [0], { radix: 254, scaleBits: 17 }), /bad probability/);
  assert.throws(() => ransEncode([1], [2 ** 17], { radix: 254, scaleBits: 17 }), /bad probability/);
});
