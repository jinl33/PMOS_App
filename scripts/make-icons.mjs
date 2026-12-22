// Generates the PWA icons (no dependencies): sage field, cream ring, cream center dot.
// Usage: node scripts/make-icons.mjs public/icons
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const SAGE = [0x55, 0x71, 0x63];
const CREAM = [0xfa, 0xf9, 0xf6];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * opts.corner: rounded-square corner radius as a fraction of size (0 = full bleed).
 * opts.scale: artwork scale (maskable keeps it inside the 80% safe zone).
 */
function render(size, { corner, scale }) {
  const SS = 4; // supersampling per axis
  const out = Buffer.alloc(size * size * 4);
  const c = size / 2;
  const ringOuter = 0.3 * scale * size;
  const ringInner = 0.215 * scale * size;
  const dot = 0.075 * scale * size;
  const r = corner * size;
  const insideShape = (x, y) => {
    if (r === 0) return true;
    const dx = Math.max(r - x, 0, x - (size - r));
    const dy = Math.max(r - y, 0, y - (size - r));
    return dx * dx + dy * dy <= r * r;
  };
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let cover = 0;
      let cream = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = px + (sx + 0.5) / SS;
          const y = py + (sy + 0.5) / SS;
          if (!insideShape(x, y)) continue;
          cover++;
          const d = Math.hypot(x - c, y - c);
          if ((d <= ringOuter && d >= ringInner) || d <= dot) cream++;
        }
      }
      const i = (py * size + px) * 4;
      const t = cover ? cream / cover : 0;
      for (let k = 0; k < 3; k++) out[i + k] = Math.round(SAGE[k] * (1 - t) + CREAM[k] * t);
      out[i + 3] = Math.round((cover / (SS * SS)) * 255);
    }
  }
  return png(size, out);
}

const outDir = process.argv[2];
fs.mkdirSync(outDir, { recursive: true });
const files = {
  "icon-192.png": render(192, { corner: 0.22, scale: 1 }),
  "icon-512.png": render(512, { corner: 0.22, scale: 1 }),
  "icon-maskable-512.png": render(512, { corner: 0, scale: 0.8 }),
  "apple-touch-icon.png": render(180, { corner: 0, scale: 0.9 }),
};
for (const [name, data] of Object.entries(files)) {
  fs.writeFileSync(path.join(outDir, name), data);
  console.log(name, data.length, "bytes");
}
