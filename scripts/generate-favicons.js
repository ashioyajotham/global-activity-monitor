'use strict';

/**
 * scripts/generate-favicons.js — Zero-Dependency Raster Favicon Generator
 *
 * Renders 4× supersampled, anti-aliased raster versions of `public/favicon.svg`
 * for full Safari (macOS/iOS), Chrome, Firefox, and Edge compatibility:
 *   - public/favicon-32x32.png (32×32 PNG)
 *   - public/apple-touch-icon.png (180×180 PNG)
 *   - public/favicon.ico (ICO wrapping the 32×32 PNG)
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c ^= buf[i];
        for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
}

function encodePng(width, height, rgba) {
    const stride = width * 4 + 1;
    const raw = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        raw[y * stride] = 0; // filter None
        rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const idat = zlib.deflateSync(raw, { level: 9 });
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    return Buffer.concat([
        sig,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function blendOver(dst, src, alpha) {
    const a = Math.max(0, Math.min(1, alpha));
    const inv = 1 - a;
    return [
        dst[0] * inv + src[0] * a,
        dst[1] * inv + src[1] * a,
        dst[2] * inv + src[2] * a,
        Math.min(1, dst[3] + a * (1 - dst[3])),
    ];
}

function insideRoundedRect(x, y, size, radius) {
    if (radius <= 0) return true;
    const cx = Math.min(Math.max(x, radius), size - radius);
    const cy = Math.min(Math.max(y, radius), size - radius);
    return Math.hypot(x - cx, y - cy) <= radius;
}

function renderRadarPng(size, { rounded = true } = {}) {
    const rgba = Buffer.alloc(size * size * 4);
    const ss = 4; // 4×4 supersampling for crisp edges
    const bg = [13, 16, 21];       // #0d1015
    const outerCol = [45, 56, 75]; // #2d384b
    const innerCol = [56, 189, 248]; // #38bdf8
    const dotCol = [34, 197, 94];  // #22c55e

    const scale = size / 32;
    const cornerR = rounded ? 7 * scale : 0;
    const center = size / 2;
    const rOuter = 10.5 * scale;
    const wOuter = 0.85 * scale;
    const rInner = 5.5 * scale;
    const wInner = 0.65 * scale;
    const rDot = 2.75 * scale;

    for (let py = 0; py < size; py++) {
        for (let px = 0; px < size; px++) {
            let rAcc = 0, gAcc = 0, bAcc = 0, aAcc = 0;
            for (let sy = 0; sy < ss; sy++) {
                for (let sx = 0; sx < ss; sx++) {
                    const x = px + (sx + 0.5) / ss;
                    const y = py + (sy + 0.5) / ss;
                    if (!insideRoundedRect(x, y, size, cornerR)) continue;
                    let col = [bg[0], bg[1], bg[2], 1];
                    const d = Math.hypot(x - center, y - center);
                    if (Math.abs(d - rOuter) <= wOuter) {
                        col = blendOver(col, outerCol, 1);
                    }
                    if (Math.abs(d - rInner) <= wInner) {
                        col = blendOver(col, innerCol, 0.58);
                    }
                    if (d <= rDot) {
                        col = blendOver(col, dotCol, 1);
                    }
                    rAcc += col[0] * col[3];
                    gAcc += col[1] * col[3];
                    bAcc += col[2] * col[3];
                    aAcc += col[3];
                }
            }
            const samples = ss * ss;
            const outA = aAcc / samples;
            const idx = (py * size + px) * 4;
            if (outA > 0) {
                rgba[idx] = Math.round(rAcc / aAcc);
                rgba[idx + 1] = Math.round(gAcc / aAcc);
                rgba[idx + 2] = Math.round(bAcc / aAcc);
                rgba[idx + 3] = Math.round(outA * 255);
            }
        }
    }
    return encodePng(size, size, rgba);
}

function wrapPngInIco(pngBuf, size = 32) {
    // ICONDIR (6 bytes) + ICONDIRENTRY (16 bytes) + PNG payload
    const header = Buffer.alloc(22);
    header.writeUInt16LE(0, 0);          // reserved
    header.writeUInt16LE(1, 2);          // type = 1 (ICO)
    header.writeUInt16LE(1, 4);          // count = 1 image
    header[6] = size >= 256 ? 0 : size;  // width
    header[7] = size >= 256 ? 0 : size;  // height
    header[8] = 0;                       // color palette
    header[9] = 0;                       // reserved
    header.writeUInt16LE(1, 10);         // color planes
    header.writeUInt16LE(32, 12);        // bits per pixel
    header.writeUInt32LE(pngBuf.length, 14);
    header.writeUInt32LE(22, 18);        // offset to image bytes
    return Buffer.concat([header, pngBuf]);
}

function main() {
    fs.mkdirSync(PUBLIC_DIR, { recursive: true });
    const png32 = renderRadarPng(32, { rounded: true });
    const png180 = renderRadarPng(180, { rounded: false });
    const ico32 = wrapPngInIco(png32, 32);

    fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon-32x32.png'), png32);
    fs.writeFileSync(path.join(PUBLIC_DIR, 'apple-touch-icon.png'), png180);
    fs.writeFileSync(path.join(PUBLIC_DIR, 'favicon.ico'), ico32);
    console.log(`[favicons] Wrote favicon-32x32.png (${png32.length}B), apple-touch-icon.png (${png180.length}B), favicon.ico (${ico32.length}B)`);
}

if (require.main === module) main();
module.exports = { renderRadarPng, wrapPngInIco };
