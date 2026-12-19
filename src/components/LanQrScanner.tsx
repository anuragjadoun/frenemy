import jsQR from 'jsqr';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';

interface LanQrScannerProps {
  title: string;
  hint: string;
  acceptCode: (raw: string) => boolean;
  onDecoded: (raw: string) => void;
  onCancel: () => void;
  pastePlaceholder?: string;
}

const SCAN_INTERVAL_MS = 83; // ~12 fps
const MAX_SCAN_SIDE = 960;

export function LanQrScanner({
  title,
  hint,
  acceptCode,
  onDecoded,
  onCancel,
  pastePlaceholder = 'Paste FL1:... or FA1:... code',
}: LanQrScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const decodedRef = useRef(false);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteValue, setPasteValue] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    let active = true;
    decodedRef.current = false;

    const startCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        if (active) {
          setCameraError('Camera unavailable on this device. Paste the code below.');
          setPasteOpen(true);
        }
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 960 },
          },
          audio: false,
        });

        if (!active || decodedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }

        timerRef.current = window.setInterval(() => {
          if (!active || decodedRef.current) return;
          const vid = videoRef.current;
          const cvs = canvasRef.current;
          if (!vid || !cvs || vid.readyState < 2 || vid.videoWidth === 0) return;

          const maxDim = Math.max(vid.videoWidth, vid.videoHeight);
          const scale = Math.min(1, MAX_SCAN_SIDE / maxDim);
          const w = Math.max(160, Math.round(vid.videoWidth * scale));
          const h = Math.max(120, Math.round(vid.videoHeight * scale));
          if (cvs.width !== w) cvs.width = w;
          if (cvs.height !== h) cvs.height = h;

          const ctx = cvs.getContext('2d', { willReadFrequently: true });
          if (!ctx) return;

          ctx.drawImage(vid, 0, 0, w, h);
          const imageData = ctx.getImageData(0, 0, w, h);
          const result = jsQR(imageData.data, w, h, {
            inversionAttempts: 'dontInvert',
          });

          if (result?.data && acceptCode(result.data)) {
            decodedRef.current = true;
            stopCamera();
            onDecoded(result.data.trim());
          }
        }, SCAN_INTERVAL_MS);
      } catch {
        if (active) {
          setCameraError(
            'Camera permission denied or busy. Paste the pairing code below.'
          );
          setPasteOpen(true);
        }
      }
    };

    void startCamera();

    return () => {
      active = false;
      stopCamera();
    };
  }, [acceptCode, onDecoded, stopCamera]);

  const handleCancel = () => {
    stopCamera();
    onCancel();
  };

  const handlePasteSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = pasteValue.replace(/\s+/g, '');
    if (!acceptCode(cleaned)) {
      setPasteError('Please paste the exact QR code text.');
      return;
    }
    setPasteError(null);
    decodedRef.current = true;
    stopCamera();
    onDecoded(cleaned);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex w-full max-w-full flex-col overflow-x-hidden bg-[#FAFAFB] text-[#0D0D0F]"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <header className="safe-top mx-auto flex w-full max-w-md min-w-0 items-center justify-between border-b border-[#E5E6EA] px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="truncate text-[16px] font-bold tracking-[-0.02em] text-[#0D0D0F]">
            {title}
          </h2>
          <p className="truncate text-[12px] text-[#5D6068]">{hint}</p>
        </div>
        <button
          type="button"
          onClick={handleCancel}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[4px] text-[#5D6068] transition-colors hover:text-[#0D0D0F]"
          aria-label="Close scanner"
        >
          <X className="h-5 w-5" strokeWidth={1.85} />
        </button>
      </header>

      <main className="safe-bottom mx-auto flex w-full max-w-md min-w-0 flex-1 flex-col justify-center px-5 py-6">
        {!cameraError ? (
          <div className="relative mx-auto aspect-square w-full max-w-[300px] overflow-hidden bg-[#0D0D0F]">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className="h-full w-full object-cover"
            />
            {/* Minimal hairline target brackets */}
            <div
              className="pointer-events-none absolute inset-8"
              aria-hidden="true"
            >
              <span className="absolute left-0 top-0 h-5 w-5 border-l-2 border-t-2 border-white" />
              <span className="absolute right-0 top-0 h-5 w-5 border-r-2 border-t-2 border-white" />
              <span className="absolute bottom-0 left-0 h-5 w-5 border-b-2 border-l-2 border-white" />
              <span className="absolute bottom-0 right-0 h-5 w-5 border-b-2 border-r-2 border-white" />
            </div>
          </div>
        ) : (
          <p className="w-full break-words py-4 text-center text-[13px] font-medium text-[#C81E2B]">
            {cameraError}
          </p>
        )}

        <canvas ref={canvasRef} className="hidden" />

        {/* Subtle Paste Fallback Toggle */}
        <div className="mt-6 w-full min-w-0 border-t border-[#E5E6EA] pt-4 text-center">
          {!pasteOpen ? (
            <button
              type="button"
              onClick={() => setPasteOpen(true)}
              className="min-h-[40px] text-[13px] font-semibold text-[#5D6068] underline underline-offset-4 transition-colors hover:text-[#0D0D0F]"
            >
              Paste code
            </button>
          ) : (
            <form
              onSubmit={handlePasteSubmit}
              className="w-full min-w-0 space-y-3 text-left"
            >
              <label
                htmlFor="lan-paste-code"
                className="block text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase"
              >
                Paste pairing code
              </label>
              <textarea
                id="lan-paste-code"
                rows={3}
                value={pasteValue}
                onChange={(e) => setPasteValue(e.target.value)}
                placeholder={pastePlaceholder}
                className="w-full min-w-0 max-w-full rounded-none border-0 border-b border-[#C8CBD2] bg-transparent px-0 py-2 font-mono text-[12px] text-[#0D0D0F] placeholder:text-[#9A9DA6] focus:border-[#0D0D0F] focus:outline-none"
              />
              {pasteError && (
                <p className="text-[12px] font-medium text-[#C81E2B]">
                  {pasteError}
                </p>
              )}
              <div className="flex items-center gap-3 pt-1">
                <button
                  type="submit"
                  className="h-11 flex-1 rounded-[6px] bg-[#0D0D0F] px-4 text-[13px] font-bold text-white transition-transform active:scale-[0.985]"
                >
                  Use Code
                </button>
                <button
                  type="button"
                  onClick={handleCancel}
                  className="h-11 shrink-0 px-3 text-[13px] font-semibold text-[#5D6068] underline underline-offset-4"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
