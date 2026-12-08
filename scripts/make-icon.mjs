import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * Draws the LocaCode app icon without any image dependency, then writes build/icon.png (512) and
 * build/icon.ico (256, PNG-in-ICO). The mark is the user-supplied LocaCode icon: a bone-white
 * diamond with a punched-out centre dot on near-black. Flat colours only, matching the UI rules.
 */

const BG = [10, 10, 11];
const BONE = [244, 241, 232];

const clamp01 = (value) => (value < 0 ? 0 : value > 1 ? 1 : value);

/** Signed distance to a diamond (rotated square) with half-diagonal `radius`. */
function sdDiamond(px, py, cx, cy, radius) {
  return Math.abs(px - cx) + Math.abs(py - cy) - radius;
}

function sdCircle(px, py, cx, cy, radius) {
  const dx = px - cx;
  const dy = py - cy;
  return Math.sqrt(dx * dx + dy * dy) - radius;
}

function blend(pixels, index, color, alpha) {
  if (alpha <= 0) return;
  const a = clamp01(alpha);
  for (let channel = 0; channel < 3; channel += 1) {
    pixels[index + channel] = Math.round(pixels[index + channel] * (1 - a) + color[channel] * a);
  }
  pixels[index + 3] = Math.round(pixels[index + 3] * (1 - a) + 255 * a);
}

function render(size) {
  const scale = size / 512;
  const pixels = new Uint8Array(size * size * 4);
  const diamond = 200;
  const dot = 58;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = (x + 0.5) / scale;
      const py = (y + 0.5) / scale;
      const index = (y * size + x) * 4;

      // Full-bleed near-black plate.
      blend(pixels, index, BG, 1);

      const shape = sdDiamond(px, py, 256, 256, diamond);
      blend(pixels, index, BONE, 0.5 - shape);

      const hole = sdCircle(px, py, 256, 256, dot);
      blend(pixels, index, BG, 0.5 - hole);
    }
  }
  return pixels;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    Buffer.from(pixels.buffer, pixels.byteOffset + y * size * 4, size * 4).copy(raw, rowStart + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeIco(png, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size;
  entry[1] = size >= 256 ? 0 : size;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8);
  entry.writeUInt32LE(22, 12);
  return Buffer.concat([header, entry, png]);
}

const out = path.join(process.cwd(), 'build');
await fs.mkdir(out, { recursive: true });
await fs.writeFile(path.join(out, 'icon.png'), encodePng(512, render(512)));
await fs.writeFile(path.join(out, 'icon.ico'), encodeIco(encodePng(256, render(256)), 256));
console.log(`Wrote ${path.join(out, 'icon.png')} and ${path.join(out, 'icon.ico')}`);
