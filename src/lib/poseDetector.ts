import type { PoseLandmarker as PoseLandmarkerType } from '@mediapipe/tasks-vision';
import { DetectionStrictness, PlayerState } from '../types';
import {
  ColorMatchResult,
  Point2D,
  circleIntersectsPolygon,
  matchShirtToPlayers,
  quadArea,
  sampleCenterPatch,
  sampleInnerTorsoQuad,
  sampleLensTorsoQuad,
  scaleQuad,
} from './colorMatch';

// Must strictly match the pinned version in package.json for Vercel WASM reliability.
const MEDIAPIPE_VERSION = '1.5.0';
const WASM_CDN_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

const PASS1_MAX_WIDTH = 384;
const PASS2_ROI_FRACTION = 0.45; // Tight 45% high-res center crop for distant friends
const PASS2_MAX_WIDTH = 352;
const MIN_LANDMARK_VISIBILITY = 0.32;
const POSE_CACHE_TTL_MS = 260;
const POSE_THROTTLE_MS = 200;
const PASSIVE_LOCK_SLOW_MS = 180;

export type DetectorStatus = 'idle' | 'loading' | 'ready' | 'fallback';

export interface HeadZone {
  cx: number; // normalized 0..1 inside frame
  cy: number;
  r: number; // normalized relative to frame min dim
}

export interface CapturedShotFrame {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  lensRadiusPx: number;
  // High-res raw ROI canvas for Pass 2 distant detection (ONLY drawn when requested)
  sourceRect?: { sx: number; sy: number; sw: number; sh: number };
  roiCanvas?: HTMLCanvasElement;
  roiCtx?: CanvasRenderingContext2D;
  roiWidth?: number;
  roiHeight?: number;
  roiLensRadiusPx?: number;
}

export interface ShotAnalysisResult {
  hit: boolean;
  crit?: boolean;
  reason: 'hit' | 'no_person' | 'color_mismatch' | 'no_targets' | 'camera_not_ready';
  message: string;
  matchedPlayer: PlayerState | null;
  sampledHex?: string;
  usedFallback: boolean;
  torsoCount: number;
  usedDistantPass?: boolean;
}

export interface CaptureOptions {
  digitalZoom?: number; // 1 | 2 | 3 (fallback CSS scale on <video>)
  reticleRadiusCssPx?: number; // weapon/orientation dynamic radius
  includeRoi?: boolean; // grab high-res 45% center square for Pass 2 distant detection
}

interface CachedTarget {
  capturedAt: number;
  quad: Point2D[];
  head: HeadZone | null;
  isDistantPass: boolean;
}

function isMobileBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent
  );
}

/**
 * Builds a torso quad from pose landmarks. Uses shoulders (11,12) -> hips (23,24)
 * when reliable, and falls back to an upper-torso box extending ~1.3x shoulder
 * width downward when hips are cropped or obscured in close-ups.
 */
function buildTorsoQuad(
  lm: Array<{ x: number; y: number; visibility?: number }>
): Point2D[] | null {
  const ls = lm[11];
  const rs = lm[12];
  if (!ls || !rs) return null;

  const shoulderVis = Math.min(ls.visibility ?? 1, rs.visibility ?? 1);
  if (shoulderVis < MIN_LANDMARK_VISIBILITY) return null;

  const lh = lm[23];
  const rh = lm[24];
  const avgShoulderY = (ls.y + rs.y) / 2;
  const hipsVisible =
    Boolean(lh && rh) &&
    Math.min(lh!.visibility ?? 1, rh!.visibility ?? 1) >= MIN_LANDMARK_VISIBILITY &&
    (lh!.y + rh!.y) / 2 > avgShoulderY + 0.04;

  if (hipsVisible && lh && rh) {
    return [
      { x: ls.x, y: ls.y },
      { x: rs.x, y: rs.y },
      { x: rh.x, y: rh.y },
      { x: lh.x, y: lh.y },
    ];
  }

  // Close-up / partial body fallback: extend downward ~1.3x shoulder width
  const shoulderWidth = Math.hypot(rs.x - ls.x, rs.y - ls.y);
  if (shoulderWidth < 0.035) return null;
  const torsoHeight = shoulderWidth * 1.3;
  return [
    { x: ls.x, y: ls.y },
    { x: rs.x, y: rs.y },
    { x: rs.x, y: Math.min(1, rs.y + torsoHeight) },
    { x: ls.x, y: Math.min(1, ls.y + torsoHeight) },
  ];
}

/**
 * Builds a proportional head zone directly above shoulders (11,12) using nose (0) and ears (7,8).
 */
function buildHeadZone(
  lm: Array<{ x: number; y: number; visibility?: number }>
): HeadZone | null {
  const ls = lm[11];
  const rs = lm[12];
  if (!ls || !rs) return null;
  const shoulderWidth = Math.hypot(rs.x - ls.x, rs.y - ls.y);
  if (shoulderWidth < 0.03) return null;

  const nose = lm[0];
  const le = lm[7];
  const re = lm[8];
  const midShoulderX = (ls.x + rs.x) / 2;
  const midShoulderY = (ls.y + rs.y) / 2;

  let cx = midShoulderX;
  let cy = midShoulderY - shoulderWidth * 0.42;
  let r = shoulderWidth * 0.34;

  if (nose && (nose.visibility ?? 1) >= 0.35) {
    cx = nose.x;
    cy = nose.y - shoulderWidth * 0.04;
  }
  if (le && re && (le.visibility ?? 1) >= 0.35 && (re.visibility ?? 1) >= 0.35) {
    const earDist = Math.hypot(re.x - le.x, re.y - le.y);
    if (earDist > 0.02) {
      r = Math.max(shoulderWidth * 0.28, earDist * 0.72);
    }
  }

  return { cx, cy, r };
}

function doesLensHitHead(
  head: HeadZone,
  frameW: number,
  frameH: number,
  lensRadiusPx: number
): boolean {
  const hx = head.cx * frameW;
  const hy = head.cy * frameH;
  const hr = head.r * Math.min(frameW, frameH);
  const cx = frameW / 2;
  const cy = frameH / 2;
  const dist = Math.hypot(hx - cx, hy - cy);
  return dist <= hr + lensRadiusPx * 0.42;
}

class PoseDetectorService {
  private landmarker: PoseLandmarkerType | null = null;
  private status: DetectorStatus = 'idle';
  private loadPromise: Promise<DetectorStatus> | null = null;

  // Single in-flight lock + SMG rapid-spray cache
  private inferenceBusy = false;
  private lastInferenceAt = 0;
  private cachedTarget: CachedTarget | null = null;
  private passiveDisabled = false;

  getStatus(): DetectorStatus {
    return this.status;
  }

  isPassiveLockDisabled(): boolean {
    return this.passiveDisabled;
  }

  /**
   * Lazy-loads PoseLandmarker once on demand. Uses CPU delegate on Android/mobile
   * to prevent WebGL GPU context loss from blanking the live <video> surface on Chrome.
   */
  async ensureLoaded(): Promise<DetectorStatus> {
    if (this.status === 'ready' || this.status === 'fallback') {
      return this.status;
    }
    if (this.loadPromise) {
      return this.loadPromise;
    }

    this.status = 'loading';
    this.loadPromise = (async () => {
      try {
        const vision = await import('@mediapipe/tasks-vision');
        const fileset = await vision.FilesetResolver.forVisionTasks(WASM_CDN_URL);

        const preferCpu = isMobileBrowser();
        if (preferCpu) {
          this.landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: POSE_MODEL_URL,
              delegate: 'CPU',
            },
            runningMode: 'IMAGE',
            numPoses: 4,
            minPoseDetectionConfidence: 0.35,
            minPosePresenceConfidence: 0.35,
          });
        } else {
          try {
            this.landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
              baseOptions: {
                modelAssetPath: POSE_MODEL_URL,
                delegate: 'GPU',
              },
              runningMode: 'IMAGE',
              numPoses: 4,
              minPoseDetectionConfidence: 0.35,
              minPosePresenceConfidence: 0.35,
            });
          } catch {
            this.landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
              baseOptions: {
                modelAssetPath: POSE_MODEL_URL,
                delegate: 'CPU',
              },
              runningMode: 'IMAGE',
              numPoses: 4,
              minPoseDetectionConfidence: 0.35,
              minPosePresenceConfidence: 0.35,
            });
          }
        }

        this.status = 'ready';
        return this.status;
      } catch {
        this.landmarker = null;
        this.status = 'fallback';
        return this.status;
      } finally {
        this.loadPromise = null;
      }
    })();

    return this.loadPromise;
  }

  /**
   * Captures an ISOLATED center-cropped frame matching the exact visible `object-cover`
   * screen rectangle + optional CSS digital zoom scale factor. Also optionally extracts
   * a magnified 45% high-res center ROI for Pass 2 distant player detection.
   */
  captureFrame(
    video: HTMLVideoElement,
    options?: CaptureOptions
  ): CapturedShotFrame | null {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;

    const dispW = video.clientWidth || vw;
    const dispH = video.clientHeight || vh;
    const videoAspect = vw / vh;
    const dispAspect = dispW / dispH;

    let baseW = vw;
    let baseH = vh;

    if (videoAspect > dispAspect) {
      baseW = vh * dispAspect;
    } else if (videoAspect < dispAspect) {
      baseH = vw / dispAspect;
    }

    const digitalZoom = Math.max(1, options?.digitalZoom ?? 1);
    const sWidth = baseW / digitalZoom;
    const sHeight = baseH / digitalZoom;
    const sx = (vw - sWidth) / 2;
    const sy = (vh - sHeight) / 2;

    const scale = Math.min(1, PASS1_MAX_WIDTH / Math.max(1, sWidth));
    const width = Math.max(160, Math.round(sWidth * scale));
    const height = Math.max(120, Math.round(sHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.drawImage(video, sx, sy, sWidth, sHeight, 0, 0, width, height);

    const isShortLandscape = dispW > dispH && dispH <= 540;
    const radiusCssPx =
      options?.reticleRadiusCssPx ?? (isShortLandscape ? 36 : 44);

    const lensRadiusPx = Math.max(
      14,
      Math.min(width * 0.34, (radiusCssPx / Math.max(1, dispW)) * width)
    );

    const result: CapturedShotFrame = {
      canvas,
      ctx,
      width,
      height,
      lensRadiusPx,
      sourceRect: { sx, sy, sw: sWidth, sh: sHeight },
    };

    // High-res 45% center square directly from raw <video> BEFORE downscaling (for Pass 2 distant accuracy)
    if (options?.includeRoi) {
      const roiSw = sWidth * PASS2_ROI_FRACTION;
      const roiSh = sHeight * PASS2_ROI_FRACTION;
      const roiSx = (vw - roiSw) / 2;
      const roiSy = (vh - roiSh) / 2;
      const roiScale = Math.min(1, PASS2_MAX_WIDTH / Math.max(1, roiSw));
      const roiWidth = Math.max(160, Math.round(roiSw * roiScale));
      const roiHeight = Math.max(120, Math.round(roiSh * roiScale));

      const roiCanvas = document.createElement('canvas');
      roiCanvas.width = roiWidth;
      roiCanvas.height = roiHeight;
      const roiCtx = roiCanvas.getContext('2d', { willReadFrequently: true });
      if (roiCtx) {
        roiCtx.drawImage(video, roiSx, roiSy, roiSw, roiSh, 0, 0, roiWidth, roiHeight);
        // Scale lens radius into the magnified ROI coordinate space
        const roiLensRadiusPx = Math.max(
          16,
          Math.min(roiWidth * 0.4, (lensRadiusPx / width) * (roiWidth / PASS2_ROI_FRACTION))
        );
        result.roiCanvas = roiCanvas;
        result.roiCtx = roiCtx;
        result.roiWidth = roiWidth;
        result.roiHeight = roiHeight;
        result.roiLensRadiusPx = roiLensRadiusPx;
      }
    }

    return result;
  }

  private pickBestPose(
    poses: Array<Array<{ x: number; y: number; visibility?: number }>>,
    width: number,
    height: number,
    lensRadiusPx: number
  ): { quad: Point2D[]; head: HeadZone | null; crit: boolean } | null {
    const lensCenterPx: Point2D = { x: width / 2, y: height / 2 };
    const matches: Array<{
      quad: Point2D[];
      head: HeadZone | null;
      crit: boolean;
      area: number;
      distSq: number;
    }> = [];

    for (const lm of poses) {
      const rawQuad = buildTorsoQuad(lm);
      if (!rawQuad) continue;
      const head = buildHeadZone(lm);
      const crit = head ? doesLensHitHead(head, width, height, lensRadiusPx) : false;

      // Expand torso ~20% for forgiving hit registration on moving targets
      const paddedPx = scaleQuad(rawQuad, 1.2).map((p) => ({
        x: p.x * width,
        y: p.y * height,
      }));

      const hitsTorso = circleIntersectsPolygon(lensCenterPx, lensRadiusPx, paddedPx);
      if (!hitsTorso && !crit) continue;

      const cx =
        paddedPx.reduce((acc, p) => acc + p.x, 0) / paddedPx.length - lensCenterPx.x;
      const cy =
        paddedPx.reduce((acc, p) => acc + p.y, 0) / paddedPx.length - lensCenterPx.y;

      matches.push({
        quad: rawQuad,
        head,
        crit,
        area: quadArea(rawQuad),
        distSq: cx * cx + cy * cy,
      });
    }

    if (matches.length === 0) return null;
    matches.sort((a, b) => a.distSq - b.distSq || b.area - a.area);
    return {
      quad: matches[0].quad,
      head: matches[0].head,
      crit: matches[0].crit,
    };
  }

  /**
   * Runs 2-Pass Adaptive shot detection with SMG rapid-spray caching (<1ms fast path).
   */
  async analyzeFrame(
    frame: CapturedShotFrame,
    candidates: PlayerState[],
    strictness: DetectionStrictness,
    _includeSnapshot = false
  ): Promise<ShotAnalysisResult> {
    const eligible = candidates.filter((p) => p.alive && Boolean(p.hsv));
    if (eligible.length === 0) {
      return {
        hit: false,
        reason: 'no_targets',
        message: 'No target',
        matchedPlayer: null,
        usedFallback: this.status === 'fallback',
        torsoCount: 0,
      };
    }

    const status = await this.ensureLoaded();

    // Fallback: Simple Color Mode when offline / model unavailable
    if (status === 'fallback' || !this.landmarker) {
      const sample = sampleCenterPatch(frame.ctx, frame.width, frame.height, 0.16, 9);
      const match: ColorMatchResult = matchShirtToPlayers(
        sample.hsv,
        sample.hex,
        eligible,
        strictness
      );
      return {
        hit: Boolean(match.matchedPlayer),
        reason: match.matchedPlayer ? 'hit' : 'color_mismatch',
        message: match.matchedPlayer ? 'HIT' : 'Wrong shirt',
        matchedPlayer: match.matchedPlayer,
        sampledHex: sample.hex,
        usedFallback: true,
        torsoCount: 0,
      };
    }

    const now = performance.now();

    // Rapid SMG spray fast-path: reuse cached torso/head box for ~260ms, running only <1ms color cluster check
    if (
      this.cachedTarget &&
      now - this.cachedTarget.capturedAt <= POSE_CACHE_TTL_MS &&
      now - this.lastInferenceAt < POSE_THROTTLE_MS
    ) {
      const cached = this.cachedTarget;
      const lensCenterPx: Point2D = { x: frame.width / 2, y: frame.height / 2 };
      const match = sampleLensTorsoQuad(
        frame.ctx,
        frame.width,
        frame.height,
        cached.quad,
        lensCenterPx,
        frame.lensRadiusPx,
        eligible,
        strictness,
        cached.isDistantPass
      );
      const crit =
        Boolean(match.matchedPlayer) &&
        Boolean(cached.head && doesLensHitHead(cached.head, frame.width, frame.height, frame.lensRadiusPx));

      if (match.matchedPlayer) {
        return {
          hit: true,
          crit,
          reason: 'hit',
          message: crit ? 'CRIT' : 'HIT',
          matchedPlayer: match.matchedPlayer,
          sampledHex: match.sampledHex,
          usedFallback: false,
          torsoCount: 1,
          usedDistantPass: cached.isDistantPass,
        };
      }
      return {
        hit: false,
        reason: 'color_mismatch',
        message: 'Wrong shirt',
        matchedPlayer: null,
        sampledHex: match.sampledHex,
        usedFallback: false,
        torsoCount: 1,
      };
    }

    // Pass 1: Standard 384px center crop
    this.inferenceBusy = true;
    let totalPoses = 0;
    try {
      const res1 = this.landmarker.detect(frame.canvas);
      const poses1 = res1?.landmarks ?? [];
      totalPoses = poses1.length;
      this.lastInferenceAt = performance.now();

      const chosen1 = this.pickBestPose(poses1, frame.width, frame.height, frame.lensRadiusPx);

      if (chosen1) {
        this.cachedTarget = {
          capturedAt: performance.now(),
          quad: chosen1.quad,
          head: chosen1.head,
          isDistantPass: false,
        };
        const match = sampleLensTorsoQuad(
          frame.ctx,
          frame.width,
          frame.height,
          chosen1.quad,
          { x: frame.width / 2, y: frame.height / 2 },
          frame.lensRadiusPx,
          eligible,
          strictness,
          false
        );

        if (match.matchedPlayer) {
          return {
            hit: true,
            crit: chosen1.crit,
            reason: 'hit',
            message: chosen1.crit ? 'CRIT' : 'HIT',
            matchedPlayer: match.matchedPlayer,
            sampledHex: match.sampledHex,
            usedFallback: false,
            torsoCount: poses1.length,
            usedDistantPass: false,
          };
        }
        return {
          hit: false,
          reason: 'color_mismatch',
          message: 'Wrong shirt',
          matchedPlayer: null,
          sampledHex: match.sampledHex,
          usedFallback: false,
          torsoCount: poses1.length,
          usedDistantPass: false,
        };
      }

      // Pass 2: ONLY when Pass 1 finds no pose overlapping the crosshair — feed raw high-res 45% center ROI
      if (
        frame.roiCanvas &&
        frame.roiCtx &&
        frame.roiWidth &&
        frame.roiHeight &&
        frame.roiLensRadiusPx
      ) {
        const res2 = this.landmarker.detect(frame.roiCanvas);
        const poses2 = res2?.landmarks ?? [];
        totalPoses = Math.max(totalPoses, poses2.length);
        const chosen2 = this.pickBestPose(
          poses2,
          frame.roiWidth,
          frame.roiHeight,
          frame.roiLensRadiusPx
        );
        if (chosen2) {
          // Map normalized ROI coords back into full crop frame space for caching
          const offset = (1 - PASS2_ROI_FRACTION) / 2;
          const mappedQuad = chosen2.quad.map((p) => ({
            x: offset + p.x * PASS2_ROI_FRACTION,
            y: offset + p.y * PASS2_ROI_FRACTION,
          }));
          const mappedHead = chosen2.head
            ? {
                cx: offset + chosen2.head.cx * PASS2_ROI_FRACTION,
                cy: offset + chosen2.head.cy * PASS2_ROI_FRACTION,
                r: chosen2.head.r * PASS2_ROI_FRACTION,
              }
            : null;
          this.cachedTarget = {
            capturedAt: performance.now(),
            quad: mappedQuad,
            head: mappedHead,
            isDistantPass: true,
          };

          // Sample inside the magnified ROI with 60% tight core to eliminate background bleed
          const match = sampleLensTorsoQuad(
            frame.roiCtx,
            frame.roiWidth,
            frame.roiHeight,
            chosen2.quad,
            { x: frame.roiWidth / 2, y: frame.roiHeight / 2 },
            frame.roiLensRadiusPx,
            eligible,
            strictness,
            true
          );
          if (match.matchedPlayer) {
            return {
              hit: true,
              crit: chosen2.crit,
              reason: 'hit',
              message: chosen2.crit ? 'CRIT' : 'HIT',
              matchedPlayer: match.matchedPlayer,
              sampledHex: match.sampledHex,
              usedFallback: false,
              torsoCount: poses2.length,
              usedDistantPass: true,
            };
          }
          return {
            hit: false,
            reason: 'color_mismatch',
            message: 'Wrong shirt',
            matchedPlayer: null,
            sampledHex: match.sampledHex,
            usedFallback: false,
            torsoCount: poses2.length,
            usedDistantPass: true,
          };
        }
      }

      this.cachedTarget = null;
      return {
        hit: false,
        reason: 'no_person',
        message: 'No target',
        matchedPlayer: null,
        usedFallback: false,
        torsoCount: totalPoses,
      };
    } catch {
      const sample = sampleCenterPatch(frame.ctx, frame.width, frame.height, 0.16, 9);
      const match = matchShirtToPlayers(sample.hsv, sample.hex, eligible, strictness);
      return {
        hit: Boolean(match.matchedPlayer),
        reason: match.matchedPlayer ? 'hit' : 'color_mismatch',
        message: match.matchedPlayer ? 'HIT' : 'Wrong shirt',
        matchedPlayer: match.matchedPlayer,
        sampledHex: sample.hex,
        usedFallback: true,
        torsoCount: 0,
      };
    } finally {
      this.inferenceBusy = false;
    }
  }

  /**
   * Super-light passive aim-lock probe (~3–4 fps when idle).
   * Auto-disables permanently if a single inference exceeds 180ms on low-end phones.
   */
  probeAimLock(
    video: HTMLVideoElement,
    allTargets: PlayerState[],
    strictness: DetectionStrictness,
    isEnemyFn: (player: PlayerState) => boolean,
    options?: CaptureOptions
  ): 'none' | 'enemy' | 'teammate' {
    if (this.passiveDisabled || this.inferenceBusy || !this.landmarker || this.status !== 'ready') {
      return 'none';
    }
    const eligible = allTargets.filter((p) => p.alive && Boolean(p.hsv));
    if (eligible.length === 0) return 'none';

    const frame = this.captureFrame(video, { ...options, includeRoi: false });
    if (!frame) return 'none';

    this.inferenceBusy = true;
    const t0 = performance.now();
    try {
      const res = this.landmarker.detect(frame.canvas);
      const dt = performance.now() - t0;
      if (dt > PASSIVE_LOCK_SLOW_MS) {
        this.passiveDisabled = true;
        return 'none';
      }
      const poses = res?.landmarks ?? [];
      const chosen = this.pickBestPose(poses, frame.width, frame.height, frame.lensRadiusPx);
      if (!chosen) return 'none';

      const match = sampleLensTorsoQuad(
        frame.ctx,
        frame.width,
        frame.height,
        chosen.quad,
        { x: frame.width / 2, y: frame.height / 2 },
        frame.lensRadiusPx,
        eligible,
        strictness,
        false
      );
      if (!match.matchedPlayer) return 'none';
      return isEnemyFn(match.matchedPlayer) ? 'enemy' : 'teammate';
    } catch {
      return 'none';
    } finally {
      this.inferenceBusy = false;
    }
  }

  /**
   * Used in Practice Mode Camera view to check whether ANY person intersects the lens.
   */
  async detectPersonInFrame(frame: CapturedShotFrame): Promise<{
    found: boolean;
    sampledHex?: string;
    usedFallback: boolean;
  }> {
    const status = await this.ensureLoaded();
    if (status === 'fallback' || !this.landmarker) {
      const sample = sampleCenterPatch(frame.ctx, frame.width, frame.height, 0.16, 7);
      return { found: false, sampledHex: sample.hex, usedFallback: true };
    }
    try {
      const result = this.landmarker.detect(frame.canvas);
      const poses = result?.landmarks ?? [];
      const chosen = this.pickBestPose(poses, frame.width, frame.height, frame.lensRadiusPx);
      if (chosen) {
        const sample = sampleInnerTorsoQuad(
          frame.ctx,
          frame.width,
          frame.height,
          chosen.quad,
          7
        );
        return { found: true, sampledHex: sample.hex, usedFallback: false };
      }
      return { found: false, usedFallback: false };
    } catch {
      return { found: false, usedFallback: true };
    }
  }

  /**
   * Convenience wrapper used by ColorScanner to capture a frame and check for a person.
   */
  async detectPersonOnly(video: HTMLVideoElement): Promise<{
    found: boolean;
    sampledHex?: string;
    usedFallback: boolean;
  }> {
    const frame = this.captureFrame(video);
    if (!frame) return { found: false, usedFallback: this.status === 'fallback' };
    return this.detectPersonInFrame(frame);
  }

  dispose(): void {
    try {
      this.landmarker?.close();
    } catch {
      // Ignore
    }
    this.landmarker = null;
    this.status = 'idle';
    this.cachedTarget = null;
  }
}

export const poseDetector = new PoseDetectorService();
