import { DetectionStrictness, HSV, PlayerState, RGB } from '../types';

export interface Point2D {
  x: number;
  y: number;
}

export const PRESET_SHIRT_SWATCHES: { label: string; hex: string }[] = [
  { label: 'Red', hex: '#D63E36' },
  { label: 'Blue', hex: '#2A63C9' },
  { label: 'Green', hex: '#2D8A57' },
  { label: 'Yellow', hex: '#E0B422' },
  { label: 'Orange', hex: '#DE6E24' },
  { label: 'Purple', hex: '#7447B8' },
  { label: 'Pink', hex: '#D64F8A' },
  { label: 'White', hex: '#EBEBE8' },
  { label: 'Black', hex: '#252629' },
];

export function rgbToHex(rgb: RGB): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(rgb.r), clamp(rgb.g), clamp(rgb.b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

export function hexToRgb(hex: string): RGB {
  const cleaned = hex.replace('#', '');
  const num = parseInt(cleaned, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function rgbToHsv(rgb: RGB): HSV {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  let h = 0;
  if (delta > 0.0001) {
    if (max === r) {
      h = ((g - b) / delta) % 6;
    } else if (max === g) {
      h = (b - r) / delta + 2;
    } else {
      h = (r - g) / delta + 4;
    }
    h *= 60;
    if (h < 0) h += 360;
  }

  const s = max === 0 ? 0 : delta / max;
  const v = max;
  return { h, s, v };
}

export function hexToHsv(hex: string): HSV {
  return rgbToHsv(hexToRgb(hex));
}

export function describeColorName(hsv: HSV): string {
  if (hsv.v < 0.22) return 'Black';
  if (hsv.s < 0.16) {
    return hsv.v > 0.72 ? 'White' : 'Grey';
  }
  const h = hsv.h;
  if (h < 18 || h >= 342) return 'Red';
  if (h < 42) return 'Orange';
  if (h < 68) return 'Yellow';
  if (h < 160) return 'Green';
  if (h < 200) return 'Teal';
  if (h < 252) return 'Blue';
  if (h < 292) return 'Purple';
  return 'Pink';
}

/**
 * Computes a trimmed-mean RGB from a flat array of RGB samples,
 * discarding extreme glare (very bright) and deep shadow/blackout outliers.
 */
export function computeTrimmedMeanRgb(samples: RGB[]): RGB {
  if (samples.length === 0) return { r: 128, g: 128, b: 128 };

  const luminance = (p: RGB) => 0.2126 * p.r + 0.7152 * p.g + 0.0722 * p.b;
  const sorted = [...samples].sort((a, b) => luminance(a) - luminance(b));

  const trim = Math.floor(sorted.length * 0.18);
  const sliced = sorted.length > 6 ? sorted.slice(trim, sorted.length - trim) : sorted;

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  for (const p of sliced) {
    rSum += p.r;
    gSum += p.g;
    bSum += p.b;
  }
  const count = sliced.length || 1;
  return {
    r: Math.round(rSum / count),
    g: Math.round(gSum / count),
    b: Math.round(bSum / count),
  };
}

/**
 * Samples a centered square patch from a canvas/imageData (used for "Scan My Shirt"
 * and Simple Color Mode fallback when the pose model cannot load).
 */
export function sampleCenterPatch(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  boxFraction = 0.22,
  gridSize = 10
): { rgb: RGB; hsv: HSV; hex: string } {
  const size = Math.max(12, Math.floor(Math.min(width, height) * boxFraction));
  const startX = Math.max(0, Math.floor((width - size) / 2));
  const startY = Math.max(0, Math.floor((height - size) / 2));
  const data = ctx.getImageData(startX, startY, size, size).data;

  const samples: RGB[] = [];
  const step = Math.max(1, Math.floor(size / gridSize));
  for (let y = Math.floor(step / 2); y < size; y += step) {
    for (let x = Math.floor(step / 2); x < size; x += step) {
      const idx = (y * size + x) * 4;
      samples.push({
        r: data[idx],
        g: data[idx + 1],
        b: data[idx + 2],
      });
    }
  }

  const rgb = computeTrimmedMeanRgb(samples);
  const hsv = rgbToHsv(rgb);
  return { rgb, hsv, hex: rgbToHex(rgb) };
}

/**
 * Expands or shrinks a 4-point quad around its centroid.
 * Positive factor (>1) expands; factor < 1 shrinks inward.
 */
export function scaleQuad(quad: Point2D[], factor: number): Point2D[] {
  const cx = quad.reduce((acc, p) => acc + p.x, 0) / quad.length;
  const cy = quad.reduce((acc, p) => acc + p.y, 0) / quad.length;
  return quad.map((p) => ({
    x: cx + (p.x - cx) * factor,
    y: cy + (p.y - cy) * factor,
  }));
}

export function quadArea(quad: Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % quad.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

export function pointInPolygon(point: Point2D, polygon: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distPointToSegmentSq(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    const px = p.x - a.x;
    const py = p.y - a.y;
    return px * px + py * py;
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  const px = p.x - projX;
  const py = p.y - projY;
  return px * px + py * py;
}

export function circleIntersectsPolygon(
  center: Point2D,
  radius: number,
  polygon: Point2D[]
): boolean {
  if (polygon.length < 3) return false;
  if (pointInPolygon(center, polygon)) return true;
  const rSq = radius * radius;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (distPointToSegmentSq(center, a, b) <= rSq) return true;
  }
  return false;
}

/**
 * Discards blown-out glare (V > 0.94 && S < 0.10)
 * and near-pure black shadow (V < 0.08).
 */
export function isValidShirtPixel(hsv: HSV): boolean {
  if (hsv.v < 0.08) return false;
  if (hsv.v > 0.94 && hsv.s < 0.1) return false;
  return true;
}

function hsvToChromaticity(hsv: HSV): { r: number; g: number } {
  const c = hsv.s;
  const x = c * (1 - Math.abs(((hsv.h / 60) % 2) - 1));
  const m = 1 - c;
  let r = m;
  let g = m;
  let b = m;
  if (hsv.h < 60) {
    r += c;
    g += x;
  } else if (hsv.h < 120) {
    r += x;
    g += c;
  } else if (hsv.h < 180) {
    g += c;
    b += x;
  } else if (hsv.h < 240) {
    g += x;
    b += c;
  } else if (hsv.h < 300) {
    r += x;
    b += c;
  } else {
    r += c;
    b += x;
  }
  const sum = r + g + b || 1;
  return { r: r / sum, g: g / sum };
}

interface ColorCluster {
  hsv: HSV;
  hex: string;
  count: number;
  weight: number;
}

/**
 * Groups sampled pixels into compact HSV clusters (12 hue buckets + neutral dark/mid/light)
 * so shadows, folds, or small shirt prints never muddy the dominant color reading.
 */
function buildDominantClusters(samples: RGB[]): ColorCluster[] {
  if (samples.length === 0) return [];

  const buckets = new Map<string, RGB[]>();
  for (const px of samples) {
    const hsv = rgbToHsv(px);
    if (!isValidShirtPixel(hsv)) continue;
    let key: string;
    if (hsv.s < 0.18) {
      key = hsv.v < 0.34 ? 'n-dark' : hsv.v < 0.72 ? 'n-mid' : 'n-light';
    } else {
      const bin = Math.floor(((hsv.h + 15) % 360) / 30); // 12 perceptual hue bins
      key = `h-${bin}`;
    }
    const list = buckets.get(key);
    if (list) list.push(px);
    else buckets.set(key, [px]);
  }

  let totalValid = 0;
  for (const list of buckets.values()) totalValid += list.length;

  // Fallback if every pixel was filtered as extreme glare/black
  if (totalValid === 0) {
    const rgb = computeTrimmedMeanRgb(samples);
    return [{ hsv: rgbToHsv(rgb), hex: rgbToHex(rgb), count: samples.length, weight: 1 }];
  }

  const clusters: ColorCluster[] = [];
  for (const list of buckets.values()) {
    const rgb = computeTrimmedMeanRgb(list);
    clusters.push({
      hsv: rgbToHsv(rgb),
      hex: rgbToHex(rgb),
      count: list.length,
      weight: list.length / totalValid,
    });
  }

  clusters.sort((a, b) => b.count - a.count);
  return clusters;
}

/**
 * Samples pixels strictly inside the intersection of the center lens circle
 * and the inner torso polygon. Falls back to the inner torso pixels closest to
 * the lens center if the overlap is tiny (never touches background walls).
 */
export function sampleLensTorsoQuad(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  normalizedQuad: Point2D[], // ordered: leftShoulder, rightShoulder, rightHip, leftHip
  lensCenterPx: Point2D,
  lensRadiusPx: number,
  candidates: PlayerState[],
  strictness: DetectionStrictness,
  isDistantPass = false
): ColorMatchResult {
  const innerNorm = scaleQuad(normalizedQuad, isDistantPass ? 0.74 : 0.88);
  const innerPx = innerNorm.map((p) => ({ x: p.x * width, y: p.y * height }));

  const minX = Math.max(0, Math.floor(Math.min(...innerPx.map((p) => p.x))));
  const maxX = Math.min(width - 1, Math.ceil(Math.max(...innerPx.map((p) => p.x))));
  const minY = Math.max(0, Math.floor(Math.min(...innerPx.map((p) => p.y))));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(...innerPx.map((p) => p.y))));

  const imgData = ctx.getImageData(0, 0, width, height).data;
  // On Pass 2 distant targets, shrink color sample core to 60% of lens radius to block background bleed
  const effectiveRadius = isDistantPass ? lensRadiusPx * 0.6 : lensRadiusPx;
  const rSq = effectiveRadius * effectiveRadius;
  const boxW = Math.max(1, maxX - minX);
  const boxH = Math.max(1, maxY - minY);
  const step = Math.max(1, Math.floor(Math.min(boxW, boxH) / (isDistantPass ? 12 : 16)));

  const intersectionSamples: RGB[] = [];
  const torsoSamples: RGB[] = [];

  for (let y = minY; y <= maxY; y += step) {
    for (let x = minX; x <= maxX; x += step) {
      const pt = { x, y };
      if (!pointInPolygon(pt, innerPx)) continue;
      const idx = (y * width + x) * 4;
      const rgb: RGB = { r: imgData[idx], g: imgData[idx + 1], b: imgData[idx + 2] };
      torsoSamples.push(rgb);
      const dx = x - lensCenterPx.x;
      const dy = y - lensCenterPx.y;
      if (dx * dx + dy * dy <= rSq) {
        intersectionSamples.push(rgb);
      }
    }
  }

  const minOverlap = isDistantPass ? 6 : 12;
  const chosenSamples =
    intersectionSamples.length >= minOverlap
      ? intersectionSamples
      : torsoSamples.length > 0
        ? torsoSamples
        : intersectionSamples;

  if (chosenSamples.length === 0) {
    const fallback = sampleInnerTorsoQuad(ctx, width, height, normalizedQuad, 7);
    return matchShirtToPlayers(fallback.hsv, fallback.hex, candidates, strictness);
  }

  const clusters = buildDominantClusters(chosenSamples);
  const threshold = getStrictnessThreshold(strictness);

  // Only inspect meaningful dominant clusters (>= 16% share, or top cluster)
  const significant = clusters.filter((c, i) => i === 0 || c.weight >= 0.16).slice(0, 3);

  // Track best distance per candidate player across significant clusters
  const bestByPlayer = new Map<string, { player: PlayerState; dist: number; cluster: ColorCluster }>();

  for (const cluster of significant) {
    for (const player of candidates) {
      if (!player.hsv) continue;
      const dist = colorDistance(cluster.hsv, player.hsv);
      const existing = bestByPlayer.get(player.id);
      if (!existing || dist < existing.dist) {
        bestByPlayer.set(player.id, { player, dist, cluster });
      }
    }
  }

  const ranked = [...bestByPlayer.values()].sort((a, b) => a.dist - b.dist);
  const top = ranked[0];
  const second = ranked[1];

  if (top && top.dist <= threshold) {
    // When two candidates have close shirt colors, require a clear distance win margin
    const closeTie =
      second &&
      second.dist <= threshold &&
      second.dist - top.dist < 0.045 &&
      top.dist > 0.24;
    if (!closeTie) {
      return {
        matchedPlayer: top.player,
        distance: top.dist,
        sampledHex: top.cluster.hex,
        sampledHsv: top.cluster.hsv,
      };
    }
  }

  const dom = clusters[0];
  return {
    matchedPlayer: null,
    distance: top ? top.dist : Infinity,
    sampledHex: dom.hex,
    sampledHsv: dom.hsv,
  };
}

/**
 * Samples an interpolated grid strictly inside the shrunk inner torso quad
 * so background walls/bedsheets never contaminate the shirt color reading.
 */
export function sampleInnerTorsoQuad(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  normalizedQuad: Point2D[], // ordered: leftShoulder, rightShoulder, rightHip, leftHip
  gridSize = 9
): { rgb: RGB; hsv: HSV; hex: string } {
  // Pull quad inward ~20% toward centroid to stay strictly inside the shirt fabric
  const inner = scaleQuad(normalizedQuad, 0.8);
  const [tl, tr, br, bl] = inner;

  const imgData = ctx.getImageData(0, 0, width, height).data;
  const samples: RGB[] = [];

  for (let gy = 0; gy < gridSize; gy++) {
    const v = (gy + 0.5) / gridSize;
    for (let gx = 0; gx < gridSize; gx++) {
      const u = (gx + 0.5) / gridSize;
      // Bilinear interpolation inside the quad
      const topX = tl.x + (tr.x - tl.x) * u;
      const topY = tl.y + (tr.y - tl.y) * u;
      const botX = bl.x + (br.x - bl.x) * u;
      const botY = bl.y + (br.y - bl.y) * u;

      const nx = topX + (botX - topX) * v;
      const ny = topY + (botY - topY) * v;

      const px = Math.max(0, Math.min(width - 1, Math.round(nx * width)));
      const py = Math.max(0, Math.min(height - 1, Math.round(ny * height)));
      const idx = (py * width + px) * 4;
      const rgb: RGB = {
        r: imgData[idx],
        g: imgData[idx + 1],
        b: imgData[idx + 2],
      };
      if (isValidShirtPixel(rgbToHsv(rgb))) {
        samples.push(rgb);
      }
    }
  }

  const rgb = computeTrimmedMeanRgb(samples);
  const hsv = rgbToHsv(rgb);
  return { rgb, hsv, hex: rgbToHex(rgb) };
}

export function circularHueDistance(h1: number, h2: number): number {
  const diff = Math.abs(h1 - h2) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/**
 * Normalized perceptual distance (0 = identical, higher = more different).
 * Uses neutral (brightness + saturation) matching for black/white/grey shirts
 * and circular hue matching for colored shirts so lighting shifts stay fair.
 */
export function colorDistance(sample: HSV, target: HSV): number {
  const targetIsNeutral = target.s < 0.18;
  const sampleIsNeutral = sample.s < 0.18;

  if (targetIsNeutral) {
    const vDiff = Math.abs(sample.v - target.v);
    const sDiff = Math.abs(sample.s - target.s);
    // Neutral shirts require low saturation on the sampled region too
    return vDiff * 1.1 + sDiff * 1.35;
  }

  if (sampleIsNeutral) {
    // Penalize matching a colored shirt against a grey/white wall
    return 0.8 + Math.abs(sample.s - target.s) * 0.72;
  }

  // Lighting-resistant HSV + chromaticity ratio distance (minimizes brightness shift sensitivity)
  const hDiff = circularHueDistance(sample.h, target.h) / 180; // 0..1
  const sDiff = Math.abs(sample.s - target.s);
  const vDiff = Math.abs(sample.v - target.v);
  const sc = hsvToChromaticity(sample);
  const tc = hsvToChromaticity(target);
  const chromaDiff = Math.hypot(sc.r - tc.r, sc.g - tc.g);
  return hDiff * 1.65 + chromaDiff * 1.2 + sDiff * 0.32 + vDiff * 0.22;
}

export function getStrictnessThreshold(strictness: DetectionStrictness): number {
  switch (strictness) {
    case 'strict':
      return 0.38;
    case 'forgiving':
      return 0.68;
    case 'normal':
    default:
      return 0.56;
  }
}

export interface ColorMatchResult {
  matchedPlayer: PlayerState | null;
  distance: number;
  sampledHex: string;
  sampledHsv: HSV;
}

export function matchShirtToPlayers(
  sampledHsv: HSV,
  sampledHex: string,
  candidates: PlayerState[],
  strictness: DetectionStrictness
): ColorMatchResult {
  const threshold = getStrictnessThreshold(strictness);
  let bestPlayer: PlayerState | null = null;
  let bestDistance = Infinity;

  for (const player of candidates) {
    if (!player.hsv) continue;
    const dist = colorDistance(sampledHsv, player.hsv);
    if (dist < bestDistance) {
      bestDistance = dist;
      bestPlayer = player;
    }
  }

  if (bestPlayer && bestDistance <= threshold) {
    return { matchedPlayer: bestPlayer, distance: bestDistance, sampledHex, sampledHsv };
  }

  return { matchedPlayer: null, distance: bestDistance, sampledHex, sampledHsv };
}

/**
 * Checks if another player in the lobby already locked a very similar shirt color.
 */
export function findSimilarColorPlayer(
  candidateHsv: HSV,
  players: PlayerState[],
  selfId: string
): PlayerState | null {
  let closest: PlayerState | null = null;
  let closestDist = Infinity;

  for (const p of players) {
    if (p.id === selfId || !p.hsv) continue;
    const dist = colorDistance(candidateHsv, p.hsv);
    if (dist < 0.3 && dist < closestDist) {
      closestDist = dist;
      closest = p;
    }
  }

  return closest;
}

const MAX_SNAPSHOT_BYTES = 20 * 1024; // ~20 KB guard to prevent WebRTC DataChannel stalls

/**
 * Creates a compact Hit-Proof JPEG thumbnail with a red crosshair dot at center.
 * Strictly enforces <= ~20 KB size guard; omits image if it still exceeds limit.
 */
export function createHitSnapshot(sourceCanvas: HTMLCanvasElement): string | undefined {
  const encodeAt = (targetWidth: number, quality: number): string | undefined => {
    try {
      const scale = targetWidth / sourceCanvas.width;
      const w = Math.max(80, Math.round(targetWidth));
      const h = Math.max(60, Math.round(sourceCanvas.height * scale));
      const out = document.createElement('canvas');
      out.width = w;
      out.height = h;
      const ctx = out.getContext('2d');
      if (!ctx) return undefined;

      ctx.drawImage(sourceCanvas, 0, 0, w, h);

      // Draw crisp red center hit dot
      const cx = w / 2;
      const cy = h / 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 5, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.95)';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#C81E2B';
      ctx.fill();

      return out.toDataURL('image/jpeg', quality);
    } catch {
      return undefined;
    }
  };

  const maxBytes = 16 * 1024;

  const first = encodeAt(160, 0.3);
  if (first && first.length <= maxBytes) {
    return first;
  }

  const second = encodeAt(128, 0.22);
  if (second && second.length <= maxBytes) {
    return second;
  }

  return undefined;
}
