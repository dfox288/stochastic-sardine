// The command line: round trips through files, and clear errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decodeBigPage, decodeJs13kPage } from '../src/index.mjs';
import { unzipOne } from '../src/zip.mjs';
import * as C from './corpus.mjs';

const BIN = fileURLToPath(new URL('../bin/sardine.mjs', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sardine-test-'));
const f = (n, data) => { const p = path.join(dir, n); if (data) fs.writeFileSync(p, data); return p; };
const run = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('--help', () => {
  const r = run('--help');
  assert.equal(r.status, 0);
  assert.match(r.stdout, /usage: sardine <in\.js>/);
});

test('big mode with --bin and --wasm blobs and a head', () => {
  const js = f('a.js', C.text(2500)), b1 = f('a.bin', C.binary(900)), b2 = f('b.wasm', C.binary(300, 5)), head = f('h.html', '<!doctype html><title>t</title>');
  const r = run(js, '--bin', b1, '--wasm', b2, '--head', head, '-o', f('a.html'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /verified/);
  const pg = fs.readFileSync(f('a.html')), d = decodeBigPage(pg);
  assert.ok(pg.toString('latin1').startsWith('<!doctype html><meta charset=windows-1252><title>t</title>'));
  assert.deepEqual(d.js, fs.readFileSync(js));
  assert.deepEqual(Buffer.from(d.blobs[0]), fs.readFileSync(b1));
  assert.deepEqual(Buffer.from(d.blobs[1]), fs.readFileSync(b2));
});

test('js13k mode with --zip and --tune writes page, zip and params', () => {
  const js = f('g.js', C.jsSample());
  const r = run(js, '--js13k', '--tune', '16', '-o', f('g.html'), '--zip', f('g.zip'), '-q');
  assert.equal(r.status, 0, r.stderr);
  const pg = fs.readFileSync(f('g.html'));
  assert.deepEqual(decodeJs13kPage(pg).js, fs.readFileSync(js));
  assert.deepEqual(unzipOne(fs.readFileSync(f('g.zip'))), pg);
  const P = JSON.parse(fs.readFileSync(f('g.params.json'), 'utf8'));
  assert.ok(Array.isArray(P.sel));
  const again = run(js, '--js13k', '--params', f('g.params.json'), '-o', f('g2.html'), '-q');
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(fs.readFileSync(f('g2.html')), pg);
});

const errors = [
  [['x.js'], /no output file/],
  [[], /no input file/],
  [['a.js', '--js13k', '--bin', 'a.bin', '-o', 'o.html'], /js13k mode takes JS only/],
  [['a.js', '--zip', 'o.zip', '-o', 'o.html'], /--zip belongs to js13k mode/],
  [['a.js', '--frobnicate', '-o', 'o.html'], /unknown option --frobnicate/],
  [['a.js', 'b.js', '-o', 'o.html'], /one input file only/],
  [['missing.js', '-o', 'o.html'], /cannot read input .*missing\.js: ENOENT/],
  [['a.js', '-o'], /-o needs a value/],
];
for (const [args, msg] of errors) {
  test(`error: sardine ${args.join(' ')}`, () => {
    const r = run(...args.map((a) => (/\.(js|bin|html|zip)$/.test(a) ? path.join(dir, a) : a)));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, msg);
    assert.doesNotMatch(r.stderr, /at .*\.mjs:\d+/, 'no stack trace for a usage error');
  });
}

test('error: JS that is not UTF-8', () => {
  const r = run(f('bad.js', Buffer.from([0x61, 0xff, 0x62])), '-o', f('bad.html'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not valid UTF-8; pass binary data with --bin/);
});

test('error: head that uses the ids j or k', () => {
  const r = run(f('h2.js', 'x=1'), '--head', f('h2.html', '<canvas id=k>'), '-o', f('h2o.html'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ids j or k/);
});
