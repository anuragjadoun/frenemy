import { ArrowRight, Crosshair, Settings } from 'lucide-react';
import { FormEvent, useEffect } from 'react';
import { APP_VERSION } from '../config/version';
import { ConnectionMode, sanitizeRoomCode } from '../lib/network';
import { sound } from '../lib/sound';
import { BrandLogo } from './BrandLogo';
import { InstallAppRow } from './InstallAppRow';

interface HomeScreenProps {
  nickname: string;
  onNicknameChange: (value: string) => void;
  joinCode: string;
  onJoinCodeChange: (value: string) => void;
  onCreateRoom: () => void;
  onJoinRoom: (code: string) => void;
  onPracticeMode: () => void;
  onOpenSettings: () => void;
  isBusy: boolean;
  statusMessage: string | null;
  errorMessage: string | null;
  errorRef?: string | null;
  connectionMode?: ConnectionMode;
}

export function HomeScreen({
  nickname,
  onNicknameChange,
  joinCode,
  onJoinCodeChange,
  onCreateRoom,
  onJoinRoom,
  onPracticeMode,
  onOpenSettings,
  isBusy,
  statusMessage,
  errorMessage,
  errorRef,
  connectionMode = 'offline',
}: HomeScreenProps) {
  const cleanName = nickname.trim();
  const canJoin = sanitizeRoomCode(joinCode).length === 4 && !isBusy;

  useEffect(() => {
    const unlock = () => sound.unlock();
    window.addEventListener('pointerdown', unlock, { once: true, passive: true });
    window.addEventListener('touchstart', unlock, { once: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
    };
  }, []);

  const handleJoinSubmit = (e: FormEvent) => {
    e.preventDefault();
    sound.unlock();
    const cleaned = sanitizeRoomCode(joinCode);
    if (cleaned.length === 4) {
      onJoinRoom(cleaned);
    }
  };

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
              Pick a room code, scan your shirt colour, and start playing in
              seconds. No sign-up, no extra gadgets needed.
            </p>
          </div>

          {/* Primary Play Controls */}
          <div className="w-full min-w-0 max-w-full space-y-6">
            {/* Underline Nickname Input */}
            <div className="w-full min-w-0 max-w-full">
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
              disabled={isBusy}
              onClick={() => {
                sound.unlock();
                onCreateRoom();
              }}
              className="flex h-13 w-full max-w-full items-center justify-center gap-2 rounded-[6px] bg-[#0D0D0F] px-5 text-[15px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>Create Room</span>
              <ArrowRight className="h-4 w-4 shrink-0" strokeWidth={2.2} />
            </button>

            {/* Join Room Section separated by hairline */}
            <div className="w-full min-w-0 max-w-full border-t border-[#E5E6EA] pt-6">
              <form
                onSubmit={handleJoinSubmit}
                className="w-full min-w-0 max-w-full space-y-2"
              >
                <label
                  htmlFor="join-room-code"
                  className="block text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase"
                >
                  Have a room code
                </label>
                <div className="flex w-full min-w-0 max-w-full items-end gap-3">
                  <input
                    id="join-room-code"
                    type="text"
                    size={4}
                    maxLength={4}
                    value={joinCode}
                    onChange={(e) =>
                      onJoinCodeChange(sanitizeRoomCode(e.target.value))
                    }
                    placeholder="ABCD"
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    className="h-12 w-0 min-w-0 flex-1 rounded-none border-0 border-b border-[#C8CBD2] bg-transparent px-0 py-2 font-mono text-[22px] font-semibold tracking-[0.22em] text-[#0D0D0F] uppercase tabular-nums placeholder:tracking-[0.18em] placeholder:text-[#B4B7BF] transition-colors focus:border-[#0D0D0F] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={!canJoin}
                    className="h-11 shrink-0 rounded-[6px] border border-[#0D0D0F] bg-transparent px-4 text-[13px] font-bold text-[#0D0D0F] transition-all hover:bg-[#0D0D0F] hover:text-white active:scale-[0.985] disabled:cursor-not-allowed disabled:border-[#C8CBD2] disabled:text-[#9A9DA6] disabled:hover:bg-transparent sm:px-5"
                  >
                    Join
                  </button>
                </div>
              </form>
            </div>

            {/* Status / Error Feedback */}
            {statusMessage && (
              <p
                className="w-full break-words text-sm font-medium text-[#0D0D0F]"
                role="status"
                aria-live="polite"
              >
                {statusMessage}
              </p>
            )}

            {errorMessage && (
              <p
                className="w-full break-words text-sm font-medium leading-relaxed text-[#C81E2B]"
                role="alert"
              >
                <span>{errorMessage}</span>
                {errorRef && (
                  <span className="ml-1.5 inline-block font-mono text-[11px] font-normal text-[#8B8E96]">
                    Ref: {errorRef}
                  </span>
                )}
              </p>
            )}

            {/* Minimal Practice Action */}
            <div className="w-full min-w-0 max-w-full border-t border-[#E5E6EA] pt-4">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => {
                  sound.unlock();
                  onPracticeMode();
                }}
                className="flex min-h-[44px] w-full max-w-full items-center justify-between gap-2 px-0 text-left text-[14px] font-semibold text-[#0D0D0F] transition-colors hover:text-[#C81E2B] disabled:opacity-50"
              >
                <span className="inline-flex min-w-0 items-center gap-2.5">
                  <Crosshair className="h-4 w-4 shrink-0 text-[#5D6068]" strokeWidth={1.85} />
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
        <p>Designed and developed by Anurag jadoun</p>
        <p className="mt-1.5 inline-flex max-w-full flex-wrap items-center justify-center gap-1.5 text-[10px] tracking-[0.03em] text-[#8B8E96]">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              connectionMode === 'relay'
                ? 'bg-[#0D0D0F]'
                : connectionMode === 'direct'
                  ? 'bg-[#8B8E96]'
                  : 'bg-[#C81E2B]'
            }`}
            aria-hidden="true"
          />
          <span className="font-mono tabular-nums">
            v{APP_VERSION} ·{' '}
            {connectionMode === 'relay'
              ? 'Live Relay'
              : connectionMode === 'direct'
                ? 'Direct Mode (Add relay key for mobile data)'
                : 'Offline'}
          </span>
        </p>
      </footer>
    </div>
  );
}
