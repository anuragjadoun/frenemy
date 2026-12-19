import { ArrowRight, Crosshair, QrCode, Settings } from 'lucide-react';
import { useEffect } from 'react';
import { sound } from '../lib/sound';
import { BrandLogo } from './BrandLogo';
import { InstallAppRow } from './InstallAppRow';

interface HomeScreenProps {
  nickname: string;
  onNicknameChange: (value: string) => void;
  onCreateRoom: () => void;
  onJoinWifiRoom: () => void;
  onPracticeMode: () => void;
  onOpenSettings: () => void;
  errorMessage: string | null;
}

export function HomeScreen({
  nickname,
  onNicknameChange,
  onCreateRoom,
  onJoinWifiRoom,
  onPracticeMode,
  onOpenSettings,
  errorMessage,
}: HomeScreenProps) {
  const cleanName = nickname.trim();

  useEffect(() => {
    const unlock = () => sound.unlock();
    window.addEventListener('pointerdown', unlock, { once: true, passive: true });
    window.addEventListener('touchstart', unlock, { once: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
    };
  }, []);

  return (
    <div className="safe-top safe-bottom safe-x flex min-h-[100dvh] w-full max-w-full flex-col overflow-x-hidden bg-[#FAFAFB] text-[#0D0D0F]">
      {/* Seamless Header aligned identically with main content */}
      <header className="mx-auto flex w-full max-w-md min-w-0 items-center justify-between border-b border-[#E5E6EA] px-5 py-4">
        <BrandLogo variant="header" />
        <button
          type="button"
          onClick={() => {
            sound.unlock();
            onOpenSettings();
          }}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[4px] text-[#5D6068] transition-colors hover:text-[#0D0D0F]"
          aria-label="Open settings"
        >
          <Settings className="h-[19px] w-[19px]" strokeWidth={1.75} />
        </button>
      </header>

      {/* Main Content — Zero cards, laid directly on canvas */}
      <main className="mx-auto flex w-full max-w-md min-w-0 flex-1 flex-col justify-center px-5 py-8">
        <div className="w-full min-w-0 max-w-full space-y-9">
          {/* Editorial Lead */}
          <div className="w-full min-w-0 max-w-full">
            <h1 className="w-full break-words text-[2rem] font-extrabold leading-[1.08] tracking-[-0.035em] text-[#0D0D0F] [text-wrap:balance] sm:text-[2.35rem]">
              Laser tag with your phone camera.
            </h1>
            <p className="mt-3 w-full break-words text-[15px] leading-relaxed text-[#5D6068]">
              Connect friends directly on the same Wi-Fi with a quick QR scan.
              No internet server, no sign-up, no extra gadgets needed.
            </p>
          </div>

          {/* Primary Play Controls */}
          <div className="w-full min-w-0 max-w-full space-y-5">
            {/* Underline Nickname Input */}
            <div className="w-full min-w-0 max-w-full pb-1">
              <label
                htmlFor="player-nickname"
                className="block text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase"
              >
                Your nickname
              </label>
              <input
                id="player-nickname"
                type="text"
                maxLength={18}
                value={nickname}
                onChange={(e) => onNicknameChange(e.target.value)}
                placeholder="e.g. Rohan"
                autoComplete="nickname"
                className="mt-1 h-12 w-full min-w-0 max-w-full rounded-none border-0 border-b border-[#C8CBD2] bg-transparent px-0 py-3 text-[16px] font-medium text-[#0D0D0F] placeholder:text-[#9A9DA6] transition-colors focus:border-[#0D0D0F] focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => {
                sound.unlock();
                onCreateRoom();
              }}
              className="flex h-13 w-full max-w-full items-center justify-center gap-2 rounded-[6px] bg-[#0D0D0F] px-5 text-[15px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985]"
            >
              <span>Create Wi-Fi Room</span>
              <ArrowRight className="h-4 w-4 shrink-0" strokeWidth={2.2} />
            </button>

            <button
              type="button"
              onClick={() => {
                sound.unlock();
                onJoinWifiRoom();
              }}
              className="flex h-12 w-full max-w-full items-center justify-center gap-2 rounded-[6px] border border-[#0D0D0F] bg-transparent px-5 text-[15px] font-bold text-[#0D0D0F] transition-colors hover:bg-[#0D0D0F] hover:text-white active:scale-[0.985]"
            >
              <QrCode className="h-4 w-4 shrink-0" strokeWidth={2} />
              <span>Join Wi-Fi Room</span>
            </button>

            {errorMessage && (
              <p
                className="w-full break-words text-sm font-medium leading-relaxed text-[#C81E2B]"
                role="alert"
              >
                {errorMessage}
              </p>
            )}

            {/* Minimal Practice Action */}
            <div className="w-full min-w-0 max-w-full border-t border-[#E5E6EA] pt-4">
              <button
                type="button"
                onClick={() => {
                  sound.unlock();
                  onPracticeMode();
                }}
                className="flex min-h-[44px] w-full max-w-full items-center justify-between gap-2 px-0 text-left text-[14px] font-semibold text-[#0D0D0F] transition-colors hover:text-[#C81E2B]"
              >
                <span className="inline-flex min-w-0 items-center gap-2.5">
                  <Crosshair
                    className="h-4 w-4 shrink-0 text-[#5D6068]"
                    strokeWidth={1.85}
                  />
                  <span className="truncate">
                    Practice Mode{cleanName ? ` as ${cleanName}` : ''}
                  </span>
                </span>
                <span className="shrink-0 text-[12px] font-medium text-[#5D6068] underline underline-offset-4">
                  Solo
                </span>
              </button>
            </div>

            {/* Zero-Card Install App Row (auto-hides when installed) */}
            <InstallAppRow variant="home" />
          </div>
        </div>
      </main>

      {/* Subtle Footer */}
      <footer className="mx-auto w-full max-w-md min-w-0 break-words px-5 pb-5 pt-4 text-center text-[11px] tracking-[0.04em] text-[#8B8E96]">
        Designed and developed by Anurag jadoun
      </footer>
    </div>
  );
}
