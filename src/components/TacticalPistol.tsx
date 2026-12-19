import { forwardRef, memo, useImperativeHandle, useRef } from 'react';

export interface TacticalPistolHandle {
  triggerShot: () => void;
}

export const TacticalPistol = memo(
  forwardRef<TacticalPistolHandle>(function TacticalPistol(_props, ref) {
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
          const scale = 0.85 + Math.random() * 0.4; // 0.85x–1.25x
          if (flashRotRef.current) {
            flashRotRef.current.style.transform = `rotate(${rotation}deg) scale(${scale})`;
          }

          // Remove active animation classes synchronously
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

          // Single forced reflow to restart all weapon animations on the exact same tick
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
      []
    );

    return (
      <div className="pointer-events-none fixed bottom-0 left-1/2 z-10 flex -translate-x-1/2 flex-col items-center">
        {/* Entire weapon container kicks sharply back/down + subtle tilt */}
        <div
          ref={containerRef}
          className="relative h-[132px] w-[144px] sm:h-[146px] sm:w-[158px] landscape-short:h-[94px] landscape-short:w-[104px]"
        >
          {/* Wispy Smoke Puffs rising from muzzle (350–550 ms) */}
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

          {/* Multi-Layer Muzzle Fire (80–115 ms) using mix-blend-screen */}
          <div
            ref={flashWrapRef}
            className="pointer-events-none absolute -top-[42px] left-1/2 h-[88px] w-[96px] -translate-x-1/2 mix-blend-screen landscape-short:-top-[32px] landscape-short:h-[64px] landscape-short:w-[70px]"
          >
            <div ref={flashRotRef} className="h-full w-full">
              <div ref={flashAnimRef} className="relative h-full w-full opacity-0">
                {/* Ambient warm glow halo */}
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

                  {/* Organic jagged star-shaped outer flame spikes */}
                  <path
                    d="M50 4 L56 34 L79 14 L63 40 L94 42 L64 54 L84 74 L58 62 L52 88 L46 62 L18 76 L37 54 L7 43 L38 40 L20 15 L44 34 Z"
                    fill="url(#mz-outer)"
                  />
                  {/* Intense white-hot inner core */}
                  <path
                    d="M50 24 L54 44 L67 34 L57 48 L72 52 L56 56 L62 68 L50 60 L38 68 L44 56 L28 52 L43 48 L33 34 L46 44 Z"
                    fill="url(#mz-core)"
                  />
                </svg>
              </div>
            </div>
          </div>

          {/* Glowing Ember Sparks streaking outward from barrel sides */}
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

          {/* Brass Shell Casing Ejection out of right-side ejection port (380 ms) */}
          <div
            ref={shellRef}
            className="pointer-events-none absolute top-[28px] left-[86px] z-20 opacity-0 landscape-short:top-[20px] landscape-short:left-[62px]"
            aria-hidden="true"
          >
            <div className="h-[6px] w-[13px] rounded-[2px] border border-[#9E741B]/70 bg-gradient-to-b from-[#FFE68C] via-[#D8A83B] to-[#8F6818] shadow-[0_1px_4px_rgba(0,0,0,0.45)]" />
          </div>

          {/* Detailed Rear-Angled Tactical Pistol SVG */}
          <svg
            viewBox="0 0 160 148"
            className="h-full w-full drop-shadow-[0_10px_24px_rgba(0,0,0,0.58)]"
            fill="none"
            aria-hidden="true"
          >
            <defs>
              {/* Gunmetal & Charcoal Metallic Gradients */}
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

            {/* LAYER 1: Lower Frame & Grip (stays anchored with main recoil) */}
            <g id="pistol-lower-frame">
              {/* Subtle grip shoulder silhouette */}
              <path
                d="M50 148 L56 80 C57 74 62 70 68 70 L92 70 C98 70 103 74 104 80 L110 148 Z"
                fill="url(#fp-frame-body)"
              />
              {/* Textured inner backstrap grip panel */}
              <path
                d="M59 148 L63 92 C63.5 87 67.5 84 72 84 L88 84 C92.5 84 96.5 87 97 92 L101 148 Z"
                fill="url(#fp-grip-tex)"
                stroke="#0B0C0E"
                strokeWidth="1.2"
              />
              {/* Crisp rear grip stippling / checkering ribs */}
              <g stroke="#343740" strokeWidth="1.3" strokeOpacity="0.72">
                <line x1="65" y1="98" x2="95" y2="98" />
                <line x1="64" y1="106" x2="96" y2="106" />
                <line x1="63" y1="114" x2="97" y2="114" />
                <line x1="62" y1="122" x2="98" y2="122" />
                <line x1="61" y1="130" x2="99" y2="130" />
                <line x1="60" y1="138" x2="100" y2="138" />
              </g>
              {/* Beavertail tang & recoil recess */}
              <path
                d="M54 78 L106 78 L101 86 L59 86 Z"
                fill="#191B20"
              />
              {/* Subtle edge specular highlight on lower frame */}
              <path
                d="M56.5 82 L51.5 148"
                stroke="#525763"
                strokeWidth="1.1"
                strokeOpacity="0.45"
              />
              <path
                d="M103.5 82 L108.5 148"
                stroke="#525763"
                strokeWidth="1.1"
                strokeOpacity="0.45"
              />
              {/* Dust cover rails peeking forward under slide */}
              <path
                d="M62 28 L98 28 L102 44 L58 44 Z"
                fill="#141519"
              />
            </g>

            {/* LAYER 2: Upper Blowback Slide (snaps backward independently ~12px) */}
            <g id="pistol-upper-slide" ref={slideRef}>
              {/* Barrel tip peeking slightly above front of slide */}
              <rect
                x="73.5"
                y="7"
                width="13"
                height="10"
                rx="2.5"
                fill="#1D1F24"
                stroke="#484C57"
                strokeWidth="0.9"
              />
              <ellipse cx="80" cy="8.5" rx="4.2" ry="1.8" fill="#070709" />

              {/* Slide side walls tapering forward in perspective */}
              <path
                d="M61 16 L99 16 L106 78 L54 78 Z"
                fill="url(#fp-slide-side)"
              />

              {/* Top slide flat bevel plane */}
              <path
                d="M65 16 L95 16 L99 66 L61 66 Z"
                fill="url(#fp-slide-top)"
              />

              {/* Crisp bevel highlight lines along top edges */}
              <path
                d="M65 16 L61 66 M95 16 L99 66"
                stroke="#8B91A0"
                strokeWidth="1"
                strokeOpacity="0.58"
              />
              <line
                x1="65"
                y1="16.5"
                x2="95"
                y2="16.5"
                stroke="#A4AAB8"
                strokeWidth="1.2"
                strokeOpacity="0.7"
              />

              {/* Recessed Right-Side Ejection Port Cutout */}
              <path
                d="M84 26 L98.5 26 L100.5 42 L85.5 42 Z"
                fill="#0A0B0D"
                stroke="#2A2D34"
                strokeWidth="1"
              />
              {/* Metallic barrel hood visible inside ejection port */}
              <path
                d="M85.5 27.5 L94.5 27.5 L96 40.5 L87 40.5 Z"
                fill="#2C3038"
                opacity="0.92"
              />
              <line
                x1="87"
                y1="28"
                x2="88.5"
                y2="40"
                stroke="#6E7482"
                strokeWidth="0.9"
                strokeOpacity="0.7"
              />

              {/* Angled Rear Slide Serrations (Left & Right) */}
              <g stroke="#111216" strokeWidth="1.7" strokeOpacity="0.88">
                <line x1="59.5" y1="53" x2="64.5" y2="50" />
                <line x1="58.7" y1="58.5" x2="63.7" y2="55.5" />
                <line x1="57.9" y1="64" x2="62.9" y2="61" />
                <line x1="57.1" y1="69.5" x2="62.1" y2="66.5" />

                <line x1="100.5" y1="53" x2="95.5" y2="50" />
                <line x1="101.3" y1="58.5" x2="96.3" y2="55.5" />
                <line x1="102.1" y1="64" x2="97.1" y2="61" />
                <line x1="102.9" y1="69.5" x2="97.9" y2="66.5" />
              </g>

              {/* Rear Slide Backplate */}
              <path
                d="M54 66 L106 66 L106 79 L54 79 Z"
                fill="url(#fp-rear-plate)"
                stroke="#0C0D10"
                strokeWidth="1.1"
              />
              <rect
                x="71"
                y="70"
                width="18"
                height="6"
                rx="1.2"
                fill="#1E2026"
                stroke="#3B3F49"
                strokeWidth="0.8"
              />

              {/* Front Iron Sight Blade + Glowing Alignment Dot */}
              <rect x="77.2" y="13.5" width="5.6" height="4.8" rx="1" fill="#131418" />
              <circle cx="80" cy="15.8" r="1.5" fill="#C81E2B" />

              {/* Rear Iron Sight Notch + Alignment Dots */}
              <path
                d="M64.5 60.5 L75 60.5 L75 66.5 L64.5 66.5 Z M85 60.5 L95.5 60.5 L95.5 66.5 L85 66.5 Z"
                fill="#131418"
                stroke="#454A55"
                strokeWidth="0.7"
              />
              <circle cx="69.8" cy="63.5" r="1.45" fill="#E8EBEF" />
              <circle cx="90.2" cy="63.5" r="1.45" fill="#E8EBEF" />

              {/* Brief warm orange rim-light flash illuminating slide top on shot */}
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
