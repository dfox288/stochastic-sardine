// Compatibility with 0.2.x: whole pages (loader, deflated decoder, coded bytes) of the default model, --strong and js13k mode.
// Hashes taken from the 0.2.0 code (commit b8bdd6f). Strong runs with terser and zopfli off so the hashes do not depend on those tools.
// sp: 0 = without self-priming (2026-12-22), which the presets carry since; with sp: 0 the model is the one 0.2.0 shipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { packBig, packJs13k, DEFAULT_PARAMS } from '../src/index.mjs';
import * as C from '../test/corpus.mjs';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const CASES = {
  text: [() => C.text(6000), () => [], '7a9e4ffee82027c4', '41bc9bcdd9ece7e7'],
  glsl: [() => C.glsl(), () => [], '6033279f63d8caf0', '36538903d9bbbde3'],
  blobs: [() => C.text(3000), () => [C.binary(), C.binary(500, 9)], 'd7988e83ed63db32', 'e40cbb86680a26f7'],
};
for (const [name, [js, blobs, def, strong]] of Object.entries(CASES)) {
  test(`pages are byte-identical to 0.2.0: default and --strong, ${name}`, async () => {
    assert.equal(sha((await packBig(js(), blobs(), { verify: false, params: { ...DEFAULT_PARAMS, sp: 0 } })).page), def, 'default page changed');
    assert.equal(sha((await packBig(js(), blobs(), { strong: true, params: { terse: 0, zop: 0, sp: 0 }, verify: false })).page), strong, '--strong page changed');
  });
}
test('pages are byte-identical to 0.2.0: js13k', async () => {
  const z = await packJs13k(Buffer.from(C.text(3000).toString() + 'const a=1;'), { verify: false });
  assert.equal(sha(z.page), '0a51950adb7a8fce');
  assert.equal(sha(z.zip), '6ed48c3809b63b00');
});
// Break-it: the hashes must tell a changed page from an unchanged one.
test('the 0.2.0 page hashes tell the modes apart', async () => {
  const [js, blobs, def, strong] = CASES.text;
  assert.notEqual(sha((await packBig(js(), blobs(), { strong: 2, verify: false })).page), strong);
  assert.notEqual(sha((await packBig(js(), blobs(), { strong: true, params: { terse: 0, zop: 0, sp: 0 }, verify: false })).page), def);
  assert.notEqual(sha((await packBig(js(), blobs(), { verify: false })).page), def, 'the default preset (with self-priming) is a new page');
});
