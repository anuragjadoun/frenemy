import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUTPUT_DIR = path.resolve(process.cwd(), 'public', 'icons');

// Palette matching frenemy tactical editorial theme
const BG = [0x0d, 0x0d, 0x0f]; // #0D0D0F obsidian
const FG = [0xfa, 0xfa, 0xfb]; // #FAFAFB crisp white
const ACCENT = [0xc8, 0x1e, 0x2b]; // #C81E2B signal crimson

// Precompute CRC32 table for valid PNG chunk checksums
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);

  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgbBuffer) {
  // Build raw scanlines with filter byte 0 per row
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOffset = y * (stride + 1);
    raw[rowOffset] = 0;
    rgbBuffer.copy(raw, rowOffset + 1, y * stride, (y + 1) * stride);
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Signed distance to a crisp axis-aligned rectangle centered at (cx, cy).
 */
function inRect(x, y, x0, y0, x1, y1) {
  return x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

/**
 * Samples a single sub-pixel in normalized coordinates (-1..1).
 * `scale` shrinks the reticle for maskable safe zones.
 */
function sampleIconColor(nx, ny, scale) {
  const x = nx / scale;
  const y = ny / scale;
  const ax = Math.abs(x);
  const ay = Math.abs(y);

  // Subtle thin outer precision ring
  const dist = Math.hypot(x, y);
  if (Math.abs(dist - 0.56) <= 0.018) {
    return [0x38, 0x3a, 0x42]; // muted gunmetal ring
  }

  // Open-bracket corner arms (sharp crisp white)
  const bOuter = 0.72;
  const bInner = 0.44;
  const bThick = 0.068;

  const onCornerHoriz =
    inRect(ax, ay, bInner, bOuter - bThick, bOuter, bOuter);
  const onCornerVert =
    inRect(ax, ay, bOuter - bThick, bInner, bOuter, bOuter);
  if (onCornerHoriz || onCornerVert) {
    return FG;
  }

  // Precision crosshair tick marks (N, S, E, W)
  const tickThick = 0.036;
  const tickStart = 0.25;
  const tickEnd = 0.44;
  const onTickVert = ax <= tickThick && ay >= tickStart && ay <= tickEnd;
  const onTickHoriz = ay <= tickThick && ax >= tickStart && ax <= tickEnd;
  if (onTickVert || onTickHoriz) {
    return FG;
  }

  // Signal Crimson center target dot
  if (dist <= 0.135) {
    return ACCENT;
  }

  return BG;
}

function renderIcon(size, reticleScale) {
  const rgb = Buffer.alloc(size * size * 3);
  const samples = 4; // 4x4 supersampling for razor-sharp anti-aliasing
  const invSamples = 1 / (samples * samples);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;

      for (let sy = 0; sy < samples; sy++) {
        const y = ((py + (sy + 0.5) / samples) / size) * 2 - 1;
        for (let sx = 0; sx < samples; sx++) {
          const x = ((px + (sx + 0.5) / samples) / size) * 2 - 1;
          const color = sampleIconColor(x, y, reticleScale);
          r += color[0];
          g += color[1];
          b += color[2];
        }
      }

      const idx = (py * size + px) * 3;
      rgb[idx] = Math.round(r * invSamples);
      rgb[idx + 1] = Math.round(g * invSamples);
      rgb[idx + 2] = Math.round(b * invSamples);
    }
  }

  return encodePng(size, size, rgb);
}

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

const specs = [
  { file: 'icon-192.png', size: 192, scale: 0.92 },
  { file: 'icon-512.png', size: 512, scale: 0.92 },
  { file: 'maskable-512.png', size: 512, scale: 0.68 }, // generous ~20%+ safe zone padding
  { file: 'apple-touch-icon.png', size: 180, scale: 0.88 },
];

for (const spec of specs) {
  const outPath = path.join(OUTPUT_DIR, spec.file);
  const png = renderIcon(spec.size, spec.scale);
  fs.writeFileSync(outPath, png);
  console.log(`Generated ${spec.file} (${spec.size}x${spec.size}, ${png.length} bytes)`);
}
