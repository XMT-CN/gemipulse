#!/usr/bin/env node
/**
 * normalize-pet-pack.mjs
 *
 * Fixes Stiffness Root-Cause M1 (independent auto-fit zoom distortion) by normalizing
 * all poses of a GemiPulse pet pack onto a 384x384 straight-RGBA canvas (cx = 192)
 * with UNIFIED CHARACTER HEAD/TORSO SCALE and category-aware foot/ground anchoring:
 *
 * - Standing / Walking poses (`idle`, `idle2`, `walk1`, `walk_pass`, `walk2`,
 *   `wave`, `thinking`, `tool`, `pat`, `dizzy`, `working`):
 *     feet anchored at `footY = 358`, unified head width (~150-165px outer head),
 *     total standing height ~300-315px (leaving top headroom y=0..50 for jumps/stretch).
 * - Blink / Locked variants (`idle2`):
 *     exact 1:1 transform lock to `idle` so `idle -> idle2` has 0.00px body shift.
 * - Seated / Curled poses (`sit`, `sleep`):
 *     bottom anchored at `footY = 358` with the SAME head pixel width, so total height
 *     is naturally shorter (~235-265px) — sitting lowers her head instead of zooming up.
 * - Airborne / Tall poses (`happy`, `cheer`, `stretch`, `drag`):
 *     SAME head pixel width; `stretch` plants feet at `footY = 358` reaching into upper
 *     headroom; `happy` bounces lightly (`footY = 352`); `cheer` jumps airborne
 *     (`footY = 334`); `drag` dangles from upper headroom (`topY = 24`).
 *
 * Also performs optional #00FF00 green-screen or #FFFFFF studio-white chroma extraction
 * with mathematical spill decontamination so sprites render with ZERO white/green fringe
 * on both dark (#1e1f26) and light (#f5f6fa) backgrounds.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodeStandardPngBuffer(buf) {
  if (buf.length < 32 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;
    const chunk = buf.subarray(dataStart, dataEnd);

    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8];
      colorType = chunk[9];
      interlace = chunk[12];
    } else if (type === "PLTE") {
      palette = chunk;
    } else if (type === "tRNS") {
      trns = chunk;
    } else if (type === "IDAT") {
      idatChunks.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    off = dataEnd + 4;
  }

  if (!width || !height || bitDepth !== 8 || interlace !== 0) return null;
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : 0;
  if (!channels) return null;

  const compressed = Buffer.concat(idatChunks);
  const inflated = zlib.inflateSync(compressed);
  const stride = width * channels;
  if (inflated.length < height * (1 + stride)) return null;

  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const fType = inflated[y * (1 + stride)];
    const srcRow = y * (1 + stride) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let i = 0; i < stride; i++) {
      const raw = inflated[srcRow + i];
      const a = i >= channels ? recon[dstRow + i - channels] : 0;
      const b = y > 0 ? recon[prevRow + i] : 0;
      const c = (y > 0 && i >= channels) ? recon[prevRow + i - channels] : 0;
      let val = raw;
      if (fType === 1) val = (raw + a) & 0xff;
      else if (fType === 2) val = (raw + b) & 0xff;
      else if (fType === 3) val = (raw + ((a + b) >> 1)) & 0xff;
      else if (fType === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
      recon[dstRow + i] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    rgba.set(recon);
  } else if (colorType === 2) {
    for (let p = 0; p < width * height; p++) {
      rgba[p * 4] = recon[p * 3];
      rgba[p * 4 + 1] = recon[p * 3 + 1];
      rgba[p * 4 + 2] = recon[p * 3 + 2];
      rgba[p * 4 + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let p = 0; p < width * height; p++) {
      const g = recon[p * 2];
      rgba[p * 4] = g;
      rgba[p * 4 + 1] = g;
      rgba[p * 4 + 2] = g;
      rgba[p * 4 + 3] = recon[p * 2 + 1];
    }
  } else if (colorType === 3 && palette) {
    for (let p = 0; p < width * height; p++) {
      const idx = recon[p];
      rgba[p * 4] = palette[idx * 3] ?? 0;
      rgba[p * 4 + 1] = palette[idx * 3 + 1] ?? 0;
      rgba[p * 4 + 2] = palette[idx * 3 + 2] ?? 0;
      rgba[p * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

export function loadImageRGBA(filePath) {
  const buf = fs.readFileSync(filePath);
  const direct = decodeStandardPngBuffer(buf);
  if (direct) return direct;

  // Fallback via ffmpeg (handles WebP, JPEG, interlaced/16-bit PNG)
  const ffmpegCandidates = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "ffmpeg"];
  for (const bin of ffmpegCandidates) {
    try {
      const pngBuf = execFileSync(bin, [
        "-y", "-loglevel", "error",
        "-i", filePath,
        "-pix_fmt", "rgba",
        "-f", "image2pipe",
        "-vcodec", "png",
        "pipe:1",
      ], { maxBuffer: 64 * 1024 * 1024 });
      const decoded = decodeStandardPngBuffer(pngBuf);
      if (decoded) return decoded;
    } catch {
      // try next
    }
  }
  throw new Error(`Unable to decode image: ${filePath}`);
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

export function encodePngRGBA(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + stride);
    raw[rowOff] = 1; // Sub filter for compact lossless compression
    const srcOff = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? rgba[srcOff + i - 4] : 0;
      raw[rowOff + 1 + i] = (rgba[srcOff + i] - a) & 0xff;
    }
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    PNG_SIG,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function savePngRGBA(filePath, width, height, rgba) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, encodePngRGBA(width, height, rgba));
}

/**
 * Detect corner background mode: 'transparent' | 'green' | 'white'
 */
export function detectBackgroundMode(width, height, rgba) {
  const samples = [
    0,
    width - 1,
    (height - 1) * width,
    (height - 1) * width + (width - 1),
    Math.floor(width / 2),
    (height - 1) * width + Math.floor(width / 2),
  ];
  let transCount = 0;
  let greenCount = 0;
  let whiteCount = 0;
  for (const idx of samples) {
    const off = idx * 4;
    const r = rgba[off], g = rgba[off + 1], b = rgba[off + 2], a = rgba[off + 3];
    if (a < 20) transCount++;
    else if (g >= 170 && g - Math.max(r, b) >= 75) greenCount++;
    else if (Math.min(r, g, b) >= 235 && Math.max(r, g, b) - Math.min(r, g, b) <= 18) whiteCount++;
  }
  if (transCount >= 3) return "transparent";
  if (greenCount >= 3) return "green";
  if (whiteCount >= 3) return "white";
  return "transparent";
}

/**
 * Clean #00FF00 green-screen extraction + exact green-spill color decontamination.
 * Uses border flood-fill + enclosed green pocket punch-out + 2px rim unblending so
 * JPEG-compressed #00FF00 studio backgrounds leave ZERO alpha haze on light/dark themes.
 */
export function extractChromaGreen(width, height, srcRgba) {
  const rgba = new Uint8Array(srcRgba);
  const total = width * height;
  const isBg = new Uint8Array(total);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);

  const isStudioGreen = (idx, minG = 130, minExcess = 42) => {
    const off = idx * 4;
    if (rgba[off + 3] < 16) return true;
    const r = rgba[off], g = rgba[off + 1], b = rgba[off + 2];
    return g >= minG && (g - Math.max(r, b)) >= minExcess;
  };

  // 1. Border flood-fill of exterior green background (handles JPEG ringing cleanly)
  let head = 0, tail = 0;
  const pushBorder = (idx) => {
    if (!visited[idx]) {
      visited[idx] = 1;
      if (isStudioGreen(idx, 125, 38)) {
        isBg[idx] = 1;
        queue[tail++] = idx;
      }
    }
  };

  for (let x = 0; x < width; x++) {
    pushBorder(x);
    pushBorder((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    pushBorder(y * width);
    pushBorder(y * width + (width - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx / width) | 0;
    if (x > 0) pushBorder(idx - 1);
    if (x + 1 < width) pushBorder(idx + 1);
    if (y > 0) pushBorder(idx - width);
    if (y + 1 < height) pushBorder(idx + width);
  }

  // 2. Punch out enclosed interior studio-green pockets (between hair strands, arms, legs)
  for (let i = 0; i < total; i++) {
    if (!isBg[i] && isStudioGreen(i, 142, 52)) {
      isBg[i] = 1;
    }
  }

  // Clear all background pixels completely (exact 0 alpha, 0 haze)
  for (let i = 0; i < total; i++) {
    if (isBg[i]) {
      const off = i * 4;
      rgba[off] = 0;
      rgba[off + 1] = 0;
      rgba[off + 2] = 0;
      rgba[off + 3] = 0;
    }
  }

  // 3. Compute 2px distance band from cleared green background and unblend green spill
  const nearBg = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (isBg[idx]) continue;
      let minDist = 99;
      for (let dy = -2; dy <= 2; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          if (isBg[ny * width + nx]) {
            const d = Math.abs(dx) + Math.abs(dy);
            if (d < minDist) minDist = d;
          }
        }
      }
      if (minDist <= 3) nearBg[idx] = minDist;
    }
  }

  for (let i = 0; i < total; i++) {
    const dist = nearBg[i];
    if (!dist) continue;
    const off = i * 4;
    let r = rgba[off] / 255;
    let g = rgba[off + 1] / 255;
    let b = rgba[off + 2] / 255;
    const maxRB = Math.max(r, b);
    const greenExcess = g - maxRB;

    if (greenExcess > 0.02) {
      let a = 1 - Math.min(1, (greenExcess - 0.02) / 0.68);
      if (dist === 1 && a < 0.18) {
        rgba[off] = 0; rgba[off + 1] = 0; rgba[off + 2] = 0; rgba[off + 3] = 0;
        continue;
      }
      const denom = Math.max(0.25, a);
      r = Math.min(1, Math.max(0, r / denom));
      b = Math.min(1, Math.max(0, b / denom));
      g = Math.min(1, Math.max(0, (g - (1 - a)) / denom));
      g = Math.min(g, Math.max(r, b));
      rgba[off] = Math.round(r * 255);
      rgba[off + 1] = Math.round(g * 255);
      rgba[off + 2] = Math.round(b * 255);
      rgba[off + 3] = Math.round(a * 255);
    } else if (dist === 1 && g > maxRB) {
      rgba[off + 1] = Math.round(maxRB * 255);
    }
  }

  // 4. Remove stray specks and disconnected crop-border fragments
  pruneStrayComponents(width, height, rgba);
  return rgba;
}

function pruneStrayComponents(width, height, rgba) {
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const comps = [];

  for (let i = 0; i < total; i++) {
    if (!visited[i] && rgba[i * 4 + 3] > 12) {
      let head = 0, tail = 0;
      visited[i] = 1;
      queue[tail++] = i;
      let minX = width, maxX = -1, minY = height, maxY = -1;
      while (head < tail) {
        const cur = queue[head++];
        const x = cur % width;
        const y = (cur / width) | 0;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (x > 0 && !visited[cur - 1] && rgba[(cur - 1) * 4 + 3] > 12) { visited[cur - 1] = 1; queue[tail++] = cur - 1; }
        if (x + 1 < width && !visited[cur + 1] && rgba[(cur + 1) * 4 + 3] > 12) { visited[cur + 1] = 1; queue[tail++] = cur + 1; }
        if (y > 0 && !visited[cur - width] && rgba[(cur - width) * 4 + 3] > 12) { visited[cur - width] = 1; queue[tail++] = cur - width; }
        if (y + 1 < height && !visited[cur + width] && rgba[(cur + width) * 4 + 3] > 12) { visited[cur + width] = 1; queue[tail++] = cur + width; }
      }
      comps.push({
        pixels: queue.slice(0, tail),
        area: tail,
        minX, maxX, minY, maxY,
        touchesSideEdge: minX <= 2 || maxX >= width - 3,
      });
    }
  }

  if (comps.length <= 1) return;
  comps.sort((a, b) => b.area - a.area);
  const main = comps[0];
  const minKeepArea = Math.max(36, Math.floor(main.area * 0.002));

  for (let k = 1; k < comps.length; k++) {
    const c = comps[k];
    // Drop tiny specks OR thin crop-border slivers from adjacent spritesheet cells
    const isBorderSliver = c.touchesSideEdge && c.area < main.area * 0.05;
    if (c.area < minKeepArea || isBorderSliver) {
      for (let p = 0; p < c.pixels.length; p++) {
        const off = c.pixels[p] * 4;
        rgba[off] = 0; rgba[off + 1] = 0; rgba[off + 2] = 0; rgba[off + 3] = 0;
      }
    }
  }
}

/**
 * Flood-fill white background removal + white-halo decontamination.
 */
export function extractWhiteStudio(width, height, srcRgba) {
  const rgba = new Uint8Array(srcRgba);
  const total = width * height;
  const visited = new Uint8Array(total);
  const isBg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;

  const isNearWhite = (idx) => {
    const off = idx * 4;
    if (rgba[off + 3] < 16) return true;
    const r = rgba[off], g = rgba[off + 1], b = rgba[off + 2];
    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    return minC >= 240 && (maxC - minC) <= 16;
  };

  const push = (idx) => {
    if (!visited[idx]) {
      visited[idx] = 1;
      if (isNearWhite(idx)) {
        isBg[idx] = 1;
        queue[tail++] = idx;
      }
    }
  };

  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    push(y * width);
    push(y * width + (width - 1));
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx / width) | 0;
    if (x > 0) push(idx - 1);
    if (x + 1 < width) push(idx + 1);
    if (y > 0) push(idx - width);
    if (y + 1 < height) push(idx + width);
  }

  for (let i = 0; i < total; i++) {
    if (isBg[i]) {
      const off = i * 4;
      rgba[off] = 0; rgba[off + 1] = 0; rgba[off + 2] = 0; rgba[off + 3] = 0;
    }
  }

  // Soften 1px white boundary halo
  const snap = new Uint8Array(rgba);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      if (isBg[idx]) continue;
      const bgN = isBg[idx - 1] + isBg[idx + 1] + isBg[idx - width] + isBg[idx + width];
      if (bgN > 0) {
        const off = idx * 4;
        let r = snap[off] / 255, g = snap[off + 1] / 255, b = snap[off + 2] / 255;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (lum > 0.86 && chroma < 0.09) {
          const a = Math.max(0, Math.min(1, (0.96 - lum) / 0.12));
          const denom = Math.max(0.25, a);
          r = Math.min(1, Math.max(0, (r - (1 - a)) / denom));
          g = Math.min(1, Math.max(0, (g - (1 - a)) / denom));
          b = Math.min(1, Math.max(0, (b - (1 - a)) / denom));
          rgba[off] = Math.round(r * 255);
          rgba[off + 1] = Math.round(g * 255);
          rgba[off + 2] = Math.round(b * 255);
          rgba[off + 3] = Math.round(a * 255);
        }
      }
    }
  }
  removeSmallIslands(width, height, rgba, Math.max(24, Math.floor(total * 0.00015)));
  return rgba;
}

/**
 * Clean residual faint halo specks on already-transparent sprites.
 */
export function cleanTransparentEdges(width, height, srcRgba) {
  const rgba = new Uint8Array(srcRgba);
  const total = width * height;
  for (let i = 0; i < total; i++) {
    const off = i * 4;
    if (rgba[off + 3] < 10) {
      rgba[off] = 0; rgba[off + 1] = 0; rgba[off + 2] = 0; rgba[off + 3] = 0;
    }
  }
  removeSmallIslands(width, height, rgba, Math.max(16, Math.floor(total * 0.0001)));
  return rgba;
}

function removeSmallIslands(width, height, rgba, minArea) {
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  for (let i = 0; i < total; i++) {
    if (!visited[i] && rgba[i * 4 + 3] > 12) {
      let head = 0, tail = 0;
      visited[i] = 1;
      queue[tail++] = i;
      while (head < tail) {
        const cur = queue[head++];
        const x = cur % width;
        const y = (cur / width) | 0;
        const neighbors = [];
        if (x > 0) neighbors.push(cur - 1);
        if (x + 1 < width) neighbors.push(cur + 1);
        if (y > 0) neighbors.push(cur - width);
        if (y + 1 < height) neighbors.push(cur + width);
        for (const n of neighbors) {
          if (!visited[n] && rgba[n * 4 + 3] > 12) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }
      if (tail < minArea) {
        for (let k = 0; k < tail; k++) {
          const off = queue[k] * 4;
          rgba[off] = 0; rgba[off + 1] = 0; rgba[off + 2] = 0; rgba[off + 3] = 0;
        }
      }
    }
  }
}

/**
 * Measure alpha bounding box, anatomical face cluster, head width, and torso/head centerline X.
 */
export function analyzeCharacterGeometry(width, height, rgba, alphaThreshold = 20) {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a >= alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) {
    throw new Error("Sprite has empty alpha foreground");
  }

  const bboxW = maxX - minX + 1;
  const bboxH = maxY - minY + 1;

  // Locate largest warm peach-skin connected component in the upper 70% of bbox (= character face!)
  const isFaceSkin = (idx) => {
    const off = idx * 4;
    const a = rgba[off + 3];
    if (a < 180) return false;
    const r = rgba[off], g = rgba[off + 1], b = rgba[off + 2];
    return r >= 220 && g >= 178 && b >= 162 && (r - b) >= 10 && r >= g && (r - g) <= 68;
  };

  const scanMaxY = minY + Math.floor(bboxH * 0.72);
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let bestFace = null;

  for (let y = minY; y <= scanMaxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const start = y * width + x;
      if (!visited[start] && isFaceSkin(start)) {
        let head = 0, tail = 0;
        visited[start] = 1;
        queue[tail++] = start;
        let fMinX = x, fMaxX = x, fMinY = y, fMaxY = y;
        let sumX = 0, sumY = 0;
        while (head < tail) {
          const cur = queue[head++];
          const cx = cur % width;
          const cy = (cur / width) | 0;
          sumX += cx;
          sumY += cy;
          if (cx < fMinX) fMinX = cx;
          if (cx > fMaxX) fMaxX = cx;
          if (cy < fMinY) fMinY = cy;
          if (cy > fMaxY) fMaxY = cy;

          if (cx > minX && !visited[cur - 1] && isFaceSkin(cur - 1)) { visited[cur - 1] = 1; queue[tail++] = cur - 1; }
          if (cx < maxX && !visited[cur + 1] && isFaceSkin(cur + 1)) { visited[cur + 1] = 1; queue[tail++] = cur + 1; }
          if (cy > minY && !visited[cur - width] && isFaceSkin(cur - width)) { visited[cur - width] = 1; queue[tail++] = cur - width; }
          if (cy < scanMaxY && !visited[cur + width] && isFaceSkin(cur + width)) { visited[cur + width] = 1; queue[tail++] = cur + width; }
        }
        // Score prefers upper-half sizable skin region (face > bare midriff/legs)
        const relY = (sumY / tail - minY) / Math.max(1, bboxH);
        const upperBonus = relY < 0.48 ? 1.5 : 0.6;
        const score = tail * upperBonus;
        if (tail >= 80 && (!bestFace || score > bestFace.score)) {
          bestFace = {
            area: tail,
            score,
            cx: sumX / tail,
            cy: sumY / tail,
            minX: fMinX,
            maxX: fMaxX,
            minY: fMinY,
            maxY: fMaxY,
            width: fMaxX - fMinX + 1,
            height: fMaxY - fMinY + 1,
          };
        }
      }
    }
  }

  const fallbackCx = (minX + maxX) / 2;
  const faceCx = bestFace ? bestFace.cx : fallbackCx;
  const faceCy = bestFace ? bestFace.cy : minY + bboxH * 0.30;

  // Measure outer head/hair crown width across scanlines just above cheek/eye level,
  // walking outward from `faceCx` until hitting a transparent gap (>= 4 transparent px)
  // so detached props (like Nano Banana paintbrush on the side!) are automatically excluded!
  const bandY0 = Math.max(minY, Math.round(faceCy - (bestFace ? bestFace.height * 0.85 : bboxH * 0.14)));
  const bandY1 = Math.min(maxY, Math.round(faceCy - (bestFace ? bestFace.height * 0.05 : bboxH * 0.02)));
  const rowWidths = [];
  const rowCenters = [];

  for (let y = bandY0; y <= bandY1; y++) {
    const startX = Math.round(faceCx);
    let leftEdge = startX;
    let gap = 0;
    for (let x = startX; x >= minX; x--) {
      if (rgba[(y * width + x) * 4 + 3] >= 40) {
        leftEdge = x;
        gap = 0;
      } else {
        gap++;
        if (gap >= 5) break;
      }
    }
    let rightEdge = startX;
    gap = 0;
    for (let x = startX; x <= maxX; x++) {
      if (rgba[(y * width + x) * 4 + 3] >= 40) {
        rightEdge = x;
        gap = 0;
      } else {
        gap++;
        if (gap >= 5) break;
      }
    }
    const span = rightEdge - leftEdge + 1;
    if (span > bboxW * 0.22) {
      rowWidths.push(span);
      rowCenters.push((leftEdge + rightEdge) / 2);
    }
  }

  rowWidths.sort((a, b) => a - b);
  rowCenters.sort((a, b) => a - b);
  const headCrownWidth = rowWidths.length
    ? rowWidths[Math.floor(rowWidths.length * 0.65)]
    : bboxW * 0.68;
  const headCrownCx = rowCenters.length
    ? rowCenters[Math.floor(rowCenters.length * 0.5)]
    : faceCx;

  // Body centerline blends face center & head crown center (robust against asymmetric tail or side prop)
  const bodyCx = bestFace ? (bestFace.cx * 0.65 + headCrownCx * 0.35) : headCrownCx;

  return {
    minX, minY, maxX, maxY,
    bboxW, bboxH,
    face: bestFace,
    headCrownWidth,
    faceWidth: bestFace ? bestFace.width : headCrownWidth * 0.54,
    bodyCx,
  };
}

function sinc(x) {
  if (x === 0) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function lanczos3(x) {
  const ax = Math.abs(x);
  if (ax >= 3) return 0;
  return sinc(x) * sinc(x / 3);
}

/**
 * High-quality separable Lanczos-3 premultiplied-alpha resampler onto a target RGBA canvas.
 */
export function resampleOntoCanvas({
  srcW, srcH, srcRgba,
  dstW, dstH,
  scale,
  drawX, drawY,
}) {
  const out = new Uint8Array(dstW * dstH * 4);
  const scaledW = Math.max(1, Math.round(srcW * scale));
  const scaledH = Math.max(1, Math.round(srcH * scale));
  const x0Dst = Math.round(drawX);
  const y0Dst = Math.round(drawY);

  // Premultiply source into Float32
  const premul = new Float32Array(srcW * srcH * 4);
  for (let i = 0; i < srcW * srcH; i++) {
    const off = i * 4;
    const a = srcRgba[off + 3] / 255;
    premul[off] = (srcRgba[off] / 255) * a;
    premul[off + 1] = (srcRgba[off + 1] / 255) * a;
    premul[off + 2] = (srcRgba[off + 2] / 255) * a;
    premul[off + 3] = a;
  }

  const filterScaleX = Math.min(1, scale);
  const supportX = 3 / filterScaleX;
  const horiz = new Float32Array(scaledW * srcH * 4);

  // Precompute X weights
  const xStarts = new Int32Array(scaledW);
  const xCounts = new Int32Array(scaledW);
  const xWeights = [];
  for (let dx = 0; dx < scaledW; dx++) {
    const srcCenter = (dx + 0.5) / scale - 0.5;
    const left = Math.max(0, Math.floor(srcCenter - supportX));
    const right = Math.min(srcW - 1, Math.ceil(srcCenter + supportX));
    xStarts[dx] = left;
    const count = right - left + 1;
    xCounts[dx] = count;
    const wArr = new Float32Array(count);
    let wSum = 0;
    for (let sx = left; sx <= right; sx++) {
      const w = lanczos3((sx - srcCenter) * filterScaleX);
      wArr[sx - left] = w;
      wSum += w;
    }
    if (wSum !== 0) {
      for (let k = 0; k < count; k++) wArr[k] /= wSum;
    }
    xWeights.push(wArr);
  }

  for (let sy = 0; sy < srcH; sy++) {
    const srcRow = sy * srcW * 4;
    const dstRow = sy * scaledW * 4;
    for (let dx = 0; dx < scaledW; dx++) {
      const left = xStarts[dx];
      const count = xCounts[dx];
      const wArr = xWeights[dx];
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < count; k++) {
        const w = wArr[k];
        const off = srcRow + (left + k) * 4;
        r += premul[off] * w;
        g += premul[off + 1] * w;
        b += premul[off + 2] * w;
        a += premul[off + 3] * w;
      }
      const dOff = dstRow + dx * 4;
      horiz[dOff] = r;
      horiz[dOff + 1] = g;
      horiz[dOff + 2] = b;
      horiz[dOff + 3] = a;
    }
  }

  const filterScaleY = Math.min(1, scale);
  const supportY = 3 / filterScaleY;

  for (let dy = 0; dy < scaledH; dy++) {
    const targetY = y0Dst + dy;
    if (targetY < 0 || targetY >= dstH) continue;
    const srcCenter = (dy + 0.5) / scale - 0.5;
    const top = Math.max(0, Math.floor(srcCenter - supportY));
    const bottom = Math.min(srcH - 1, Math.ceil(srcCenter + supportY));
    const count = bottom - top + 1;
    const wArr = new Float32Array(count);
    let wSum = 0;
    for (let sy = top; sy <= bottom; sy++) {
      const w = lanczos3((sy - srcCenter) * filterScaleY);
      wArr[sy - top] = w;
      wSum += w;
    }
    if (wSum !== 0) {
      for (let k = 0; k < count; k++) wArr[k] /= wSum;
    }

    for (let dx = 0; dx < scaledW; dx++) {
      const targetX = x0Dst + dx;
      if (targetX < 0 || targetX >= dstW) continue;
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < count; k++) {
        const w = wArr[k];
        const hOff = ((top + k) * scaledW + dx) * 4;
        r += horiz[hOff] * w;
        g += horiz[hOff + 1] * w;
        b += horiz[hOff + 2] * w;
        a += horiz[hOff + 3] * w;
      }
      a = Math.min(1, Math.max(0, a));
      const outOff = (targetY * dstW + targetX) * 4;
      if (a < 0.02) {
        out[outOff] = 0; out[outOff + 1] = 0; out[outOff + 2] = 0; out[outOff + 3] = 0;
      } else {
        out[outOff] = Math.round(Math.min(1, Math.max(0, r / a)) * 255);
        out[outOff + 1] = Math.round(Math.min(1, Math.max(0, g / a)) * 255);
        out[outOff + 2] = Math.round(Math.min(1, Math.max(0, b / a)) * 255);
        out[outOff + 3] = Math.round(a * 255);
      }
    }
  }

  return out;
}

export const DEFAULT_POSE_SPECS = Object.freeze({
  idle:      { category: "standing", footY: 358 },
  idle2:     { category: "blink",    lockTo: "idle" },
  walk1:     { category: "standing", footY: 358 },
  walk_pass: { category: "standing", footY: 358 },
  walk2:     { category: "standing", footY: 358 },
  wave:      { category: "standing", footY: 358 },
  thinking:  { category: "standing", footY: 358 },
  tool:      { category: "standing", footY: 358 },
  working:   { category: "standing", footY: 358 },
  pat:       { category: "standing", footY: 358 },
  dizzy:     { category: "standing", footY: 358 },
  sit:       { category: "seated",   footY: 358, centerBboxX: true },
  sleep:     { category: "curled",   footY: 358, centerBboxX: true },
  stretch:   { category: "tall",     footY: 358 },
  happy:     { category: "bounce",   footY: 352 },
  cheer:     { category: "airborne", footY: 334 },
  drag:      { category: "dangling", topY: 22 },
});

/**
 * Normalize a full map of { poseName: inputFilePath } into outputDir/<poseName>.png
 * using unified head scale derived from `idle`.
 */
export function normalizePetPack({
  inputs,
  outputDir,
  canvasSize = 384,
  targetStandingHeight = 308,
  chromaMode = "auto",
  poseOverrides = {},
}) {
  const cxTarget = canvasSize / 2;
  const loaded = {};

  for (const [pose, srcPath] of Object.entries(inputs)) {
    const raw = loadImageRGBA(srcPath);
    const mode = chromaMode === "auto" ? detectBackgroundMode(raw.width, raw.height, raw.rgba) : chromaMode;
    let cleanRgba;
    if (mode === "green") cleanRgba = extractChromaGreen(raw.width, raw.height, raw.rgba);
    else if (mode === "white") cleanRgba = extractWhiteStudio(raw.width, raw.height, raw.rgba);
    else cleanRgba = cleanTransparentEdges(raw.width, raw.height, raw.rgba);

    const geom = analyzeCharacterGeometry(raw.width, raw.height, cleanRgba);
    loaded[pose] = { ...raw, rgba: cleanRgba, bgMode: mode, geom };
  }

  if (!loaded.idle) {
    throw new Error("normalizePetPack requires an 'idle' pose to establish reference character scale");
  }

  const idleEntry = loaded.idle;
  const refScale = targetStandingHeight / idleEntry.geom.bboxH;
  const refHeadCrownPx = idleEntry.geom.headCrownWidth * refScale;
  const refFaceWidthPx = idleEntry.geom.faceWidth * refScale;

  const transforms = {};
  const report = {};

  // Pass 1: compute transforms for all non-locked poses
  for (const [pose, entry] of Object.entries(loaded)) {
    const spec = { ...(DEFAULT_POSE_SPECS[pose] || { category: "standing", footY: 358 }), ...(poseOverrides[pose] || {}) };
    if (spec.lockTo) continue;

    let scale;
    if (pose === "idle") {
      scale = refScale;
    } else if (typeof spec.scale === "number") {
      scale = spec.scale;
    } else {
      // Blend head-crown width ratio and face-skin width ratio to match `idle`'s exact head size!
      const crownScale = refHeadCrownPx / Math.max(1, entry.geom.headCrownWidth);
      const faceScale = entry.geom.face
        ? refFaceWidthPx / Math.max(1, entry.geom.faceWidth)
        : crownScale;

      if (spec.category === "standing") {
        const heightScale = targetStandingHeight / Math.max(1, entry.geom.bboxH);
        const headEst = entry.geom.face ? (crownScale * 0.55 + faceScale * 0.45) : crownScale;
        scale = headEst * 0.70 + heightScale * 0.30;
        // Keep standing/walking stature tightly unified (~295..314px) so walk cycles never tower over idle
        const maxStandingPx = spec.maxHeight || 313;
        if (entry.geom.bboxH * scale > maxStandingPx) {
          scale = maxStandingPx / entry.geom.bboxH;
        }
      } else if (spec.category === "seated" || spec.category === "curled") {
        // Seated / curled poses preserve head width so total height is naturally shorter (~240..262px)
        scale = entry.geom.face ? (crownScale * 0.50 + faceScale * 0.50) : crownScale;
        const maxSeatedPx = spec.maxHeight || 260;
        const minSeatedPx = spec.minHeight || 238;
        if (entry.geom.bboxH * scale > maxSeatedPx) {
          scale = maxSeatedPx / entry.geom.bboxH;
        } else if (entry.geom.bboxH * scale < minSeatedPx) {
          scale = minSeatedPx / entry.geom.bboxH;
        }
      } else if (spec.category === "dangling") {
        // Dangling pose may have floating hair tendrils widening crownWidth; rely primarily on faceScale
        scale = entry.geom.face ? (faceScale * 0.80 + crownScale * 0.20) : crownScale;
        const maxDanglingPx = spec.maxHeight || 326;
        if (entry.geom.bboxH * scale > maxDanglingPx) {
          scale = maxDanglingPx / entry.geom.bboxH;
        }
      } else {
        // Airborne, bounce, tall: strictly preserve `idle` head pixel width!
        scale = entry.geom.face ? (crownScale * 0.55 + faceScale * 0.45) : crownScale;
        const maxTallPx = spec.maxHeight || 324;
        if (entry.geom.bboxH * scale > maxTallPx) {
          scale = maxTallPx / entry.geom.bboxH;
        }
      }
      if (typeof spec.scaleMultiplier === "number") {
        scale *= spec.scaleMultiplier;
      }
    }

    // Clamp scale only if extreme prop/limb would clip outside safe [6..canvasSize-6] bounds
    const anchorSrcX = spec.centerBboxX
      ? (entry.geom.minX + entry.geom.maxX) / 2
      : entry.geom.bodyCx;

    const leftSpan = (anchorSrcX - entry.geom.minX) * scale;
    const rightSpan = (entry.geom.maxX - anchorSrcX) * scale;
    const maxHalfHorizontal = cxTarget - 6;
    let dxShift = spec.dxOffset || 0;

    // If an extended prop (e.g. banana paint arc) reaches slightly past one edge when centered on torso,
    // allow a gentle clamp shift (up to 16px) BEFORE ever shrinking head scale!
    if (leftSpan > maxHalfHorizontal && rightSpan + (leftSpan - maxHalfHorizontal) <= maxHalfHorizontal) {
      dxShift += Math.min(18, leftSpan - maxHalfHorizontal);
    } else if (rightSpan > maxHalfHorizontal && leftSpan + (rightSpan - maxHalfHorizontal) <= maxHalfHorizontal) {
      dxShift -= Math.min(18, rightSpan - maxHalfHorizontal);
    }

    const totalScaledW = entry.geom.bboxW * scale;
    if (totalScaledW > canvasSize - 10) {
      scale *= (canvasSize - 10) / totalScaledW;
    }

    const scaledBboxH = entry.geom.bboxH * scale;
    if (scaledBboxH > canvasSize - 18) {
      scale *= (canvasSize - 18) / scaledBboxH;
    }

    const drawX = cxTarget + dxShift - anchorSrcX * scale;
    let drawY;
    if (typeof spec.topY === "number") {
      drawY = spec.topY - entry.geom.minY * scale;
    } else {
      const targetFootY = typeof spec.footY === "number" ? spec.footY : 358;
      drawY = targetFootY - (entry.geom.maxY + 1) * scale;
      // Ensure top never clips past y = 6
      const topLand = entry.geom.minY * scale + drawY;
      if (topLand < 6) {
        drawY += (6 - topLand);
      }
    }

    transforms[pose] = { scale, drawX, drawY, spec };
  }

  // Pass 2: resolve locked poses (`idle2` -> exact `idle` transform!)
  for (const [pose, entry] of Object.entries(loaded)) {
    const spec = { ...(DEFAULT_POSE_SPECS[pose] || {}), ...(poseOverrides[pose] || {}) };
    if (spec.lockTo && transforms[spec.lockTo]) {
      transforms[pose] = { ...transforms[spec.lockTo], spec };
    }
    const tf = transforms[pose];
    const outRgba = resampleOntoCanvas({
      srcW: entry.width,
      srcH: entry.height,
      srcRgba: entry.rgba,
      dstW: canvasSize,
      dstH: canvasSize,
      scale: tf.scale,
      drawX: tf.drawX,
      drawY: tf.drawY,
    });

    // Post-resample green spill elimination for green-screen-extracted inputs (kills Lanczos halo on thin hair tips)
    if (entry.bgMode === "green" || tf.spec.despillGreen) {
      for (let y = 0; y < canvasSize; y++) {
        for (let x = 0; x < canvasSize; x++) {
          const o = (y * canvasSize + x) * 4;
          const a = outRgba[o + 3];
          if (a === 0) continue;
          const r = outRgba[o], g = outRgba[o + 1], b = outRgba[o + 2];
          const maxRB = Math.max(r, b);
          if (g > maxRB && a < 220) {
            const minRB = Math.min(r, b);
            outRgba[o + 1] = Math.round(maxRB * 0.72 + minRB * 0.28);
            if (a < 65 && (g - maxRB) > 12) {
              outRgba[o + 3] = Math.max(0, Math.round(a * 0.55));
              if (outRgba[o + 3] < 10) {
                outRgba[o] = 0; outRgba[o + 1] = 0; outRgba[o + 2] = 0; outRgba[o + 3] = 0;
              }
            }
          }
        }
      }
    }

    const outGeom = analyzeCharacterGeometry(canvasSize, canvasSize, outRgba, 16);
    const outPath = path.join(outputDir, `${pose}.png`);
    savePngRGBA(outPath, canvasSize, canvasSize, outRgba);

    report[pose] = {
      file: `${pose}.png`,
      category: tf.spec.category,
      bgMode: entry.bgMode,
      canvas: `${canvasSize}x${canvasSize}`,
      bbox: {
        minX: outGeom.minX,
        minY: outGeom.minY,
        maxX: outGeom.maxX,
        maxY: outGeom.maxY,
        width: outGeom.bboxW,
        height: outGeom.bboxH,
      },
      footY: outGeom.maxY,
      topY: outGeom.minY,
      bodyCx: Math.round(outGeom.bodyCx * 10) / 10,
      headCrownWidth: Math.round(outGeom.headCrownWidth),
      faceWidth: Math.round(outGeom.faceWidth),
      scale: Math.round(tf.scale * 10000) / 10000,
    };
  }

  return report;
}

/**
 * Render a 4x4 composite contact sheet of normalized 384x384 poses on a solid RGB background,
 * including subtle baseline guide at footY=358 and centerline x=192 for QA verification.
 */
export function renderContactSheet({
  packDir,
  poses,
  outPath,
  bgRgb = [30, 31, 38],
  cols = 4,
  cellSize = 256,
  drawGuides = true,
}) {
  const rows = Math.ceil(poses.length / cols);
  const sheetW = cols * cellSize;
  const sheetH = rows * cellSize;
  const sheet = new Uint8Array(sheetW * sheetH * 4);

  for (let i = 0; i < sheetW * sheetH; i++) {
    sheet[i * 4] = bgRgb[0];
    sheet[i * 4 + 1] = bgRgb[1];
    sheet[i * 4 + 2] = bgRgb[2];
    sheet[i * 4 + 3] = 255;
  }

  poses.forEach((pose, idx) => {
    const filePath = path.join(packDir, `${pose}.png`);
    if (!fs.existsSync(filePath)) return;
    const img = loadImageRGBA(filePath);
    const scale = cellSize / img.width;
    const scaled = resampleOntoCanvas({
      srcW: img.width,
      srcH: img.height,
      srcRgba: img.rgba,
      dstW: cellSize,
      dstH: cellSize,
      scale,
      drawX: 0,
      drawY: 0,
    });

    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x0 = col * cellSize;
    const y0 = row * cellSize;
    const footGuideY = Math.round(358 * scale);
    const centerGuideX = Math.round(192 * scale);

    for (let y = 0; y < cellSize; y++) {
      for (let x = 0; x < cellSize; x++) {
        const dstIdx = ((y0 + y) * sheetW + (x0 + x)) * 4;
        // Cell border & reference guides
        if (x === 0 || y === 0) {
          sheet[dstIdx] = Math.round(bgRgb[0] * 0.8 + 25);
          sheet[dstIdx + 1] = Math.round(bgRgb[1] * 0.8 + 25);
          sheet[dstIdx + 2] = Math.round(bgRgb[2] * 0.8 + 30);
        } else if (drawGuides && y === footGuideY && (x % 6 < 3)) {
          sheet[dstIdx] = 99; sheet[dstIdx + 1] = 102; sheet[dstIdx + 2] = 241;
        } else if (drawGuides && x === centerGuideX && (y % 8 < 2)) {
          sheet[dstIdx] = Math.round(bgRgb[0] * 0.75 + 32);
          sheet[dstIdx + 1] = Math.round(bgRgb[1] * 0.75 + 32);
          sheet[dstIdx + 2] = Math.round(bgRgb[2] * 0.75 + 42);
        }

        const sOff = (y * cellSize + x) * 4;
        const sa = scaled[sOff + 3] / 255;
        if (sa > 0) {
          sheet[dstIdx] = Math.round(scaled[sOff] * sa + sheet[dstIdx] * (1 - sa));
          sheet[dstIdx + 1] = Math.round(scaled[sOff + 1] * sa + sheet[dstIdx + 1] * (1 - sa));
          sheet[dstIdx + 2] = Math.round(scaled[sOff + 2] * sa + sheet[dstIdx + 2] * (1 - sa));
        }
      }
    }
  });

  savePngRGBA(outPath, sheetW, sheetH, sheet);
}

// CLI entrypoint
if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    console.log(
      "Usage: node scripts/normalize-pet-pack.mjs <config.json | packDir> [--out <outputDir>] [--dark-sheet <path>] [--light-sheet <path>]"
    );
    process.exit(args.length === 0 ? 2 : 0);
  }

  let configPathOrDir = args[0];
  let outDir = null;
  let darkSheet = null;
  let lightSheet = null;

  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--out" && args[i + 1]) outDir = args[++i];
    else if (args[i] === "--dark-sheet" && args[i + 1]) darkSheet = args[++i];
    else if (args[i] === "--light-sheet" && args[i + 1]) lightSheet = args[++i];
  }

  let inputs = {};
  let poseOverrides = {};
  let targetStandingHeight = 308;

  const stat = fs.statSync(configPathOrDir);
  if (stat.isDirectory()) {
    outDir = outDir || configPathOrDir;
    const petJsonPath = path.join(configPathOrDir, "pet.json");
    if (fs.existsSync(petJsonPath)) {
      const petJson = JSON.parse(fs.readFileSync(petJsonPath, "utf8"));
      const map = petJson.poses || petJson.assets || {};
      for (const [k, f] of Object.entries(map)) {
        const p = path.join(configPathOrDir, f);
        if (fs.existsSync(p)) inputs[k] = p;
      }
    } else {
      for (const f of fs.readdirSync(configPathOrDir)) {
        if (/\.(png|webp|jpg|jpeg)$/i.test(f)) {
          inputs[path.basename(f, path.extname(f))] = path.join(configPathOrDir, f);
        }
      }
    }
  } else {
    const cfg = JSON.parse(fs.readFileSync(configPathOrDir, "utf8"));
    inputs = cfg.inputs || {};
    outDir = outDir || cfg.outputDir;
    poseOverrides = cfg.poseOverrides || {};
    if (cfg.targetStandingHeight) targetStandingHeight = cfg.targetStandingHeight;
  }

  if (!outDir) {
    throw new Error("Missing --out <outputDir>");
  }

  const report = normalizePetPack({
    inputs,
    outputDir: outDir,
    targetStandingHeight,
    poseOverrides,
  });

  const poseList = Object.keys(report);
  if (darkSheet) {
    renderContactSheet({ packDir: outDir, poses: poseList, outPath: darkSheet, bgRgb: [30, 31, 38] });
  }
  if (lightSheet) {
    renderContactSheet({ packDir: outDir, poses: poseList, outPath: lightSheet, bgRgb: [245, 246, 250] });
  }

  console.log(JSON.stringify(report, null, 2));
}
