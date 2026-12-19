import { forwardRef, memo, useImperativeHandle, useRef } from 'react';
import type { WeaponId } from '../types';

export interface TacticalPistolHandle {
  triggerShot: () => void;
}

interface TacticalPistolProps {
  weapon?: WeaponId;
}

export const TacticalPistol = memo(
  forwardRef<TacticalPistolHandle, TacticalPistolProps>(function TacticalPistol(
    { weapon = 'pistol' },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const slideRef = useRef<SVGGElement | null>(null);
    const flashWrapRef = useRef<HTMLDivElement | null>(null);
    const flashRotRef = useRef<HTMLDivElement | null>(null);
    const flashAnimRef = useRef<HTMLDivElement | null>(null);
    const smoke1Ref = useRef<HTMLDivElement | null>(null);
    const smoke2Ref = useRef<HTMLDivElement | null>(null);
    const smoke3Ref = useRef<HTMLDivElement | null>(null);
    const ember1Ref = useRef<HTMLSpanElement | null>(null);
    const ember2Ref = useRef<HTMLSpanElement | null>(null);
    const ember3Ref = useRef<HTMLSpanElement | null>(null);
    const shellRef = useRef<HTMLDivElement | null>(null);
    const rimRef = useRef<SVGPathElement | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        triggerShot() {
          const container = containerRef.current;
          if (!container) return;

          const rotation = (Math.random() - 0.5) * 50; // ±25 deg
          const scaleBase =
            weapon === 'shotgun' ? 1.25 : weapon === 'sniper' ? 1.15 : weapon === 'smg' ? 0.8 : 0.9;
          const scale = scaleBase + Math.random() * 0.32;
          if (flashRotRef.current) {
            flashRotRef.current.style.transform = `rotate(${rotation}deg) scale(${scale})`;
          }

          container.classList.remove('animate-gun-recoil');
          slideRef.current?.classList.remove('animate-slide-blowback');
          flashAnimRef.current?.classList.remove('animate-muzzle-flash');
          smoke1Ref.current?.classList.remove('animate-smoke-1');
          smoke2Ref.current?.classList.remove('animate-smoke-2');
          smoke3Ref.current?.classList.remove('animate-smoke-3');
          ember1Ref.current?.classList.remove('animate-ember-left');
          ember2Ref.current?.classList.remove('animate-ember-right');
          ember3Ref.current?.classList.remove('animate-ember-up');
          shellRef.current?.classList.remove('animate-shell-eject');
          rimRef.current?.classList.remove('animate-slide-rim');

          void container.offsetWidth;

          container.classList.add('animate-gun-recoil');
          slideRef.current?.classList.add('animate-slide-blowback');
          flashAnimRef.current?.classList.add('animate-muzzle-flash');
          smoke1Ref.current?.classList.add('animate-smoke-1');
          smoke2Ref.current?.classList.add('animate-smoke-2');
          smoke3Ref.current?.classList.add('animate-smoke-3');
          ember1Ref.current?.classList.add('animate-ember-left');
          ember2Ref.current?.classList.add('animate-ember-right');
          ember3Ref.current?.classList.add('animate-ember-up');
          shellRef.current?.classList.add('animate-shell-eject');
          rimRef.current?.classList.add('animate-slide-rim');
        },
      }),
      [weapon]
    );

    const flashTopClass =
      weapon === 'sniper'
        ? '-top-[56px] landscape-short:-top-[42px]'
        : weapon === 'shotgun'
          ? '-top-[48px] landscape-short:-top-[36px]'
          : '-top-[42px] landscape-short:-top-[32px]';

    const sizeClass =
      weapon === 'sniper'
        ? 'h-[148px] w-[144px] sm:h-[164px] sm:w-[158px] landscape-short:h-[106px] landscape-short:w-[104px]'
        : weapon === 'shotgun'
          ? 'h-[138px] w-[154px] sm:h-[154px] sm:w-[168px] landscape-short:h-[98px] landscape-short:w-[112px]'
          : 'h-[132px] w-[144px] sm:h-[146px] sm:w-[158px] landscape-short:h-[94px] landscape-short:w-[104px]';

    return (
      <div className="pointer-events-none fixed bottom-0 left-1/2 z-10 flex -translate-x-1/2 flex-col items-center">
        <div ref={containerRef} className={`relative ${sizeClass}`}>
          {/* Wispy Smoke Puffs rising from muzzle */}
          <div className="pointer-events-none absolute -top-4 left-1/2 h-16 w-20 -translate-x-1/2">
            <div
              ref={smoke1Ref}
              className="absolute top-4 left-5 h-7 w-7 rounded-full opacity-0 blur-[5px]"
              style={{
                background:
                  'radial-gradient(circle, rgba(242,243,245,0.68) 0%, rgba(160,164,172,0.28) 55%, transparent 100%)',
              }}
            />
            <div
              ref={smoke2Ref}
              className="absolute top-3 right-4 h-8 w-8 rounded-full opacity-0 blur-[6px]"
              style={{
                background:
                  'radial-gradient(circle, rgba(235,236,240,0.6) 0%, rgba(145,150,160,0.24) 55%, transparent 100%)',
              }}
            />
            <div
              ref={smoke3Ref}
              className="absolute top-2 left-7 h-6 w-6 rounded-full opacity-0 blur-[5px]"
              style={{
                background:
                  'radial-gradient(circle, rgba(228,230,235,0.52) 0%, rgba(130,136,146,0.2) 60%, transparent 100%)',
              }}
            />
          </div>

          {/* Multi-Layer Muzzle Fire */}
          <div
            ref={flashWrapRef}
            className={`pointer-events-none absolute ${flashTopClass} left-1/2 h-[88px] w-[96px] -translate-x-1/2 mix-blend-screen landscape-short:h-[64px] landscape-short:w-[70px]`}
          >
            <div ref={flashRotRef} className="h-full w-full">
              <div ref={flashAnimRef} className="relative h-full w-full opacity-0">
                <div
                  className="absolute inset-0 rounded-full"
                  style={{
                    background:
                      'radial-gradient(circle, rgba(255,198,66,0.75) 0%, rgba(232,69,17,0.42) 45%, transparent 72%)',
                  }}
                />
                <svg
                  viewBox="0 0 100 100"
                  className="absolute inset-0 h-full w-full"
                  fill="none"
                  aria-hidden="true"
                >
                  <defs>
                    <radialGradient id="mz-outer" cx="50%" cy="55%" r="48%">
                      <stop offset="0%" stopColor="#FFF2B2" />
                      <stop offset="48%" stopColor="#FFB703" />
                      <stop offset="86%" stopColor="#E84511" />
                      <stop offset="100%" stopColor="#E84511" stopOpacity="0" />
                    </radialGradient>
                    <radialGradient id="mz-core" cx="50%" cy="58%" r="40%">
                      <stop offset="0%" stopColor="#FFFFFF" />
                      <stop offset="60%" stopColor="#FFF6CC" />
                      <stop offset="100%" stopColor="#FFD166" stopOpacity="0" />
                    </radialGradient>
                  </defs>
                  <path
                    d="M50 4 L56 34 L79 14 L63 40 L94 42 L64 54 L84 74 L58 62 L52 88 L46 62 L18 76 L37 54 L7 43 L38 40 L20 15 L44 34 Z"
                    fill="url(#mz-outer)"
                  />
                  <path
                    d="M50 24 L54 44 L67 34 L57 48 L72 52 L56 56 L62 68 L50 60 L38 68 L44 56 L28 52 L43 48 L33 34 L46 44 Z"
                    fill="url(#mz-core)"
                  />
                </svg>
              </div>
            </div>
          </div>

          {/* Glowing Ember Sparks */}
          <div className="pointer-events-none absolute -top-2 left-1/2 h-4 w-4 -translate-x-1/2">
            <span
              ref={ember1Ref}
              className="absolute top-0 left-0 h-[3px] w-[7px] -rotate-25 rounded-full bg-[#FFE082] opacity-0 shadow-[0_0_6px_#FF7A00]"
            />
            <span
              ref={ember2Ref}
              className="absolute top-0 right-0 h-[3px] w-[7px] rotate-25 rounded-full bg-[#FFE082] opacity-0 shadow-[0_0_6px_#FF7A00]"
            />
            <span
              ref={ember3Ref}
              className="absolute -top-1 left-1.5 h-[6px] w-[2.5px] rotate-12 rounded-full bg-[#FFF5CC] opacity-0 shadow-[0_0_6px_#FFB703]"
            />
          </div>

          {/* Brass Shell Casing Ejection */}
          <div
            ref={shellRef}
            className="pointer-events-none absolute top-[28px] left-[86px] z-20 opacity-0 landscape-short:top-[20px] landscape-short:left-[62px]"
            aria-hidden="true"
          >
            <div
              className={`h-[6px] ${
                weapon === 'shotgun'
                  ? 'w-[16px] border-[#6E1118]/80 bg-gradient-to-b from-[#C81E2B] via-[#A81622] to-[#D8A83B]'
                  : 'w-[13px] border-[#9E741B]/70 bg-gradient-to-b from-[#FFE68C] via-[#D8A83B] to-[#8F6818]'
              } rounded-[2px] border shadow-[0_1px_4px_rgba(0,0,0,0.45)]`}
            />
          </div>

          {/* Distinct Rear-Angled Weapon SVG Silhouette */}
          <svg
            viewBox="0 0 160 148"
            className="h-full w-full drop-shadow-[0_10px_24px_rgba(0,0,0,0.58)]"
            fill="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id="fp-frame-body" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#121316" />
                <stop offset="28%" stopColor="#26282E" />
                <stop offset="62%" stopColor="#1B1D22" />
                <stop offset="100%" stopColor="#0E0F12" />
              </linearGradient>
              <linearGradient id="fp-grip-tex" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#24262C" />
                <stop offset="100%" stopColor="#101114" />
              </linearGradient>
              <linearGradient id="fp-slide-side" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#1A1C21" />
                <stop offset="22%" stopColor="#3B3F48" />
                <stop offset="50%" stopColor="#2D3038" />
                <stop offset="82%" stopColor="#464B55" />
                <stop offset="100%" stopColor="#17181C" />
              </linearGradient>
              <linearGradient id="fp-slide-top" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#5D626E" />
                <stop offset="42%" stopColor="#3C404A" />
                <stop offset="100%" stopColor="#24262C" />
              </linearGradient>
              <linearGradient id="fp-rear-plate" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#333740" />
                <stop offset="100%" stopColor="#15161A" />
              </linearGradient>
              <linearGradient id="fp-rim-fire" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop offset="0%" stopColor="#FF9E2C" stopOpacity="0.95" />
                <stop offset="55%" stopColor="#FF6B1A" stopOpacity="0.45" />
                <stop offset="100%" stopColor="#FF6B1A" stopOpacity="0" />
              </linearGradient>
            </defs>

            {/* Lower Frame & Grip */}
            <g id="pistol-lower-frame">
              <path
                d={
                  weapon === 'shotgun'
                    ? 'M42 148 L50 82 C51 75 58 70 66 70 L94 70 C102 70 109 75 110 82 L118 148 Z'
                    : weapon === 'smg'
                      ? 'M48 148 L54 78 C55 72 60 68 66 68 L94 68 C100 68 105 72 106 78 L112 148 Z'
                      : 'M50 148 L56 80 C57 74 62 70 68 70 L92 70 C98 70 103 74 104 80 L110 148 Z'
                }
                fill="url(#fp-frame-body)"
              />
              <path
                d="M59 148 L63 92 C63.5 87 67.5 84 72 84 L88 84 C92.5 84 96.5 87 97 92 L101 148 Z"
                fill="url(#fp-grip-tex)"
                stroke="#0B0C0E"
                strokeWidth="1.2"
              />
              <g stroke="#343740" strokeWidth="1.3" strokeOpacity="0.72">
                <line x1="65" y1="98" x2="95" y2="98" />
                <line x1="64" y1="106" x2="96" y2="106" />
                <line x1="63" y1="114" x2="97" y2="114" />
                <line x1="62" y1="122" x2="98" y2="122" />
                <line x1="61" y1="130" x2="99" y2="130" />
                <line x1="60" y1="138" x2="100" y2="138" />
              </g>
              <path d="M54 78 L106 78 L101 86 L59 86 Z" fill="#191B20" />
            </g>

            {/* Upper Blowback Slide / Receiver */}
            <g id="pistol-upper-slide" ref={slideRef}>
              {weapon === 'pistol' && (
                <>
                  <rect x="73.5" y="7" width="13" height="10" rx="2.5" fill="#1D1F24" stroke="#484C57" strokeWidth="0.9" />
                  <ellipse cx="80" cy="8.5" rx="4.2" ry="1.8" fill="#070709" />
                  <path d="M61 16 L99 16 L106 78 L54 78 Z" fill="url(#fp-slide-side)" />
                  <path d="M65 16 L95 16 L99 66 L61 66 Z" fill="url(#fp-slide-top)" />
                  <path d="M65 16 L61 66 M95 16 L99 66" stroke="#8B91A0" strokeWidth="1" strokeOpacity="0.58" />
                  <line x1="65" y1="16.5" x2="95" y2="16.5" stroke="#A4AAB8" strokeWidth="1.2" strokeOpacity="0.7" />
                  <path d="M84 26 L98.5 26 L100.5 42 L85.5 42 Z" fill="#0A0B0D" stroke="#2A2D34" strokeWidth="1" />
                  <path d="M85.5 27.5 L94.5 27.5 L96 40.5 L87 40.5 Z" fill="#2C3038" opacity="0.92" />
                  <g stroke="#111216" strokeWidth="1.7" strokeOpacity="0.88">
                    <line x1="59.5" y1="53" x2="64.5" y2="50" />
                    <line x1="58.7" y1="58.5" x2="63.7" y2="55.5" />
                    <line x1="57.9" y1="64" x2="62.9" y2="61" />
                    <line x1="100.5" y1="53" x2="95.5" y2="50" />
                    <line x1="101.3" y1="58.5" x2="96.3" y2="55.5" />
                    <line x1="102.1" y1="64" x2="97.1" y2="61" />
                  </g>
                  <path d="M54 66 L106 66 L106 79 L54 79 Z" fill="url(#fp-rear-plate)" stroke="#0C0D10" strokeWidth="1.1" />
                  <rect x="77.2" y="13.5" width="5.6" height="4.8" rx="1" fill="#131418" />
                  <circle cx="80" cy="15.8" r="1.5" fill="#C81E2B" />
                  <path d="M64.5 60.5 L75 60.5 L75 66.5 L64.5 66.5 Z M85 60.5 L95.5 60.5 L95.5 66.5 L85 66.5 Z" fill="#131418" stroke="#454A55" strokeWidth="0.7" />
                  <circle cx="69.8" cy="63.5" r="1.45" fill="#E8EBEF" />
                  <circle cx="90.2" cy="63.5" r="1.45" fill="#E8EBEF" />
                </>
              )}

              {weapon === 'smg' && (
                <>
                  {/* Compact boxy SMG receiver + top Picatinny rail + stubby suppressor tip */}
                  <rect x="71" y="10" width="18" height="12" rx="3" fill="#17181C" stroke="#484C57" strokeWidth="0.9" />
                  <ellipse cx="80" cy="11.5" rx="5.5" ry="2.2" fill="#070709" />
                  <path d="M55 20 L105 20 L110 78 L50 78 Z" fill="url(#fp-slide-side)" />
                  <path d="M61 20 L99 20 L102 68 L58 68 Z" fill="url(#fp-slide-top)" />
                  {/* Top tactical Picatinny rail ribs */}
                  <g fill="#121316" opacity="0.82">
                    <rect x="69" y="24" width="22" height="3.2" rx="0.5" />
                    <rect x="68" y="31" width="24" height="3.2" rx="0.5" />
                    <rect x="67" y="38" width="26" height="3.2" rx="0.5" />
                    <rect x="66" y="45" width="28" height="3.2" rx="0.5" />
                  </g>
                  {/* Side charging handle knob */}
                  <rect x="44" y="42" width="11" height="5" rx="1.5" fill="#2A2D34" stroke="#5A606D" strokeWidth="0.8" />
                  {/* Compact red-dot sight frame */}
                  <path d="M64 56 L96 56 L98 68 L62 68 Z" fill="#121316" stroke="#5D626E" strokeWidth="1.2" />
                  <circle cx="80" cy="61.5" r="2" fill="#C81E2B" />
                  <path d="M50 68 L110 68 L110 80 L50 80 Z" fill="url(#fp-rear-plate)" stroke="#0C0D10" strokeWidth="1.1" />
                </>
              )}

              {weapon === 'shotgun' && (
                <>
                  {/* Wide heavy twin-tube Shotgun barrel & ribbed receiver */}
                  <rect x="64" y="8" width="32" height="14" rx="4" fill="#1B1D22" stroke="#525763" strokeWidth="1.1" />
                  <ellipse cx="80" cy="10.5" rx="11" ry="3.2" fill="#070709" />
                  <path d="M52 18 L108 18 L115 80 L45 80 Z" fill="url(#fp-slide-side)" />
                  <path d="M58 18 L102 18 L106 68 L54 68 Z" fill="url(#fp-slide-top)" />
                  {/* Vent rib along center barrel */}
                  <rect x="74" y="18" width="12" height="46" rx="1" fill="#1F2127" stroke="#626875" strokeWidth="0.9" />
                  <circle cx="80" cy="20" r="2.2" fill="#C81E2B" />
                  {/* Heavy heat-shield vents */}
                  <g stroke="#0F1013" strokeWidth="2.2">
                    <line x1="60" y1="30" x2="72" y2="30" />
                    <line x1="88" y1="30" x2="100" y2="30" />
                    <line x1="59" y1="38" x2="72" y2="38" />
                    <line x1="88" y1="38" x2="101" y2="38" />
                    <line x1="58" y1="46" x2="72" y2="46" />
                    <line x1="88" y1="46" x2="102" y2="46" />
                  </g>
                  <path d="M45 68 L115 68 L115 82 L45 82 Z" fill="url(#fp-rear-plate)" stroke="#0C0D10" strokeWidth="1.2" />
                </>
              )}

              {weapon === 'sniper' && (
                <>
                  {/* Slim extended Sniper barrel + muzzle brake */}
                  <rect x="75.5" y="1" width="9" height="24" rx="1.5" fill="#191B20" stroke="#5D626E" strokeWidth="0.9" />
                  <rect x="72.5" y="1" width="15" height="6" rx="1" fill="#2A2D34" stroke="#6A707E" strokeWidth="0.8" />
                  <path d="M68 24 L92 24 L100 78 L60 78 Z" fill="url(#fp-slide-side)" />
                  <path d="M71 24 L89 24 L93 66 L67 66 Z" fill="url(#fp-slide-top)" />
                  {/* Elevated cylindrical sniper optic scope */}
                  <rect x="64" y="34" width="32" height="28" rx="14" fill="#131418" stroke="#6A707E" strokeWidth="1.2" />
                  <circle cx="80" cy="48" r="9.5" fill="#090B0E" stroke="#3F4450" strokeWidth="1" />
                  <line x1="72" y1="48" x2="88" y2="48" stroke="#C81E2B" strokeWidth="0.9" strokeOpacity="0.85" />
                  <line x1="80" y1="40" x2="80" y2="56" stroke="#C81E2B" strokeWidth="0.9" strokeOpacity="0.85" />
                  {/* Right-side bolt handle */}
                  <line x1="96" y1="62" x2="112" y2="66" stroke="#464B55" strokeWidth="3.2" strokeLinecap="round" />
                  <circle cx="113" cy="66.5" r="3.2" fill="#22242A" stroke="#6A707E" strokeWidth="0.9" />
                  <path d="M60 68 L100 68 L100 80 L60 80 Z" fill="url(#fp-rear-plate)" stroke="#0C0D10" strokeWidth="1.1" />
                </>
              )}

              {/* Warm orange rim-light flash illuminating top plane on shot */}
              <path
                ref={rimRef}
                d="M63 16 L97 16 L101 58 L59 58 Z"
                fill="url(#fp-rim-fire)"
                className="opacity-0"
              />
            </g>
          </svg>
        </div>
      </div>
    );
  })
);
