import { ArrowLeft } from 'lucide-react';
import QRCode from 'qrcode';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isLanOfferCode } from '../lib/lanCodec';
import { splitLanErrorAndDiag } from '../lib/network';
import { BrandLogo } from './BrandLogo';
import { LanQrScanner } from './LanQrScanner';

interface LanJoinViewProps {
  onOfferScanned: (
    offerCode: string
  ) => Promise<{ ok: true; answerCode: string } | { ok: false; error: string }>;
  onResetAttempt: () => void;
  onCancel: () => void;
  connectionError: string | null;
}

type JoinStep = 'scan' | 'generating' | 'show-answer' | 'error';

function copyFallback(text: string): boolean {
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function LanJoinView({
  onOfferScanned,
  onResetAttempt,
  onCancel,
  connectionError,
}: LanJoinViewProps) {
  const [step, setStep] = useState<JoinStep>('scan');
  const [answerCode, setAnswerCode] = useState<string>('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorDiag, setErrorDiag] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const runIdRef = useRef(0);
  const handlingScanRef = useRef(false);

  useEffect(() => {
    return () => {
      runIdRef.current += 1;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (connectionError) {
      const parsed = splitLanErrorAndDiag(connectionError);
      setErrorMsg(parsed.message);
      setErrorDiag(parsed.diag);
      setStep('error');
    }
  }, [connectionError]);

  const handleDecodedOffer = useCallback(
    async (raw: string) => {
      if (handlingScanRef.current) return;
      handlingScanRef.current = true;

      const runId = ++runIdRef.current;
      setErrorMsg(null);
      setErrorDiag(null);
      setQrDataUrl('');
      setAnswerCode('');
      setStep('generating');

      const result = await onOfferScanned(raw);
      if (runIdRef.current !== runId) return;

      if (!result.ok) {
        handlingScanRef.current = false;
        const parsed = splitLanErrorAndDiag(result.error);
        setErrorMsg(parsed.message);
        setErrorDiag(parsed.diag);
        setStep('error');
        return;
      }

      setAnswerCode(result.answerCode);

      try {
        const dataUrl = await QRCode.toDataURL(result.answerCode, {
          errorCorrectionLevel: 'L',
          margin: 3,
          width: 280,
          color: {
            dark: '#0D0D0F',
            light: '#FFFFFF',
          },
        });
        if (runIdRef.current !== runId) return;
        if (!dataUrl || !dataUrl.startsWith('data:image/')) {
          throw new Error('empty-qr');
        }
        setQrDataUrl(dataUrl);
        setStep('show-answer');
      } catch {
        if (runIdRef.current !== runId) return;
        handlingScanRef.current = false;
        setErrorMsg('Could not render reply QR image. Use Copy reply below or try again.');
        setErrorDiag('Diag: friend | L:host:none | R:host:none | ice:none | sig:none | dc:none | qr-fail');
        setStep('error');
      }
    },
    [onOfferScanned]
  );

  const handleTryAgain = () => {
    runIdRef.current += 1;
    handlingScanRef.current = false;
    setErrorMsg(null);
    setErrorDiag(null);
    setAnswerCode('');
    setQrDataUrl('');
    setCopied(false);
    onResetAttempt();
    setStep('scan');
  };

  const handleCopyReply = async () => {
    if (!answerCode) return;
    let ok = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(answerCode);
        ok = true;
      } catch {
        ok = copyFallback(answerCode);
      }
    } else {
      ok = copyFallback(answerCode);
    }

    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    }
  };

  if (step === 'scan') {
    return (
      <LanQrScanner
        title="Join Wi-Fi Room"
        hint="Scan the host's room QR code"
        acceptCode={isLanOfferCode}
        onDecoded={(raw) => void handleDecodedOffer(raw)}
        onCancel={onCancel}
        pastePlaceholder="Paste FL1:... room code"
      />
    );
  }

  return (
    <div className="safe-top safe-bottom safe-x flex min-h-[100dvh] w-full max-w-full flex-col overflow-x-hidden bg-[#FAFAFB] text-[#0D0D0F]">
      <header className="mx-auto flex w-full max-w-md min-w-0 items-center justify-between border-b border-[#E5E6EA] px-5 py-3.5">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1 pr-2 text-[13px] font-semibold text-[#5D6068] transition-colors hover:text-[#0D0D0F]"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" strokeWidth={1.85} />
          <span>Back</span>
        </button>
        <BrandLogo variant="header" className="text-[22px]" />
        <span className="w-[52px] shrink-0" aria-hidden="true" />
      </header>

      <main className="mx-auto flex w-full max-w-md min-w-0 flex-1 flex-col justify-center px-5 py-8 text-center">
        {step === 'generating' && (
          <div className="space-y-3">
            <p className="text-[16px] font-bold text-[#0D0D0F]">
              Creating reply QR...
            </p>
            <p className="text-[13px] text-[#5D6068]">
              Preparing local Wi-Fi link. Hold on a second.
            </p>
          </div>
        )}

        {step === 'show-answer' && (
          <div className="w-full min-w-0 space-y-5">
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
                Step 2 of 2
              </p>
              <h1 className="text-[20px] font-extrabold tracking-[-0.025em] text-[#0D0D0F]">
                Ask host to scan this QR
              </h1>
              <p className="mx-auto max-w-[300px] break-words text-[13px] leading-relaxed text-[#5D6068]">
                Once they scan it, you will drop straight into the lobby over Wi-Fi.
              </p>
            </div>

            <div className="border-t border-b border-[#E5E6EA] py-5">
              <img
                src={qrDataUrl}
                alt="Friend reply QR code"
                className="mx-auto block h-auto w-full max-w-[280px] bg-white"
              />
            </div>

            <div className="flex items-center justify-center gap-6">
              <button
                type="button"
                onClick={() => void handleCopyReply()}
                className="min-h-[40px] text-[13px] font-semibold text-[#0D0D0F] underline underline-offset-4 transition-colors hover:text-[#C81E2B]"
              >
                {copied ? 'Reply copied' : 'Copy reply'}
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="min-h-[40px] text-[13px] font-medium text-[#5D6068] underline underline-offset-4 transition-colors hover:text-[#0D0D0F]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {step === 'error' && (
          <div className="w-full min-w-0 space-y-6">
            <div className="space-y-2">
              <p
                className="w-full break-words text-[14px] font-medium leading-relaxed text-[#C81E2B]"
                role="alert"
              >
                {errorMsg ??
                  "Couldn't connect on Wi-Fi — make sure all phones are on the exact same Wi-Fi and router allows device-to-device connections."}
              </p>
              {errorDiag && (
                <p className="w-full break-all font-mono text-[10px] leading-snug text-[#8B8E96]">
                  {errorDiag}
                </p>
              )}
            </div>
            <div className="flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={handleTryAgain}
                className="h-12 w-full rounded-[6px] bg-[#0D0D0F] px-5 text-[14px] font-bold text-white transition-transform active:scale-[0.985]"
              >
                Try Again
              </button>
              {answerCode && (
                <button
                  type="button"
                  onClick={() => void handleCopyReply()}
                  className="min-h-[40px] text-[13px] font-semibold text-[#0D0D0F] underline underline-offset-4"
                >
                  {copied ? 'Reply copied' : 'Copy reply'}
                </button>
              )}
              <button
                type="button"
                onClick={onCancel}
                className="min-h-[40px] text-[13px] font-medium text-[#5D6068] underline underline-offset-4"
              >
                Back to Home
              </button>
            </div>
          </div>
        )}
      </main>

      <footer className="mx-auto w-full max-w-md min-w-0 break-words px-5 pb-5 pt-4 text-center text-[11px] tracking-[0.04em] text-[#8B8E96]">
        Designed and developed by Anurag jadoun
      </footer>
    </div>
  );
}
