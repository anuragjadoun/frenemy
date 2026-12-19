import { AlertCircle, Camera, Check, Crosshair, RefreshCw, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PRESET_SHIRT_SWATCHES,
  describeColorName,
  findSimilarColorPlayer,
  hexToHsv,
  sampleCenterPatch,
} from '../lib/colorMatch';
import { poseDetector } from '../lib/poseDetector';
import { sound } from '../lib/sound';
import { DetectionStrictness, HSV, PlayerState } from '../types';

interface ColorScannerProps {
  mode: 'scan' | 'test';
  players: PlayerState[];
  selfId: string;
  strictness: DetectionStrictness;
  initialColorHex: string | null;
  onSaveColor: (colorHex: string, hsv: HSV) => void;
  onClose: () => void;
}

export function ColorScanner({
  mode,
  players,
  selfId,
  strictness,
  initialColorHex,
  onSaveColor,
  onClose,
}: ColorScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);

  const [lockedHex, setLockedHex] = useState<string | null>(initialColorHex);
  const [lockedHsv, setLockedHsv] = useState<HSV | null>(
    initialColorHex ? hexToHsv(initialColorHex) : null
  );
  const [frozenDataUrl, setFrozenDataUrl] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [testMessage, setTestMessage] = useState<string | null>(null);
  const [testMatched, setTestMatched] = useState<boolean | null>(null);
  const [simpleMode, setSimpleMode] = useState(false);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const startCamera = async () => {
      if (
        typeof window !== 'undefined' &&
        !window.isSecureContext &&
        window.location.hostname !== 'localhost' &&
        window.location.hostname !== '127.0.0.1'
      ) {
        setCameraError(
          'Camera needs a secure HTTPS link to open. Please open this page over HTTPS.'
        );
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Camera is not available in this browser. You can still pick a colour swatch below.'
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        setCameraReady(true);
      } catch {
        if (!cancelled) {
          setCameraError(
            mode === 'scan'
              ? 'Camera permission was blocked. Allow camera access or pick a colour swatch below.'
              : 'Camera permission was blocked. Please allow camera access to test detection.'
          );
        }
      }
    };

    void startCamera();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [mode, stopCamera]);

  const similarPlayer =
    lockedHsv && mode === 'scan'
      ? findSimilarColorPlayer(lockedHsv, players, selfId)
      : null;

  const handleLockColor = () => {
    sound.unlock();
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;

    const frame = poseDetector.captureFrame(video);
    if (!frame) return;

    const sample = sampleCenterPatch(frame.ctx, frame.width, frame.height, 0.24, 10);
    setLockedHex(sample.hex);
    setLockedHsv(sample.hsv);
    try {
      setFrozenDataUrl(frame.canvas.toDataURL('image/jpeg', 0.72));
    } catch {
      setFrozenDataUrl(null);
    }
    sound.playLock();
  };

  const handleRescan = () => {
    setFrozenDataUrl(null);
  };

  const handleSelectSwatch = (hex: string) => {
    sound.unlock();
    const hsv = hexToHsv(hex);
    setLockedHex(hex);
    setLockedHsv(hsv);
    setFrozenDataUrl(null);
    sound.playLock();
  };

  const handleConfirmColor = () => {
    if (!lockedHex || !lockedHsv) return;
    onSaveColor(lockedHex, lockedHsv);
    stopCamera();
    onClose();
  };

  const handleTestShot = async () => {
    sound.unlock();
    const video = videoRef.current;
    if (!video || !video.videoWidth || testing) return;

    setTesting(true);
    setTestMessage('Checking...');
    setTestMatched(null);
    sound.playShot();

    const frame = poseDetector.captureFrame(video);
    if (!frame) {
      setTesting(false);
      setTestMessage('Camera frame not ready yet. Try again.');
      return;
    }

    const candidates = players.filter((p) => p.id !== selfId && p.hsv);
    if (candidates.length === 0) {
      const status = await poseDetector.ensureLoaded();
      setSimpleMode(status === 'fallback');
      const check = await poseDetector.detectPersonOnly(video);
      setTesting(false);
      if (check.found) {
        sound.playHit();
        setTestMatched(true);
        setTestMessage('Person found. Ask friends to lock their shirts too.');
      } else {
        sound.playMiss();
        setTestMatched(false);
        setTestMessage(
          check.usedFallback
            ? 'Simple Color Mode active. Lock a friend’s shirt to test.'
            : 'No person found'
        );
      }
      return;
    }

    const result = await poseDetector.analyzeFrame(
      frame,
      candidates,
      strictness,
      false
    );
    setSimpleMode(result.usedFallback);
    setTesting(false);

    if (result.hit && result.matchedPlayer) {
      sound.playHit();
      setTestMatched(true);
      setTestMessage(`Detected: ${result.matchedPlayer.nickname}`);
    } else if (result.reason === 'no_person') {
      sound.playMiss();
      setTestMatched(false);
      setTestMessage('No person found');
    } else {
      sound.playMiss();
      setTestMatched(false);
      setTestMessage('Person found, no matching shirt colour');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex w-full max-w-full flex-col overflow-x-hidden bg-[#0D0D0F] text-white match-lock select-none">
      {/* Top bar — minimal text over dark edge */}
      <div className="safe-top safe-x flex w-full min-w-0 items-center justify-between gap-2 px-5 py-3 landscape-short:py-1.5">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-bold tracking-[-0.02em]">
            {mode === 'scan' ? 'Scan My Shirt' : 'Test Shot'}
          </h2>
          <p className="break-words text-[12px] text-white/65">
            {mode === 'scan'
              ? 'Hold the square over the middle of your shirt'
              : 'Aim at a wall or a friend to check detection'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            stopCamera();
            onClose();
          }}
          className="flex h-11 w-11 shrink-0 items-center justify-center text-white/85 transition-colors hover:text-white"
          aria-label="Close camera"
        >
          <X className="h-5 w-5" strokeWidth={1.9} />
        </button>
      </div>

      {/* Live Camera Viewport */}
      <div className="relative flex-1 overflow-hidden bg-black">
        {cameraError ? (
          <div className="flex h-full flex-col items-center justify-center px-6 text-center">
            <Camera className="mb-3 h-10 w-10 text-white/45" strokeWidth={1.5} />
            <p className="max-w-xs text-sm leading-relaxed text-white/80">
              {cameraError}
            </p>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="h-full w-full object-cover"
            />
            {frozenDataUrl && mode === 'scan' && (
              <img
                src={frozenDataUrl}
                alt="Frozen shirt capture"
                className="absolute inset-0 h-full w-full object-cover"
              />
            )}

            {/* Center optical guide */}
            {mode === 'scan' ? (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="relative h-36 w-36 border border-white/60 shadow-[0_0_0_9999px_rgba(0,0,0,0.44)]">
                  <span className="absolute -top-0.5 -left-0.5 h-5 w-5 border-t-[3px] border-l-[3px] border-[#C81E2B]" />
                  <span className="absolute -top-0.5 -right-0.5 h-5 w-5 border-t-[3px] border-r-[3px] border-[#C81E2B]" />
                  <span className="absolute -bottom-0.5 -left-0.5 h-5 w-5 border-b-[3px] border-l-[3px] border-[#C81E2B]" />
                  <span className="absolute -right-0.5 -bottom-0.5 h-5 w-5 border-r-[3px] border-b-[3px] border-[#C81E2B]" />
                </div>
              </div>
            ) : (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <Crosshair
                  className={`h-14 w-14 transition-transform ${
                    testMatched === true
                      ? 'scale-110 text-[#C81E2B]'
                      : testMatched === false
                        ? 'text-white/75'
                        : 'text-white'
                  }`}
                  strokeWidth={1.5}
                />
              </div>
            )}

            {/* Minimal unboxed feedback caption */}
            {mode === 'test' && (testMessage || simpleMode) && (
              <div className="pointer-events-none absolute top-5 left-1/2 flex w-[calc(100%-32px)] max-w-xs -translate-x-1/2 flex-col items-center gap-1">
                {testMessage && (
                  <p
                    className={`w-full text-center text-[14px] font-bold tracking-[-0.01em] break-words drop-shadow-[0_2px_8px_rgba(0,0,0,0.85)] ${
                      testMatched === true ? 'text-[#FF8C94]' : 'text-white'
                    }`}
                  >
                    {testMessage}
                  </p>
                )}
                {simpleMode && (
                  <p className="text-[11px] font-medium tracking-[0.06em] text-white/75 uppercase drop-shadow">
                    Simple Color Mode
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Seamless Zero-Card Bottom Sheet */}
      <div className="safe-bottom safe-x max-h-[48dvh] w-full max-w-full overflow-y-auto bg-[#FAFAFB] px-5 pb-5 pt-4 text-[#0D0D0F] landscape-short:py-3">
        {mode === 'scan' ? (
          <div className="mx-auto w-full max-w-md min-w-0 space-y-4">
            {/* Current Locked Swatch */}
            {lockedHex && lockedHsv && (
              <div className="flex min-w-0 items-center justify-between gap-3 border-b border-[#E5E6EA] pb-3.5">
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    className="h-7 w-7 shrink-0 rounded-full border border-black/15"
                    style={{ backgroundColor: lockedHex }}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-[14px] font-bold text-[#0D0D0F]">
                      {describeColorName(lockedHsv)}
                    </p>
                    <p className="font-mono text-[11px] text-[#5D6068] tabular-nums">
                      {lockedHex}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleConfirmColor}
                  className="inline-flex min-h-[42px] shrink-0 items-center gap-1.5 rounded-[6px] bg-[#0D0D0F] px-4 text-[13px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985]"
                >
                  <Check className="h-4 w-4 shrink-0" strokeWidth={2.2} />
                  <span>Use Colour</span>
                </button>
              </div>
            )}

            {/* Duplicate colour warning (inline, no heavy card) */}
            {similarPlayer && (
              <p className="flex items-start gap-2 text-[12px] leading-relaxed text-[#C81E2B]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={2} />
                <span className="break-words">
                  Very close to <strong>{similarPlayer.nickname}</strong>&apos;s
                  shirt. Try a brighter ribbon, tape, or a different shirt.
                </span>
              </p>
            )}

            {/* Primary Capture / Re-scan */}
            {!cameraError && (
              <div className="flex items-center gap-2.5">
                {!frozenDataUrl ? (
                  <button
                    type="button"
                    disabled={!cameraReady}
                    onClick={handleLockColor}
                    className="flex h-12 flex-1 items-center justify-center rounded-[6px] bg-[#0D0D0F] text-[14px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985] disabled:opacity-45"
                  >
                    Lock Color
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleRescan}
                    className="flex h-12 flex-1 items-center justify-center gap-2 rounded-[6px] border border-[#0D0D0F] bg-transparent text-[14px] font-semibold text-[#0D0D0F] transition-colors hover:bg-[#0D0D0F] hover:text-white"
                  >
                    <RefreshCw className="h-4 w-4 shrink-0" strokeWidth={1.9} />
                    <span>Re-scan</span>
                  </button>
                )}
              </div>
            )}

            {/* Manual swatch row */}
            <div className="border-t border-[#E5E6EA] pt-3">
              <p className="mb-2.5 text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
                Manual swatch
              </p>
              <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                {PRESET_SHIRT_SWATCHES.map((swatch) => {
                  const selected =
                    lockedHex?.toUpperCase() === swatch.hex.toUpperCase();
                  return (
                    <button
                      key={swatch.hex}
                      type="button"
                      onClick={() => handleSelectSwatch(swatch.hex)}
                      title={swatch.label}
                      aria-label={`Pick ${swatch.label}`}
                      className={`h-9 w-9 shrink-0 rounded-full border transition-transform active:scale-95 ${
                        selected
                          ? 'scale-105 border-2 border-[#0D0D0F] ring-2 ring-[#C81E2B]/40'
                          : 'border-black/15'
                      }`}
                      style={{ backgroundColor: swatch.hex }}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-md min-w-0 items-center gap-3">
            <button
              type="button"
              disabled={!cameraReady || testing}
              onClick={() => void handleTestShot()}
              className="flex h-12 flex-1 items-center justify-center gap-2 rounded-[6px] bg-[#0D0D0F] text-[14px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985] disabled:opacity-45"
            >
              <Crosshair className="h-4 w-4 shrink-0" strokeWidth={2} />
              <span>{testing ? 'Checking...' : 'Take Test Shot'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                stopCamera();
                onClose();
              }}
              className="h-12 rounded-[6px] border border-[#0D0D0F] bg-transparent px-5 text-[14px] font-semibold text-[#0D0D0F]"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
