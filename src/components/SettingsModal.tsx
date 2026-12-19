import { ChevronDown, ChevronUp, RotateCcw, X } from 'lucide-react';
import { useState } from 'react';
import {
  AdvancedNetworkConfig,
  LocalSettings,
  MatchDurationOption,
} from '../types';
import { APP_VERSION } from '../config/version';
import { ConnectionMode } from '../lib/network';
import {
  loadNetworkConfig,
  resetNetworkConfig,
  saveNetworkConfig,
} from '../lib/storage';
import { InstallAppRow } from './InstallAppRow';

interface SettingsModalProps {
  settings: LocalSettings;
  onUpdateSettings: (next: LocalSettings) => void;
  onClose: () => void;
  connectionMode?: ConnectionMode;
}

const HP_OPTIONS = [50, 75, 100, 150];
const DAMAGE_OPTIONS = [10, 20, 25, 34, 50];
const DURATION_OPTIONS: { label: string; value: MatchDurationOption }[] = [
  { label: '1 min', value: 60 },
  { label: '3 min', value: 180 },
  { label: '5 min', value: 300 },
  { label: 'Open', value: 0 },
];

export function SettingsModal({
  settings,
  onUpdateSettings,
  onClose,
  connectionMode = 'offline',
}: SettingsModalProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [netConfig, setNetConfig] = useState<AdvancedNetworkConfig>(() =>
    loadNetworkConfig()
  );
  const [netSavedNote, setNetSavedNote] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      if ('serviceWorker' in navigator) {
        const registrations = await navigator.serviceWorker.getRegistrations();
        await Promise.all(registrations.map((reg) => reg.unregister()));
      }
      if ('caches' in window) {
        const keys = await window.caches.keys();
        await Promise.all(keys.map((key) => window.caches.delete(key)));
      }
    } catch {
      // Proceed to reload even if cache/SW cleanup is restricted
    }
    window.location.reload();
  };

  const handleSaveNetwork = () => {
    saveNetworkConfig(netConfig);
    setNetSavedNote('Saved for your next room.');
    window.setTimeout(() => setNetSavedNote(null), 2400);
  };

  const handleResetNetwork = () => {
    const clean = resetNetworkConfig();
    setNetConfig(clean);
    setNetSavedNote('Back to default settings.');
    window.setTimeout(() => setNetSavedNote(null), 2400);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex w-full max-w-full flex-col overflow-x-hidden bg-[#FAFAFB] text-[#0D0D0F]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-title"
    >
      {/* Clean Full-Width Sheet Header */}
      <header className="safe-top mx-auto flex w-full max-w-md min-w-0 items-center justify-between border-b border-[#E5E6EA] px-5 py-4">
        <h2
          id="settings-title"
          className="text-[18px] font-extrabold tracking-[-0.025em] text-[#0D0D0F]"
        >
          Settings
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[4px] text-[#5D6068] transition-colors hover:text-[#0D0D0F]"
          aria-label="Close settings"
        >
          <X className="h-5 w-5" strokeWidth={1.8} />
        </button>
      </header>

      <div className="safe-bottom mx-auto w-full max-w-md min-w-0 flex-1 overflow-y-auto px-5 pb-10">
        <div className="divide-y divide-[#E5E6EA]">
          {/* Sound Toggle */}
          <div className="flex min-w-0 items-center justify-between gap-4 py-5">
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#0D0D0F]">
                Sound effects
              </p>
              <p className="mt-0.5 break-words text-[12px] text-[#5D6068]">
                Shots, reload clicks, hit impacts
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-4 text-[13px] font-bold">
              <button
                type="button"
                onClick={() => onUpdateSettings({ ...settings, muted: false })}
                className={`min-h-[40px] border-b-2 px-1 transition-colors ${
                  !settings.muted
                    ? 'border-[#0D0D0F] text-[#0D0D0F]'
                    : 'border-transparent text-[#8B8E96]'
                }`}
              >
                On
              </button>
              <button
                type="button"
                onClick={() => onUpdateSettings({ ...settings, muted: true })}
                className={`min-h-[40px] border-b-2 px-1 transition-colors ${
                  settings.muted
                    ? 'border-[#0D0D0F] text-[#0D0D0F]'
                    : 'border-transparent text-[#8B8E96]'
                }`}
              >
                Off
              </button>
            </div>
          </div>

          {/* Handedness Toggle */}
          <div className="flex min-w-0 items-center justify-between gap-4 py-5">
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#0D0D0F]">
                Left-handed trigger
              </p>
              <p className="mt-0.5 break-words text-[12px] text-[#5D6068]">
                Places fire button on the left thumb
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-4 text-[13px] font-bold">
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ ...settings, leftHanded: true })
                }
                className={`min-h-[40px] border-b-2 px-1 transition-colors ${
                  settings.leftHanded
                    ? 'border-[#0D0D0F] text-[#0D0D0F]'
                    : 'border-transparent text-[#8B8E96]'
                }`}
              >
                On
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ ...settings, leftHanded: false })
                }
                className={`min-h-[40px] border-b-2 px-1 transition-colors ${
                  !settings.leftHanded
                    ? 'border-[#0D0D0F] text-[#0D0D0F]'
                    : 'border-transparent text-[#8B8E96]'
                }`}
              >
                Off
              </button>
            </div>
          </div>

          {/* Hit & Injury FX Toggle */}
          <div className="flex min-w-0 items-center justify-between gap-4 py-5">
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#0D0D0F]">
                Hit &amp; Injury FX
              </p>
              <p className="mt-0.5 break-words text-[12px] text-[#5D6068]">
                Edge splatter feedback and impact bursts
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-4 text-[13px] font-bold">
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ ...settings, hitFxEnabled: true })
                }
                className={`min-h-[40px] border-b-2 px-1 transition-colors ${
                  settings.hitFxEnabled
                    ? 'border-[#0D0D0F] text-[#0D0D0F]'
                    : 'border-transparent text-[#8B8E96]'
                }`}
              >
                On
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ ...settings, hitFxEnabled: false })
                }
                className={`min-h-[40px] border-b-2 px-1 transition-colors ${
                  !settings.hitFxEnabled
                    ? 'border-[#0D0D0F] text-[#0D0D0F]'
                    : 'border-transparent text-[#8B8E96]'
                }`}
              >
                Off
              </button>
            </div>
          </div>

          {/* Default Starting Health */}
          <div className="py-5">
            <p className="mb-3 text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
              Default starting health
            </p>
            <div className="grid grid-cols-4 gap-2">
              {HP_OPTIONS.map((val) => {
                const active = settings.defaultMaxHp === val;
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() =>
                      onUpdateSettings({ ...settings, defaultMaxHp: val })
                    }
                    className={`min-h-[42px] min-w-0 rounded-[4px] font-mono text-[13px] font-semibold tabular-nums transition-colors ${
                      active
                        ? 'bg-[#0D0D0F] text-white'
                        : 'border-b border-[#C8CBD2] bg-transparent text-[#5D6068] hover:text-[#0D0D0F]'
                    }`}
                  >
                    {val}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Default Damage */}
          <div className="py-5">
            <p className="mb-3 text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
              Default damage per hit
            </p>
            <div className="grid grid-cols-5 gap-2">
              {DAMAGE_OPTIONS.map((val) => {
                const active = settings.defaultDamage === val;
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() =>
                      onUpdateSettings({ ...settings, defaultDamage: val })
                    }
                    className={`min-h-[42px] min-w-0 rounded-[4px] font-mono text-[13px] font-semibold tabular-nums transition-colors ${
                      active
                        ? 'bg-[#0D0D0F] text-white'
                        : 'border-b border-[#C8CBD2] bg-transparent text-[#5D6068] hover:text-[#0D0D0F]'
                    }`}
                  >
                    {val}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Default Match Length */}
          <div className="py-5">
            <p className="mb-3 text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
              Default match length
            </p>
            <div className="grid grid-cols-4 gap-2">
              {DURATION_OPTIONS.map((opt) => {
                const active = settings.defaultDurationSec === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        defaultDurationSec: opt.value,
                      })
                    }
                    className={`min-h-[42px] min-w-0 rounded-[4px] px-1 text-[12px] font-semibold transition-colors ${
                      active
                        ? 'bg-[#0D0D0F] text-white'
                        : 'border-b border-[#C8CBD2] bg-transparent text-[#5D6068] hover:text-[#0D0D0F]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Zero-Card Install App Row (auto-hides when installed) */}
          <InstallAppRow variant="settings" />

          {/* Zero-Card App Version & Manual Update Row */}
          <div className="flex min-w-0 items-center justify-between gap-4 py-5">
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-[#0D0D0F]">
                App version: <span className="font-mono tabular-nums">v{APP_VERSION}</span>
              </p>
              <p className="mt-0.5 flex min-w-0 items-center gap-1.5 break-words text-[12px] text-[#5D6068]">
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
                <span className="min-w-0 break-words">
                  v{APP_VERSION} ·{' '}
                  {connectionMode === 'relay'
                    ? 'Live Relay'
                    : connectionMode === 'direct'
                      ? 'Direct Mode (Add relay key for mobile data)'
                      : 'Offline'}
                </span>
              </p>
            </div>
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={() => void handleCheckUpdate()}
              className="min-h-[36px] shrink-0 text-[12px] font-semibold text-[#0D0D0F] underline underline-offset-4 transition-colors hover:text-[#C81E2B] disabled:opacity-50"
            >
              {checkingUpdate ? 'Updating...' : 'Check update'}
            </button>
          </div>

          {/* Collapsible Advanced Network */}
          <div className="py-5">
            <button
              type="button"
              onClick={() => setAdvancedOpen((prev) => !prev)}
              className="flex min-h-[44px] w-full min-w-0 items-center justify-between gap-3 text-left"
              aria-expanded={advancedOpen}
            >
              <div className="min-w-0">
                <p className="text-[14px] font-semibold text-[#0D0D0F]">
                  Advanced Network
                </p>
                <p className="mt-0.5 break-words text-[12px] text-[#5D6068]">
                  Optional relay helper if mobile data blocks rooms
                </p>
              </div>
              {advancedOpen ? (
                <ChevronUp className="h-5 w-5 shrink-0 text-[#5D6068]" />
              ) : (
                <ChevronDown className="h-5 w-5 shrink-0 text-[#5D6068]" />
              )}
            </button>

            {advancedOpen && (
              <div className="mt-5 space-y-5 border-t border-[#E5E6EA] pt-5">
                <p className="break-words text-[12px] leading-relaxed text-[#5D6068]">
                  Most players can leave these blank. If friends on different
                  mobile networks cannot connect, paste your optional relay
                  details below.
                </p>

                <div className="min-w-0">
                  <label
                    htmlFor="relay-url"
                    className="block text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase"
                  >
                    Relay server address
                  </label>
                  <input
                    id="relay-url"
                    type="text"
                    value={netConfig.relayUrl}
                    onChange={(e) =>
                      setNetConfig({ ...netConfig, relayUrl: e.target.value })
                    }
                    placeholder="turns:your-relay.example:443"
                    className="mt-1 h-11 w-full min-w-0 max-w-full rounded-none border-0 border-b border-[#C8CBD2] bg-transparent px-0 py-2 text-sm text-[#0D0D0F] placeholder:text-[#9A9DA6] focus:border-[#0D0D0F] focus:outline-none"
                  />
                </div>

                <div className="grid min-w-0 grid-cols-2 gap-4">
                  <div className="min-w-0">
                    <label
                      htmlFor="relay-user"
                      className="block text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase"
                    >
                      Username
                    </label>
                    <input
                      id="relay-user"
                      type="text"
                      value={netConfig.relayUsername}
                      onChange={(e) =>
                        setNetConfig({
                          ...netConfig,
                          relayUsername: e.target.value,
                        })
                      }
                      placeholder="Optional"
                      className="mt-1 h-11 w-full min-w-0 max-w-full rounded-none border-0 border-b border-[#C8CBD2] bg-transparent px-0 py-2 text-sm text-[#0D0D0F] placeholder:text-[#9A9DA6] focus:border-[#0D0D0F] focus:outline-none"
                    />
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor="relay-pass"
                      className="block text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase"
                    >
                      Password
                    </label>
                    <input
                      id="relay-pass"
                      type="password"
                      value={netConfig.relayPassword}
                      onChange={(e) =>
                        setNetConfig({
                          ...netConfig,
                          relayPassword: e.target.value,
                        })
                      }
                      placeholder="Optional"
                      className="mt-1 h-11 w-full min-w-0 max-w-full rounded-none border-0 border-b border-[#C8CBD2] bg-transparent px-0 py-2 text-sm text-[#0D0D0F] placeholder:text-[#9A9DA6] focus:border-[#0D0D0F] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid min-w-0 grid-cols-3 gap-4">
                  <div className="col-span-2 min-w-0">
                    <label
                      htmlFor="room-host"
                      className="block text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase"
                    >
                      Room server host
                    </label>
                    <input
                      id="room-host"
                      type="text"
                      value={netConfig.peerHost}
                      onChange={(e) =>
                        setNetConfig({ ...netConfig, peerHost: e.target.value })
                      }
                      placeholder="Default"
                      className="mt-1 h-11 w-full min-w-0 max-w-full rounded-none border-0 border-b border-[#C8CBD2] bg-transparent px-0 py-2 text-sm text-[#0D0D0F] placeholder:text-[#9A9DA6] focus:border-[#0D0D0F] focus:outline-none"
                    />
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor="room-port"
                      className="block text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase"
                    >
                      Port
                    </label>
                    <input
                      id="room-port"
                      type="text"
                      inputMode="numeric"
                      value={netConfig.peerPort}
                      onChange={(e) =>
                        setNetConfig({
                          ...netConfig,
                          peerPort: e.target.value.replace(/\D/g, ''),
                        })
                      }
                      placeholder="443"
                      className="mt-1 h-11 w-full min-w-0 max-w-full rounded-none border-0 border-b border-[#C8CBD2] bg-transparent px-0 py-2 font-mono text-sm tabular-nums text-[#0D0D0F] placeholder:text-[#9A9DA6] focus:border-[#0D0D0F] focus:outline-none"
                    />
                  </div>
                </div>

                <div className="min-w-0">
                  <label
                    htmlFor="room-path"
                    className="block text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase"
                  >
                    Server path
                  </label>
                  <input
                    id="room-path"
                    type="text"
                    value={netConfig.peerPath}
                    onChange={(e) =>
                      setNetConfig({ ...netConfig, peerPath: e.target.value })
                    }
                    placeholder="/"
                    className="mt-1 h-11 w-full min-w-0 max-w-full rounded-none border-0 border-b border-[#C8CBD2] bg-transparent px-0 py-2 text-sm text-[#0D0D0F] placeholder:text-[#9A9DA6] focus:border-[#0D0D0F] focus:outline-none"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handleSaveNetwork}
                    className="min-h-[44px] flex-1 basis-[140px] rounded-[6px] bg-[#0D0D0F] px-4 text-[13px] font-bold text-white transition-transform hover:bg-[#1E1E22] active:scale-[0.985]"
                  >
                    Save Network
                  </button>
                  <button
                    type="button"
                    onClick={handleResetNetwork}
                    className="inline-flex min-h-[44px] flex-1 basis-[140px] items-center justify-center gap-1.5 rounded-[6px] border border-[#0D0D0F] bg-transparent px-3 text-[13px] font-semibold text-[#0D0D0F] transition-colors hover:bg-[#0D0D0F] hover:text-white"
                  >
                    <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Reset to Default</span>
                  </button>
                </div>

                {netSavedNote && (
                  <p className="text-xs font-medium text-[#0D0D0F]">
                    {netSavedNote}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
