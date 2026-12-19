import { Check, X } from 'lucide-react';
import { useEffect } from 'react';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { ConnectionMode } from '../lib/network';
import { sound } from '../lib/sound';
import { LocalSettings, MatchDurationOption } from '../types';

interface SettingsModalProps {
  settings: LocalSettings;
  onUpdateSettings: (next: LocalSettings) => void;
  onClose: () => void;
  connectionMode?: ConnectionMode;
}

const HP_OPTIONS = [50, 75, 100, 150];
const DAMAGE_OPTIONS = [5, 10, 15, 20, 25];
const DURATION_OPTIONS: { label: string; value: MatchDurationOption }[] = [
  { label: '1m', value: 60 },
  { label: '3m', value: 180 },
  { label: '5m', value: 300 },
  { label: 'Open', value: 0 },
];

interface ToggleRowProps {
  title: string;
  subtitle: string;
  value: boolean;
  onChange: (next: boolean) => void;
}

function ToggleRow({ title, subtitle, value, onChange }: ToggleRowProps) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-[#E5E6EA] py-3.5">
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium leading-snug text-[#0D0D0F]">
          {title}
        </p>
        <p className="mt-0.5 text-[12.5px] leading-snug text-[#6B7280]">
          {subtitle}
        </p>
      </div>
      <div className="inline-flex shrink-0 items-center rounded-lg bg-[#EFEFF2] p-[3px]">
        <button
          type="button"
          aria-pressed={value}
          onClick={() => {
            sound.unlock();
            sound.playLock();
            onChange(true);
          }}
          className={`h-8 min-w-[44px] rounded-md px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors duration-150 ${
            value
              ? 'bg-[#0D0D0F] text-[#FAFAFB]'
              : 'text-[#6B7280] active:text-[#0D0D0F]'
          }`}
        >
          On
        </button>
        <button
          type="button"
          aria-pressed={!value}
          onClick={() => {
            sound.unlock();
            sound.playLock();
            onChange(false);
          }}
          className={`h-8 min-w-[44px] rounded-md px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors duration-150 ${
            !value
              ? 'bg-[#0D0D0F] text-[#FAFAFB]'
              : 'text-[#6B7280] active:text-[#0D0D0F]'
          }`}
        >
          Off
        </button>
      </div>
    </div>
  );
}

export function SettingsModal({
  settings,
  onUpdateSettings,
  onClose,
}: SettingsModalProps) {
  const {
    isInstalled,
    isIOS,
    isInAppOrEmbedded,
    installedNote,
    triggerInstall,
    showGuide,
    setShowGuide,
  } = usePwaInstall();

  // Close on Escape key press
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const guideText = isIOS
    ? "Tap Share, then 'Add to Home Screen'."
    : isInAppOrEmbedded
      ? "Open this site in Chrome, tap the 3-dot menu (⋮), then tap 'Install app' or 'Add to Home screen'."
      : "Tap the 3-dot menu (⋮) in your browser, then tap 'Install app' or 'Add to Home screen'.";

  return (
    <div
      className="fixed inset-0 z-50 flex h-[100dvh] w-full max-w-full flex-col overflow-hidden bg-[#FAFAFB] text-[#0D0D0F]"
      style={{
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        paddingLeft: 'max(20px, env(safe-area-inset-left, 0px))',
        paddingRight: 'max(20px, env(safe-area-inset-right, 0px))',
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
    >
      <div className="mx-auto flex h-full w-full max-w-[480px] min-w-0 flex-1 flex-col overflow-hidden">
        {/* Sticky Header with 1px hairline */}
        <header className="flex w-full shrink-0 items-center justify-between border-b border-[#E5E6EA] py-3 sm:py-4 landscape-short:py-2.5">
          <h2
            id="settings-title"
            className="text-[20px] font-semibold leading-none tracking-[-0.02em] text-[#0D0D0F]"
          >
            Settings
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="-mr-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#0D0D0F] transition-colors active:bg-[#EFEFF2]"
            aria-label="Close settings"
          >
            <X className="h-5 w-5" strokeWidth={2} />
          </button>
        </header>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain pb-8">
          {/* Section 1: Audio & Controls */}
          <section>
            <h3 className="pt-6 pb-2 text-[11px] font-semibold tracking-[0.12em] text-[#6B7280] uppercase">
              Audio &amp; Controls
            </h3>
            <div>
              <ToggleRow
                title="Sound effects"
                subtitle="Shots, reload clicks, hit impacts"
                value={!settings.muted}
                onChange={(on) => onUpdateSettings({ ...settings, muted: !on })}
              />
              <ToggleRow
                title="Left-handed trigger"
                subtitle="Places fire button on the left thumb"
                value={settings.leftHanded}
                onChange={(on) =>
                  onUpdateSettings({ ...settings, leftHanded: on })
                }
              />
              <ToggleRow
                title="Hit & Injury FX"
                subtitle="Edge splatter feedback and impact bursts"
                value={settings.hitFxEnabled}
                onChange={(on) =>
                  onUpdateSettings({ ...settings, hitFxEnabled: on })
                }
              />
            </div>
          </section>

          {/* Section 2: Match Defaults */}
          <section>
            <h3 className="pt-6 pb-2 text-[11px] font-semibold tracking-[0.12em] text-[#6B7280] uppercase">
              Match Defaults
            </h3>
            <div>
              {/* Starting Health */}
              <div className="border-b border-[#E5E6EA] py-4">
                <p className="mb-2.5 text-[14px] font-medium text-[#0D0D0F]">
                  Starting health
                </p>
                <div className="grid w-full grid-cols-4 rounded-lg bg-[#EFEFF2] p-[3px]">
                  {HP_OPTIONS.map((val) => {
                    const active = settings.defaultMaxHp === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          sound.unlock();
                          sound.playLock();
                          onUpdateSettings({ ...settings, defaultMaxHp: val });
                        }}
                        className={`flex h-10 items-center justify-center rounded-md text-[13px] font-medium whitespace-nowrap tabular-nums transition-colors duration-150 ${
                          active
                            ? 'bg-[#0D0D0F] text-[#FAFAFB]'
                            : 'text-[#52525B] active:bg-[#E4E4E7]'
                        }`}
                      >
                        {val}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Damage Per Hit */}
              <div className="border-b border-[#E5E6EA] py-4">
                <p className="mb-2.5 text-[14px] font-medium text-[#0D0D0F]">
                  Damage per hit
                </p>
                <div className="grid w-full grid-cols-5 rounded-lg bg-[#EFEFF2] p-[3px]">
                  {DAMAGE_OPTIONS.map((val) => {
                    const active = settings.defaultDamage === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          sound.unlock();
                          sound.playLock();
                          onUpdateSettings({ ...settings, defaultDamage: val });
                        }}
                        className={`flex h-10 items-center justify-center rounded-md text-[13px] font-medium whitespace-nowrap tabular-nums transition-colors duration-150 ${
                          active
                            ? 'bg-[#0D0D0F] text-[#FAFAFB]'
                            : 'text-[#52525B] active:bg-[#E4E4E7]'
                        }`}
                      >
                        {val}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Match Length */}
              <div className="border-b border-[#E5E6EA] py-4">
                <p className="mb-2.5 text-[14px] font-medium text-[#0D0D0F]">
                  Match length
                </p>
                <div className="grid w-full grid-cols-4 rounded-lg bg-[#EFEFF2] p-[3px]">
                  {DURATION_OPTIONS.map((opt) => {
                    const active = settings.defaultDurationSec === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          sound.unlock();
                          sound.playLock();
                          onUpdateSettings({
                            ...settings,
                            defaultDurationSec: opt.value,
                          });
                        }}
                        className={`flex h-10 items-center justify-center rounded-md text-[13px] font-medium whitespace-nowrap tabular-nums transition-colors duration-150 ${
                          active
                            ? 'bg-[#0D0D0F] text-[#FAFAFB]'
                            : 'text-[#52525B] active:bg-[#E4E4E7]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* Section 3: App (Only if install action is available / not installed) */}
          {!isInstalled && (
            <section>
              <h3 className="pt-6 pb-2 text-[11px] font-semibold tracking-[0.12em] text-[#6B7280] uppercase">
                App
              </h3>
              <div className="border-b border-[#E5E6EA] py-3.5">
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-medium leading-snug text-[#0D0D0F]">
                      Install app
                    </p>
                    <p className="mt-0.5 text-[12.5px] leading-snug text-[#6B7280]">
                      {installedNote ?? 'Play fullscreen from your home screen'}
                    </p>
                  </div>
                  {installedNote ? (
                    <Check
                      className="h-5 w-5 shrink-0 text-[#0D0D0F]"
                      strokeWidth={2}
                      aria-label="Installed"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        sound.unlock();
                        sound.playLock();
                        void triggerInstall();
                      }}
                      className="shrink-0 rounded-md bg-[#0D0D0F] px-3.5 py-2 text-xs font-medium whitespace-nowrap text-[#FAFAFB] transition-opacity active:opacity-80"
                    >
                      Install
                    </button>
                  )}
                </div>

                {showGuide && !installedNote && (
                  <div className="mt-2.5 border-t border-[#E5E6EA] pt-2.5">
                    <p className="text-[12px] leading-relaxed text-[#6B7280]">
                      {guideText}
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowGuide(false)}
                      className="mt-2 inline-flex text-[12px] font-medium text-[#0D0D0F] underline underline-offset-4"
                    >
                      Got it
                    </button>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
