import type { PoseLandmarker as PoseLandmarkerType } from '@mediapipe/tasks-vision';
import { DetectionStrictness, PlayerState } from '../types';
import {
  ColorMatchResult,
  Point2D,
  circleIntersectsPolygon,
  createHitSnapshot,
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

const MAX_CAPTURE_WIDTH = 360;
const MIN_LANDMARK_VISIBILITY = 0.32;
const CROSSHAIR_RADIUS_PORTRAIT_PX = 44; // Matches 88px outer lens diameter
const CROSSHAIR_RADIUS_LANDSCAPE_PX = 36; // Matches ~72px outer lens diameter in short landscape

export type DetectorStatus = 'idle' | 'loading' | 'ready' | 'fallback';

export interface CapturedShotFrame {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  lensRadiusPx: number;
}

export interface ShotAnalysisResult {
  hit: boolean;
  reason: 'hit' | 'no_person' | 'color_mismatch' | 'no_targets' | 'camera_not_ready';
  message: string;
  matchedPlayer: PlayerState | null;
  sampledHex?: string;
  snapshotDataUrl?: string;
  usedFallback: boolean;
  torsoCount: number;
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
    ((lh!.y + rh!.y) / 2) > avgShoulderY + 0.04;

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
  if (shoulderWidth < 0.04) return null;
  const torsoHeight = shoulderWidth * 1.3;
  return [
    { x: ls.x, y: ls.y },
    { x: rs.x, y: rs.y },
    { x: rs.x, y: Math.min(1, rs.y + torsoHeight) },
    { x: ls.x, y: Math.min(1, ls.y + torsoHeight) },
  ];
}

class PoseDetectorService {
  private landmarker: PoseLandmarkerType | null = null;
  private status: DetectorStatus = 'idle';
  private loadPromise: Promise<DetectorStatus> | null = null;

  getStatus(): DetectorStatus {
    return this.status;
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
            minPoseDetectionConfidence: 0.4,
            minPosePresenceConfidence: 0.4,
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
              minPoseDetectionConfidence: 0.4,
              minPosePresenceConfidence: 0.4,
            });
          } catch {
            // Immediate CPU fallback on any GPU/WebGL error
            this.landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
              baseOptions: {
                modelAssetPath: POSE_MODEL_URL,
                delegate: 'CPU',
              },
              runningMode: 'IMAGE',
              numPoses: 4,
              minPoseDetectionConfidence: 0.4,
              minPosePresenceConfidence: 0.4,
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
   * screen rectangle (max 360px wide) so queued rapid-fire shots never overwrite each other.
   */
  captureFrame(video: HTMLVideoElement): CapturedShotFrame | null {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;

    const dispW = video.clientWidth || vw;
    const dispH = video.clientHeight || vh;
    const videoAspect = vw / vh;
    const dispAspect = dispW / dispH;

    let sx = 0;
    let sy = 0;
    let sWidth = vw;
    let sHeight = vh;

    if (videoAspect > dispAspect) {
      // Video is wider than screen: crop left/right equally
      sWidth = vh * dispAspect;
      sx = (vw - sWidth) / 2;
    } else if (videoAspect < dispAspect) {
      // Video is taller than screen: crop top/bottom equally
      sHeight = vw / dispAspect;
      sy = (vh - sHeight) / 2;
    }

    const scale = Math.min(1, MAX_CAPTURE_WIDTH / Math.max(1, sWidth));
    const width = Math.max(160, Math.round(sWidth * scale));
    const height = Math.max(120, Math.round(sHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    ctx.drawImage(video, sx, sy, sWidth, sHeight, 0, 0, width, height);

    const isShortLandscape = dispW > dispH && dispH <= 540;
    const radiusCssPx = isShortLandscape
      ? CROSSHAIR_RADIUS_LANDSCAPE_PX
      : CROSSHAIR_RADIUS_PORTRAIT_PX;

    const lensRadiusPx = Math.max(
      14,
      Math.min(width * 0.3, (radiusCssPx / Math.max(1, dispW)) * width)
    );

    return { canvas, ctx, width, height, lensRadiusPx };
  }

  /**
   * Runs ON-DEMAND shot detection against an isolated captured frame.
   */
  async analyzeFrame(
    frame: CapturedShotFrame,
    candidates: PlayerState[],
    strictness: DetectionStrictness,
    includeSnapshot = true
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
      if (match.matchedPlayer) {
        return {
          hit: true,
          reason: 'hit',
          message: 'HIT',
          matchedPlayer: match.matchedPlayer,
          sampledHex: sample.hex,
          snapshotDataUrl: includeSnapshot ? createHitSnapshot(frame.canvas) : undefined,
          usedFallback: true,
          torsoCount: 0,
        };
      }
      return {
        hit: false,
        reason: 'color_mismatch',
        message: 'Wrong shirt',
        matchedPlayer: null,
        sampledHex: sample.hex,
        usedFallback: true,
        torsoCount: 0,
      };
    }

    // Person Pose Gatekeeper (blocks walls, bedsheets, sofas, sky)
    let poses: Array<Array<{ x: number; y: number; visibility?: number }>> = [];
    try {
      const result = this.landmarker.detect(frame.canvas);
      poses = result?.landmarks ?? [];
    } catch {
      const sample = sampleCenterPatch(frame.ctx, frame.width, frame.height, 0.16, 9);
      const match = matchShirtToPlayers(sample.hsv, sample.hex, eligible, strictness);
      return {
        hit: Boolean(match.matchedPlayer),
        reason: match.matchedPlayer ? 'hit' : 'color_mismatch',
        message: match.matchedPlayer ? 'HIT' : 'Wrong shirt',
        matchedPlayer: match.matchedPlayer,
        sampledHex: sample.hex,
        snapshotDataUrl:
          match.matchedPlayer && includeSnapshot
            ? createHitSnapshot(frame.canvas)
            : undefined,
        usedFallback: true,
        torsoCount: 0,
      };
    }

    const lensCenterPx: Point2D = { x: frame.width / 2, y: frame.height / 2 };
    const coveringTorsos: Array<{ quad: Point2D[]; area: number; distSq: number }> = [];

    for (const lm of poses) {
      const rawQuad = buildTorsoQuad(lm);
      if (!rawQuad) continue;

      // Expand torso ~20% for forgiving hit registration on moving targets
      const paddedQuad = scaleQuad(rawQuad, 1.2);
      const paddedPx = paddedQuad.map((p) => ({
        x: p.x * frame.width,
        y: p.y * frame.height,
      }));

      if (circleIntersectsPolygon(lensCenterPx, frame.lensRadiusPx, paddedPx)) {
        const cx =
          (paddedPx.reduce((acc, p) => acc + p.x, 0) / paddedPx.length) - lensCenterPx.x;
        const cy =
          (paddedPx.reduce((acc, p) => acc + p.y, 0) / paddedPx.length) - lensCenterPx.y;
        coveringTorsos.push({
          quad: rawQuad,
          area: quadArea(rawQuad),
          distSq: cx * cx + cy * cy,
        });
      }
    }

    if (coveringTorsos.length === 0) {
      return {
        hit: false,
        reason: 'no_person',
        message: 'No target',
        matchedPlayer: null,
        usedFallback: false,
        torsoCount: poses.length,
      };
    }

    // Prefer largest torso closest to the crosshair center
    coveringTorsos.sort((a, b) => a.distSq - b.distSq || b.area - a.area);
    const chosen = coveringTorsos[0];

    // Sample dominant cluster strictly inside lens ∩ inner torso quad
    const match = sampleLensTorsoQuad(
      frame.ctx,
      frame.width,
      frame.height,
      chosen.quad,
      lensCenterPx,
      frame.lensRadiusPx,
      eligible,
      strictness
    );

    if (match.matchedPlayer) {
      return {
        hit: true,
        reason: 'hit',
        message: 'HIT',
        matchedPlayer: match.matchedPlayer,
        sampledHex: match.sampledHex,
        snapshotDataUrl: includeSnapshot ? createHitSnapshot(frame.canvas) : undefined,
        usedFallback: false,
        torsoCount: poses.length,
      };
    }

    return {
      hit: false,
      reason: 'color_mismatch',
      message: 'Wrong shirt',
      matchedPlayer: null,
      sampledHex: match.sampledHex,
      usedFallback: false,
      torsoCount: poses.length,
    };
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
      const lensCenterPx: Point2D = { x: frame.width / 2, y: frame.height / 2 };

      for (const lm of poses) {
        const rawQuad = buildTorsoQuad(lm);
        if (!rawQuad) continue;
        const paddedPx = scaleQuad(rawQuad, 1.2).map((p) => ({
          x: p.x * frame.width,
          y: p.y * frame.height,
        }));
        if (circleIntersectsPolygon(lensCenterPx, frame.lensRadiusPx, paddedPx)) {
          const sample = sampleInnerTorsoQuad(
            frame.ctx,
            frame.width,
            frame.height,
            rawQuad,
            7
          );
          return { found: true, sampledHex: sample.hex, usedFallback: false };
        }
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
  }
}

export const poseDetector = new PoseDetectorService();
