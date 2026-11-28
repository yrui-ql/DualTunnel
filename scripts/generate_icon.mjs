#!/usr/bin/env node
/**
 * Generates a crisp 512x512 DualTunnel app icon PNG (emerald-to-blue translucent shield badge)
 * with zero external dependencies, ready for `pnpm tauri icon`.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZE = 512;
const pixels = Buffer.alloc(SIZE * SIZE * 4);

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function roundedRectSDF(x, y, cx, cy, hw, hh, r) {
  const dx = Math.abs(x - cx) - hw + r;
  const dy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
}

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const idx = (y * SIZE + x) * 4;
    const d = roundedRectSDF(x, y, SIZE / 2, SIZE / 2, 224, 224, 108);
    if (d > 1.2) {
      pixels[idx + 3] = 0;
      continue;
    }

    const aa = Math.max(0, Math.min(1, 1 - d));
    const t = (x * 0.45 + y * 0.55) / SIZE;
    // Deep sapphire -> emerald gradient
    let r = 18 + (24 - 18) * t;
    let g = 118 + (192 - 118) * t;
    let b = 242 + (132 - 242) * t;

    // Top subtle glass highlight
    if (y < SIZE * 0.45) {
      const h = (1 - y / (SIZE * 0.45)) * 0.22;
      r = r + (255 - r) * h;
      g = g + (255 - g) * h;
      b = b + (255 - b) * h;
    }

    // Center stylized shield silhouette (white)
    const nx = (x - SIZE / 2) / 130;
    const ny = (y - SIZE / 2 + 8) / 150;
    const inTop = ny >= -0.85 && ny <= 0.12 && Math.abs(nx) <= 0.78 - Math.max(0, -ny - 0.5) * 0.45;
    const inBot = ny > 0.12 && ny <= 0.92 && Math.abs(nx) <= 0.78 * (1 - ((ny - 0.12) / 0.8) ** 1.35);
    const inShield = inTop || inBot;

    if (inShield) {
      // Inner dual-tunnel chevron cutout
      const isLeftBar = nx > -0.34 && nx < -0.10 && ny > -0.35 && ny < 0.38;
      const isRightBar = nx > 0.10 && nx < 0.34 && ny > -0.35 && ny < 0.38;
      if (!isLeftBar && !isRightBar) {
        r = 250;
        g = 252;
        b = 255;
      }
    }

    pixels[idx] = Math.round(r);
    pixels[idx + 1] = Math.round(g);
    pixels[idx + 2] = Math.round(b);
    pixels[idx + 3] = Math.round(255 * aa);
  }
}

const rawRows = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) {
  rawRows[y * (SIZE * 4 + 1)] = 0;
  pixels.copy(rawRows, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(rawRows, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const outDir = path.resolve(import.meta.dirname, '..', 'src-tauri', 'icons');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'app-icon.png');
fs.writeFileSync(outFile, png);
console.log(`✅ Generated ${outFile} (${png.length} bytes)`);
