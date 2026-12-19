import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';

interface QrCanvasProps {
  value: string;
  size?: number;
  label?: string;
}

export function QrCanvas({ value, size = 248, label = 'QR code' }: QrCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !value) return;
    let cancelled = false;

    setError(null);
    QRCode.toCanvas(
      canvas,
      value,
      {
        width: size,
        margin: 2,
        errorCorrectionLevel: 'L',
        color: {
          dark: '#0D0D0F',
          light: '#FFFFFF',
        },
      },
      (err) => {
        if (!cancelled && err) {
          setError('Could not render QR. Use Copy code below.');
        }
      }
    );

    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (error) {
    return (
      <p className="w-full max-w-[260px] break-words py-6 text-center text-xs text-[#C81E2B]">
        {error}
      </p>
    );
  }

  return (
    <div className="mx-auto w-full max-w-[260px] bg-white p-1">
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={label}
        className="block h-auto w-full max-w-full"
      />
    </div>
  );
}
