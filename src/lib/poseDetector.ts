import type { PoseLandmarker as PoseLandmarkerType } from '@mediapipe/tasks-vision';
import { DetectionStrictness, PlayerState } from '../types';
import {
  ColorMatchResult,
  Point2D,
  createHitSnapshot,
  matchShirtToPlayers,
  pointInPolygon,
  quadArea,
  sampleCenterPatch,
  sampleInnerTorsoQuad,
  scaleQuad,
} from './colorMatch';

// Must strictly match the pinned version in package.json for Vercel WASM reliability.
const MEDIAPIPE_VERSION = '1.5.0';
const WASM_CDN_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const POSE_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

const MAX_CAPTURE_WIDTH = 640;
const MIN_LANDMARK_VISIBILITY = 0.35;

export type DetectorStatus = 'idle' | 'loading' | 'ready' | 'fallback';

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

class PoseDetectorService {
  private landmarker: PoseLandmarkerType | null = null;
  private status: DetectorStatus = 'idle';
  private loadPromise: Promise<DetectorStatus> | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private captureCtx: CanvasRenderingContext2D | null = null;

  getStatus(): DetectorStatus {
    return this.status;
  }

  private ensureCanvas(width: number, height: number): {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
  } | null {
    if (!this.captureCanvas) {
      this.captureCanvas = document.createElement('canvas');
      this.captureCtx = this.captureCanvas.getContext('2d', {
        willReadFrequently: true,
      });
    }
    if (!this.captureCtx) return null;
    if (this.captureCanvas.width !== width || this.captureCanvas.height !== height) {
      this.captureCanvas.width = width;
      this.captureCanvas.height = height;
    }
    return { canvas: this.captureCanvas, ctx: this.captureCtx };
  }

  /**
   * Lazy-loads PoseLandmarker once on demand. Tries GPU first and falls back to CPU
   * automatically for budget Android devices. If CDN/model loading fails completely,
   * switches smoothly to Simple Color Mode so gameplay never breaks.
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

        try {
          this.landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: POSE_MODEL_URL,
              delegate: 'GPU',
            },
            runningMode: 'IMAGE',
            numPoses: 4,
            minPoseDetectionConfidence: 0.45,
            minPosePresenceConfidence: 0.45,
          });
        } catch {
          // Automatic CPU fallback if WebGL/GPU delegate is unsupported
          this.landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
            baseOptions: {
              modelAssetPath: POSE_MODEL_URL,
              delegate: 'CPU',
            },
            runningMode: 'IMAGE',
            numPoses: 4,
            minPoseDetectionConfidence: 0.45,
            minPosePresenceConfidence: 0.45,
          });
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
   * Captures a single video frame onto our reusable offscreen canvas (<=640px wide).
   */
  captureFrame(video: HTMLVideoElement): {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    width: number;
    height: number;
  } | null {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;

    const scale = vw > MAX_CAPTURE_WIDTH ? MAX_CAPTURE_WIDTH / vw : 1;
    const width = Math.max(160, Math.round(vw * scale));
    const height = Math.max(120, Math.round(vh * scale));

    const buf = this.ensureCanvas(width, height);
    if (!buf) return null;

    buf.ctx.drawImage(video, 0, 0, width, height);
    return { canvas: buf.canvas, ctx: buf.ctx, width, height };
  }

  /**
   * Runs ON-DEMAND shot detection against a captured canvas frame.
   * Never call this in a continuous 30-60 FPS loop.
   */
  async analyzeFrame(
    frame: {
      canvas: HTMLCanvasElement;
      ctx: CanvasRenderingContext2D;
      width: number;
      height: number;
    },
    candidates: PlayerState[],
    strictness: DetectionStrictness,
    includeSnapshot = true
  ): Promise<ShotAnalysisResult> {
    const eligible = candidates.filter((p) => p.alive && Boolean(p.hsv));
    if (eligible.length === 0) {
      return {
        hit: false,
        reason: 'no_targets',
        message: 'No active players with locked shirt colours',
        matchedPlayer: null,
        usedFallback: this.status === 'fallback',
        torsoCount: 0,
      };
    }

    const status = await this.ensureLoaded();

    // Fallback: Simple Color Mode using a tight center patch when offline / model fails
    if (status === 'fallback' || !this.landmarker) {
      const sample = sampleCenterPatch(frame.ctx, frame.width, frame.height, 0.14, 9);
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
          message: `Hit ${match.matchedPlayer.nickname}!`,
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
        message: 'Shirt colour did not match',
        matchedPlayer: null,
        sampledHex: sample.hex,
        usedFallback: true,
        torsoCount: 0,
      };
    }

    // Step B: Person Pose Gatekeeper (blocks walls, blue bedsheets, sofas, sky)
    let poses: Array<Array<{ x: number; y: number; visibility?: number }>> = [];
    try {
      const result = this.landmarker.detect(frame.canvas);
      poses = result?.landmarks ?? [];
    } catch {
      // Safe fallback to tight center patch if a single inference frame throws
      const sample = sampleCenterPatch(frame.ctx, frame.width, frame.height, 0.14, 9);
      const match = matchShirtToPlayers(sample.hsv, sample.hex, eligible, strictness);
      return {
        hit: Boolean(match.matchedPlayer),
        reason: match.matchedPlayer ? 'hit' : 'color_mismatch',
        message: match.matchedPlayer
          ? `Hit ${match.matchedPlayer.nickname}!`
          : 'No match found',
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

    const crosshair: Point2D = { x: 0.5, y: 0.5 };
    const coveringTorsos: Array<{ quad: Point2D[]; area: number }> = [];

    for (const lm of poses) {
      const ls = lm[11]; // left shoulder
      const rs = lm[12]; // right shoulder
      const lh = lm[23]; // left hip
      const rh = lm[24]; // right hip
      if (!ls || !rs || !lh || !rh) continue;

      const minVis = Math.min(
        ls.visibility ?? 1,
        rs.visibility ?? 1,
        lh.visibility ?? 1,
        rh.visibility ?? 1
      );
      if (minVis < MIN_LANDMARK_VISIBILITY) continue;

      // Perimeter order: LS -> RS -> RH -> LH
      const rawQuad: Point2D[] = [
        { x: ls.x, y: ls.y },
        { x: rs.x, y: rs.y },
        { x: rh.x, y: rh.y },
        { x: lh.x, y: lh.y },
      ];

      // Pad slightly (~10%) for comfortable aiming on moving friends
      const paddedQuad = scaleQuad(rawQuad, 1.1);
      if (pointInPolygon(crosshair, paddedQuad)) {
        coveringTorsos.push({
          quad: rawQuad,
          area: quadArea(rawQuad),
        });
      }
    }

    if (coveringTorsos.length === 0) {
      return {
        hit: false,
        reason: 'no_person',
        message: 'No person in sights',
        matchedPlayer: null,
        usedFallback: false,
        torsoCount: poses.length,
      };
    }

    // Pick the largest / closest torso covering the crosshair
    coveringTorsos.sort((a, b) => b.area - a.area);
    const chosen = coveringTorsos[0];

    // Step C: Sample strictly inside the shrunk INNER torso quad (~20% inset)
    const sampled = sampleInnerTorsoQuad(
      frame.ctx,
      frame.width,
      frame.height,
      chosen.quad,
      9
    );

    const match = matchShirtToPlayers(
      sampled.hsv,
      sampled.hex,
      eligible,
      strictness
    );

    if (match.matchedPlayer) {
      return {
        hit: true,
        reason: 'hit',
        message: `Hit ${match.matchedPlayer.nickname}!`,
        matchedPlayer: match.matchedPlayer,
        sampledHex: sampled.hex,
        snapshotDataUrl: includeSnapshot ? createHitSnapshot(frame.canvas) : undefined,
        usedFallback: false,
        torsoCount: poses.length,
      };
    }

    return {
      hit: false,
      reason: 'color_mismatch',
      message: 'Person found, shirt colour did not match',
      matchedPlayer: null,
      sampledHex: sampled.hex,
      usedFallback: false,
      torsoCount: poses.length,
    };
  }

  /**
   * Used in Practice Mode when the player prefers checking whether ANY person
   * is in sights using the real camera pose gatekeeper.
   */
  async detectPersonOnly(video: HTMLVideoElement): Promise<{
    found: boolean;
    sampledHex?: string;
    usedFallback: boolean;
  }> {
    const frame = this.captureFrame(video);
    if (!frame) return { found: false, usedFallback: this.status === 'fallback' };
    const status = await this.ensureLoaded();
    if (status === 'fallback' || !this.landmarker) {
      const sample = sampleCenterPatch(frame.ctx, frame.width, frame.height, 0.14, 7);
      return { found: false, sampledHex: sample.hex, usedFallback: true };
    }
    try {
      const result = this.landmarker.detect(frame.canvas);
      const poses = result?.landmarks ?? [];
      for (const lm of poses) {
        const ls = lm[11];
        const rs = lm[12];
        const lh = lm[23];
        const rh = lm[24];
        if (!ls || !rs || !lh || !rh) continue;
        const padded = scaleQuad(
          [
            { x: ls.x, y: ls.y },
            { x: rs.x, y: rs.y },
            { x: rh.x, y: rh.y },
            { x: lh.x, y: lh.y },
          ],
          1.12
        );
        if (pointInPolygon({ x: 0.5, y: 0.5 }, padded)) {
          const sample = sampleInnerTorsoQuad(
            frame.ctx,
            frame.width,
            frame.height,
            [
              { x: ls.x, y: ls.y },
              { x: rs.x, y: rs.y },
              { x: rh.x, y: rh.y },
              { x: lh.x, y: lh.y },
            ],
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

  dispose(): void {
    try {
      this.landmarker?.close();
    } catch {
      // Ignore
    }
    this.landmarker = null;
    this.status = 'idle';
    this.captureCanvas = null;
    this.captureCtx = null;
  }
}

export const poseDetector = new PoseDetectorService();
