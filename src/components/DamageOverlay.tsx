import { memo } from 'react';

interface DamageOverlayProps {
  hpPercent: number; // 0..100
  enabled: boolean;
  hitSplashSeq: number;
  hitSplashCorner: 0 | 1 | 2 | 3; // 0=TL, 1=TR, 2=BL, 3=BR
  impactBurstSeq: number; // on-target hit burst when YOU land a shot
}

const CORNER_SPLASH_STYLES: Record<0 | 1 | 2 | 3, string> = {
  0: 'radial-gradient(ellipse 52% 48% at 0% 0%, rgba(168,16,28,0.82) 0%, rgba(130,12,22,0.34) 48%, transparent 78%)',
  1: 'radial-gradient(ellipse 52% 48% at 100% 0%, rgba(168,16,28,0.82) 0%, rgba(130,12,22,0.34) 48%, transparent 78%)',
  2: 'radial-gradient(ellipse 54% 48% at 0% 100%, rgba(168,16,28,0.82) 0%, rgba(130,12,22,0.34) 48%, transparent 78%)',
  3: 'radial-gradient(ellipse 54% 48% at 100% 100%, rgba(168,16,28,0.82) 0%, rgba(130,12,22,0.34) 48%, transparent 78%)',
};

export const DamageOverlay = memo(function DamageOverlay({
  hpPercent,
  enabled,
  hitSplashSeq,
  hitSplashCorner,
  impactBurstSeq,
}: DamageOverlayProps) {
  if (!enabled) return null;

  // Determine progressive injury tier strictly around outer rim (center ~65-70% always clear)
  const clamped = Math.max(0, Math.min(100, hpPercent));
  let tier: 'healthy' | 'light' | 'heavy' | 'critical' = 'healthy';
  if (clamped <= 0) {
    tier = 'critical';
  } else if (clamped <= 15) {
    tier = 'critical';
  } else if (clamped <= 39) {
    tier = 'heavy';
  } else if (clamped <= 70) {
    tier = 'light';
  }

  const tierOpacity =
    tier === 'healthy'
      ? 0
      : tier === 'light'
        ? 0.28
        : tier === 'heavy'
          ? 0.44
          : 0.52;

  return (
    <>
      {/* Progressive Persistent Corner/Edge Injury Layer (z-10, strictly transparent, no filter/blend) */}
      {tier !== 'healthy' && (
        <div
          className={`pointer-events-none fixed inset-0 z-10 bg-transparent transition-opacity duration-500 ${
            tier === 'critical' ? 'animate-injury-pulse' : ''
          }`}
          style={{ opacity: tier === 'critical' ? undefined : tierOpacity }}
          aria-hidden="true"
        >
          {/* Feathered dark-crimson outer radial rim — wide transparent center */}
          <div
            className="absolute inset-0 bg-transparent"
            style={{
              background:
                tier === 'light'
                  ? 'radial-gradient(ellipse 76% 74% at 50% 50%, transparent 62%, rgba(128,12,22,0.35) 86%, rgba(92,8,14,0.75) 100%)'
                  : tier === 'heavy'
                    ? 'radial-gradient(ellipse 72% 70% at 50% 50%, transparent 56%, rgba(138,14,24,0.48) 82%, rgba(86,6,12,0.88) 100%)'
                    : 'radial-gradient(ellipse 68% 66% at 50% 50%, transparent 52%, rgba(148,14,24,0.58) 78%, rgba(78,5,10,0.95) 100%)',
            }}
          />

          {/* Organic Corner & Rim SVG Splatter Clusters (center kept completely clear) */}
          <svg
            viewBox="0 0 400 800"
            preserveAspectRatio="none"
            className="absolute inset-0 h-full w-full"
            fill="none"
          >
            <defs>
              <radialGradient id="splat-dark" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#9E111D" stopOpacity="0.95" />
                <stop offset="68%" stopColor="#6E0A13" stopOpacity="0.82" />
                <stop offset="100%" stopColor="#4A060C" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* Corner droplets (Light tier and above) */}
            <g fill="url(#splat-dark)">
              {/* Top-left corner cluster */}
              <path d="M-8 -8 L56 -8 C46 18 32 30 22 46 C12 34 4 62 -8 70 Z" />
              <circle cx="48" cy="34" r="5.5" />
              <circle cx="32" cy="58" r="3.5" />
              <circle cx="66" cy="18" r="3.2" />

              {/* Top-right corner cluster */}
              <path d="M408 -8 L342 -8 C354 16 368 28 378 48 C390 36 396 64 408 74 Z" />
              <circle cx="352" cy="36" r="5" />
              <circle cx="372" cy="60" r="3.2" />
              <circle cx="332" cy="16" r="3" />

              {/* Bottom-left corner cluster */}
              <path d="M-8 808 L62 808 C50 784 36 772 24 752 C14 764 4 736 -8 726 Z" />
              <circle cx="54" cy="762" r="5.5" />
              <circle cx="28" cy="738" r="3.8" />

              {/* Bottom-right corner cluster */}
              <path d="M408 808 L338 808 C352 782 366 768 378 748 C388 762 396 734 408 724 Z" />
              <circle cx="348" cy="760" r="5.2" />
              <circle cx="374" cy="736" r="3.5" />
            </g>

            {/* Mid-edge creep & side splatter clusters (Heavy & Critical tiers) */}
            {(tier === 'heavy' || tier === 'critical') && (
              <g fill="url(#splat-dark)">
                {/* Left rim creep */}
                <path d="M-6 180 C16 196 26 226 14 252 C28 274 18 308 -6 328 Z" />
                <circle cx="30" cy="222" r="4.8" />
                <circle cx="24" cy="264" r="3.6" />
                <circle cx="42" cy="192" r="2.8" />
                <path d="M-6 490 C18 506 24 538 12 568 C24 592 14 624 -6 644 Z" />
                <circle cx="28" cy="534" r="4.5" />
                <circle cx="22" cy="598" r="3.4" />

                {/* Right rim creep */}
                <path d="M406 210 C382 224 374 256 386 284 C372 308 384 338 406 356 Z" />
                <circle cx="370" cy="252" r="4.6" />
                <circle cx="378" cy="306" r="3.2" />
                <path d="M406 470 C382 486 372 518 386 548 C372 572 384 606 406 626 Z" />
                <circle cx="368" cy="516" r="5" />
                <circle cx="376" cy="574" r="3.5" />

                {/* Deeper corner tendrils */}
                <path d="M-4 82 C16 98 30 88 38 112 C20 116 12 128 -4 140 Z" />
                <path d="M404 78 C382 94 368 86 360 110 C378 116 388 128 404 142 Z" />
              </g>
            )}

            {/* Extra outer vein filaments (Critical tier only, still clear center) */}
            {tier === 'critical' && (
              <g stroke="#7A0B15" strokeWidth="2.2" strokeLinecap="round" strokeOpacity="0.72">
                <path d="M0 124 Q34 134 52 156" />
                <path d="M400 128 Q366 138 348 164" />
                <path d="M0 680 Q32 664 56 648" />
                <path d="M400 676 Q368 660 344 644" />
                <path d="M90 0 Q98 28 116 44" />
                <path d="M310 0 Q302 28 284 44" />
                <circle cx="58" cy="162" r="2.5" fill="#7A0B15" stroke="none" />
                <circle cx="342" cy="170" r="2.4" fill="#7A0B15" stroke="none" />
              </g>
            )}
          </svg>
        </div>
      )}

      {/* Instant Incoming Hit Splash (asymmetric random outer corner/side, ~400 ms, plain rgba) */}
      {hitSplashSeq > 0 && (
        <div
          key={`splash-${hitSplashSeq}`}
          className="animate-hit-splash pointer-events-none fixed inset-0 z-10 bg-transparent"
          style={{
            background: CORNER_SPLASH_STYLES[hitSplashCorner],
          }}
          aria-hidden="true"
        />
      )}

      {/* Localized On-Target Crimson Splatter Impact Burst (at center crosshair, no CSS filter) */}
      {impactBurstSeq > 0 && (
        <div
          key={`impact-${impactBurstSeq}`}
          className="animate-impact-burst pointer-events-none fixed top-1/2 left-1/2 z-10 h-24 w-24 bg-transparent"
          aria-hidden="true"
        >
          <div
            className="absolute inset-2 rounded-full bg-transparent"
            style={{
              background:
                'radial-gradient(circle, rgba(200,30,43,0.48) 0%, rgba(145,14,24,0.22) 48%, transparent 74%)',
            }}
          />
          <svg viewBox="0 0 96 96" className="h-full w-full" fill="none">
            <g fill="#C81E2B" fillOpacity="0.95">
              <circle cx="24" cy="26" r="2.8" />
              <circle cx="72" cy="24" r="2.4" />
              <circle cx="76" cy="64" r="3" />
              <circle cx="20" cy="66" r="2.5" />
              <circle cx="48" cy="14" r="2.2" />
              <circle cx="46" cy="82" r="2.1" />
              <path d="M29 31 L18 19 L22 28 Z" />
              <path d="M67 30 L80 18 L70 25 Z" />
              <path d="M68 66 L81 78 L72 62 Z" />
              <path d="M28 65 L16 79 L24 61 Z" />
            </g>
            {/* Sharp crimson/white tactical X hitmarker */}
            <path
              d="M34 34 L42 42 M62 34 L54 42 M34 62 L42 54 M62 62 L54 54"
              stroke="#FFFFFF"
              strokeWidth="4.2"
              strokeLinecap="square"
              strokeOpacity="0.9"
            />
            <path
              d="M34 34 L42 42 M62 34 L54 42 M34 62 L42 54 M62 62 L54 54"
              stroke="#C81E2B"
              strokeWidth="2.4"
              strokeLinecap="square"
            />
          </svg>
        </div>
      )}
    </>
  );
});
