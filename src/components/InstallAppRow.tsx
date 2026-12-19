import { Check, Smartphone } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { sound } from '../lib/sound';

interface InstallAppRowProps {
  variant?: 'home' | 'settings';
}

function copyTextFallback(text: string): boolean {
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
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

export function InstallAppRow({ variant = 'home' }: InstallAppRowProps) {
  const {
    isInstalled,
    isIOS,
    isInAppOrEmbedded,
    installedNote,
    triggerInstall,
    showGuide,
    setShowGuide,
  } = usePwaInstall();

  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  if (isInstalled) {
    return null;
  }

  const handleCopyLink = async () => {
    const url = window.location.href;
    let ok = false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(url);
        ok = true;
      } catch {
        ok = copyTextFallback(url);
      }
    } else {
      ok = copyTextFallback(url);
    }

    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2200);
    }
  };

  const guideText = isIOS
    ? "Tap Share, then 'Add to Home Screen'."
    : isInAppOrEmbedded
      ? "Open this site in Chrome, tap the 3-dot menu (⋮), then tap 'Install app' or 'Add to Home screen'."
      : "Tap the 3-dot menu (⋮) in your browser, then tap 'Install app' or 'Add to Home screen'.";

  const wrapperClass =
    variant === 'home'
      ? 'w-full min-w-0 max-w-full border-t border-[#E5E6EA] pt-4'
      : 'w-full min-w-0 max-w-full py-5';

  return (
    <div className={wrapperClass}>
      <div className="flex w-full min-w-0 items-center justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Smartphone
            className="h-4 w-4 shrink-0 text-[#0D0D0F]"
            strokeWidth={1.75}
          />
          <div className="min-w-0">
            <p className="text-[14px] font-semibold leading-tight text-[#0D0D0F]">
              Install app
            </p>
            <p className="mt-0.5 break-words text-[12px] leading-snug text-[#5D6068]">
              {installedNote ?? 'Play fullscreen from your home screen'}
            </p>
          </div>
        </div>

        {installedNote ? (
          <Check
            className="h-4 w-4 shrink-0 text-[#0D0D0F]"
            strokeWidth={2}
            aria-label="Installed"
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              sound.unlock();
              void triggerInstall();
            }}
            aria-expanded={showGuide}
            className="min-h-[36px] shrink-0 rounded-[4px] border border-[#0D0D0F] bg-transparent px-3 text-[12px] font-semibold tracking-[0.04em] text-[#0D0D0F] uppercase transition-colors hover:bg-[#0D0D0F] hover:text-white active:bg-[#0D0D0F] active:text-white"
          >
            Install
          </button>
        )}
      </div>

      {showGuide && !installedNote && (
        <div className="mt-3 w-full min-w-0 border-t border-[#E5E6EA] pt-3">
          <p className="w-full break-words text-[12px] leading-relaxed text-[#5D6068]">
            {guideText}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-5">
            <button
              type="button"
              onClick={() => void handleCopyLink()}
              className="min-h-[36px] text-[12px] font-semibold text-[#0D0D0F] underline underline-offset-4 transition-colors hover:text-[#C81E2B]"
            >
              {copied ? 'Link copied' : 'Copy link'}
            </button>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="min-h-[36px] text-[12px] font-medium text-[#5D6068] underline underline-offset-4 transition-colors hover:text-[#0D0D0F]"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
