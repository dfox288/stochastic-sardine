// A one-entry zip (index.html) whose deflate stream is cut into separately compressed segments: each segment ends in a
// sync flush, so the raw streams concatenate and the last one finishes. The 6-bit payload then gets its own Huffman table
// instead of sharing one with the decoder text. Same layout as `zip -X` (no extra fields); any unzip returns the page.
import zlib from 'node:zlib';

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
export function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

export function deflateSegments(segs) {
  let best = null;
  for (const memLevel of [8, 9]) for (const strategy of [0, 1]) {
    const z = Buffer.concat(segs.map((s, i) => zlib.deflateRawSync(s, {
      level: 9, memLevel, strategy, finishFlush: i < segs.length - 1 ? zlib.constants.Z_SYNC_FLUSH : zlib.constants.Z_FINISH,
    })));
    if (!best || z.length < best.length) best = z;
  }
  return best;
}

export function zipSegments(segs, name = 'index.html') {
  const data = Buffer.concat(segs), z = deflateSegments(segs), crc = crc32(data), nm = Buffer.from(name);
  const DOSTIME = 0x21000000;   // 1980-01-01 00:00, so the zip is reproducible
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(8, 8);
  lh.writeUInt32LE(DOSTIME, 10); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(z.length, 18); lh.writeUInt32LE(data.length, 22);
  lh.writeUInt16LE(nm.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0, 8); cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(DOSTIME, 12); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(z.length, 20); cd.writeUInt32LE(data.length, 24);
  cd.writeUInt16LE(nm.length, 28);
  const eo = Buffer.alloc(22);
  eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(1, 8); eo.writeUInt16LE(1, 10); eo.writeUInt32LE(46 + nm.length, 12);
  eo.writeUInt32LE(30 + nm.length + z.length, 16);
  return Buffer.concat([lh, nm, z, cd, nm, eo]);
}

// read back the single entry of a zip written above (stored or deflated), for tests and --verify
export function unzipOne(zip) {
  if (zip.readUInt32LE(0) !== 0x04034b50) throw new Error('zip: no local header');
  const method = zip.readUInt16LE(8), crc = zip.readUInt32LE(14), csize = zip.readUInt32LE(18), n = zip.readUInt16LE(26), x = zip.readUInt16LE(28);
  const body = zip.subarray(30 + n + x, 30 + n + x + csize);
  const data = method === 8 ? zlib.inflateRawSync(body) : Buffer.from(body);
  if (crc32(data) !== crc) throw new Error('zip: crc mismatch');
  return data;
}
