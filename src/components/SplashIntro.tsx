import { useEffect } from 'react';
import { BrandLogo } from './BrandLogo';

interface SplashIntroProps {
  onDone: () => void;
}

export function SplashIntro({ onDone }: SplashIntroProps) {
  useEffect(() => {
    const timer = window.setTimeout(onDone, 2500);
    return () => window.clearTimeout(timer);
  }, [onDone]);

  return (
    <div
      className="fixed inset-0 z-50 flex w-full max-w-full flex-col items-center justify-center overflow-x-hidden bg-[#FAFAFB] px-5 select-none"
      onClick={onDone}
      role="button"
      tabIndex={0}
      aria-label="Skip intro"
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onDone();
      }}
    >
      <div className="relative flex h-44 w-44 max-w-full items-center justify-center">
        {/* Animated minimalist crosshair lock */}
        <svg
          className="animate-splash-ring absolute inset-0 h-full w-full"
          viewBox="0 0 180 180"
          fill="none"
          aria-hidden="true"
        >
          <circle
            cx="90"
            cy="90"
            r="64"
            stroke="#0D0D0F"
            strokeOpacity="0.14"
            strokeWidth="1.25"
          />
          <path
            d="M90 12V30M90 150V168M12 90H30M150 90H168"
            stroke="#0D0D0F"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
          <path
            d="M42 56V42H56M124 42H138V56M138 124V138H124M56 138H42V124"
            stroke="#C81E2B"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>

        <div className="animate-splash-word flex max-w-full items-center justify-center px-2">
          <BrandLogo variant="splash" />
        </div>
      </div>

      <p className="animate-splash-tick mt-6 text-[13px] font-medium tracking-[0.04em] text-[#5D6068]">
        Point. Shoot. Tag.
      </p>
    </div>
  );
}
