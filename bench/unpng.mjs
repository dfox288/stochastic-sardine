// Extract the JS from a JsExe / pnginator page (PNG, 8-bit grayscale, one byte per pixel, text up to the first 0 pixel),
// without running the page: parse the chunks, inflate IDAT, undo the row filters.
import zlib from 'node:zlib';
export function unpng(b) {
let i = 8, W, H, bpp, idat = [];
while (i + 8 <= b.length) {
  const n = b.readUInt32BE(i), t = b.toString('latin1', i + 4, i + 8);
  if (t === 'IHDR') { W = b.readUInt32BE(i + 8); H = b.readUInt32BE(i + 12); const depth = b[i + 16], ct = b[i + 17]; if (depth !== 8) throw new Error('depth ' + depth); bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct]; }
  if (t === 'IDAT') idat.push(b.subarray(i + 8, i + 8 + n));
  if (t === 'IEND' || t === 'IDAT' && 0) break;
  if (!/^[A-Za-z]{4}$/.test(t) || t !== 'IHDR' && t !== 'IDAT' && t !== 'IEND' && idat.length) break;   // the html tail masquerades as a chunk
  i += 12 + n;
}
const raw = zlib.inflateSync(Buffer.concat(idat)), stride = W * bpp, out = Buffer.alloc(stride * H);
for (let y = 0; y < H; y++) {
  const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = out.subarray(y * stride, (y + 1) * stride), up = y ? out.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
  for (let x = 0; x < stride; x++) {
    const a = x >= bpp ? row[x - bpp] : 0, u = up[x], c = x >= bpp ? up[x - bpp] : 0;
    const pr = () => { const p = a + u - c, pa = Math.abs(p - a), pb = Math.abs(p - u), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? u : c; };
    row[x] = (src[x] + [0, a, u, (a + u) >> 1, f === 4 ? pr() : 0][f]) & 255;
  }
}
const px = bpp === 1 ? out : Buffer.from(Array.from({ length: W * H }, (_, k) => out[k * bpp]));
const end = px.indexOf(0);
return px.subarray(0, end < 0 ? px.length : end);
}
