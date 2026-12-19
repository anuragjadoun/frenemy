import { ArrowLeft, Camera, Check, Crosshair, Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { describeColorName } from '../lib/colorMatch';
import { poseDetector } from '../lib/poseDetector';
import { sound } from '../lib/sound';
import { SELECTABLE_WEAPONS, WEAPONS } from '../lib/weapons';
import {
  ConnectionQuality,
  DetectionStrictness,
  GameMode,
  HSV,
  MAX_PLAYERS,
  MatchDurationOption,
  MatchSettings,
  RoomState,
  TeamId,
  WeaponId,
} from '../types';
import { BrandLogo } from './BrandLogo';
import { ColorScanner } from './ColorScanner';
import { InstructionsModal } from './InstructionsModal';

interface LobbyScreenProps {
  room: RoomState;
  selfId: string;
  isHost: boolean;
  selfQuality: ConnectionQuality;
  onUpdateSettings: (next: MatchSettings) => void;
  onSaveColor: (colorHex: string, hsv: HSV) => void;
  onSelectWeapon: (weapon: WeaponId) => void;
  onSwapTeam: (targetPlayerId: string, team: TeamId) => void;
  onAutoBalanceTeams: () => void;
  onSelectBoss: (bossPlayerId: string) => void;
  onToggleReady: () => void;
  onStartMatch: (force?: boolean) => void;
  onLeaveRoom: () => void;
  noticeMessage: string | null;
}

const HP_OPTIONS = [50, 75, 100, 150];
const DAMAGE_OPTIONS = [5, 10, 15, 20, 25];
const DURATION_OPTIONS: { label: string; value: MatchDurationOption }[] = [
  { label: '1m', value: 60 },
  { label: '3m', value: 180 },
  { label: '5m', value: 300 },
  { label: 'Open', value: 0 },
];
const MODE_OPTIONS: { label: string; value: GameMode }[] = [
  { label: 'FFA', value: 'ffa' },
  { label: 'Teams', value: 'teams' },
  { label: 'Juggernaut', value: 'juggernaut' },
  { label: 'Sniper', value: 'sniper' },
];

const STRICTNESS_OPTIONS: { label: string; value: DetectionStrictness }[] = [
  { label: 'Strict', value: 'strict' },
  { label: 'Normal', value: 'normal' },
  { label: 'Forgiving', value: 'forgiving' },
];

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

async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return copyFallback(text);
    }
  }
  return copyFallback(text);
}

export function LobbyScreen({
  room,
  selfId,
  isHost,
  selfQuality,
  onUpdateSettings,
  onSaveColor,
  onSelectWeapon,
  onSwapTeam,
  onAutoBalanceTeams,
  onSelectBoss,
  onToggleReady,
  onStartMatch,
  onLeaveRoom,
  noticeMessage,
}: LobbyScreenProps) {
  const [scannerMode, setScannerMode] = useState<'scan' | 'test' | null>(null);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const codeTimerRef = useRef<number | null>(null);
  const linkTimerRef = useRef<number | null>(null);

  useEffect(() => {
    void poseDetector.ensureLoaded();
    return () => {
      if (codeTimerRef.current !== null) window.clearTimeout(codeTimerRef.current);
      if (linkTimerRef.current !== null) window.clearTimeout(linkTimerRef.current);
    };
  }, []);

  const me = room.players.find((p) => p.id === selfId);
  const mode: GameMode = room.settings.mode ?? 'ffa';
  const alphaCount = room.players.filter((p) => (p.team ?? 'alpha') === 'alpha').length;
  const betaCount = room.players.filter((p) => p.team === 'beta').length;
  const teamsValid = mode !== 'teams' || (alphaCount >= 2 && betaCount >= 2);
  const allColorsLocked =
    room.players.length > 0 && room.players.every((p) => Boolean(p.colorHex));
  const missingColorsCount = room.players.filter((p) => !p.colorHex).length;
  const myWeapon: WeaponId = mode === 'sniper' ? 'sniper' : me?.weapon ?? 'pistol';

  const getShareUrl = () => {
    if (typeof window === 'undefined') return '';
    return `${window.location.origin}${window.location.pathname}?room=${room.roomCode}`;
  };

  const handleCopyCode = async () => {
    const ok = await copyText(room.roomCode);
    if (!ok) return;
    setCopiedCode(true);
    if (codeTimerRef.current !== null) window.clearTimeout(codeTimerRef.current);
    codeTimerRef.current = window.setTimeout(() => setCopiedCode(false), 1800);
  };

  const handleShareLink = async () => {
    const shareUrl = getShareUrl();
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'frenemy',
          text: `Join my frenemy laser tag room: ${room.roomCode}`,
          url: shareUrl,
        });
        return;
      } catch (err) {
        if ((err as { name?: string } | null)?.name === 'AbortError') return;
      }
    }

    const ok = await copyText(shareUrl);
    if (!ok) return;
    setCopiedLink(true);
    if (linkTimerRef.current !== null) window.clearTimeout(linkTimerRef.current);
    linkTimerRef.current = window.setTimeout(() => setCopiedLink(false), 1800);
  };

  const qualityLabel = (quality: ConnectionQuality, connected: boolean) => {
    if (!connected) return 'Reconnecting';
    if (quality === 'weak') return 'Weak';
    if (quality === 'reconnecting') return 'Reconnecting';
    return 'Online';
  };

  const qualityColor = (quality: ConnectionQuality, connected: boolean) => {
    if (!connected || quality === 'reconnecting') return 'bg-[#C81E2B]';
    if (quality === 'weak') return 'bg-[#8B8E96]';
    return 'bg-[#0D0D0F]';
  };

  return (
    <div className="safe-top safe-bottom safe-x flex min-h-[100dvh] w-full max-w-full flex-col overflow-x-hidden bg-[#FAFAFB] text-[#0D0D0F]">
      {/* Seamless 3-Column Header */}
      <header className="mx-auto grid w-full max-w-md min-w-0 grid-cols-[1fr_auto_1fr] items-center gap-2 border-b border-[#E5E6EA] px-5 py-3.5">
        <button
          type="button"
          onClick={onLeaveRoom}
          className="inline-flex min-h-[44px] shrink-0 items-center gap-1 justify-self-start pr-2 text-[13px] font-semibold text-[#5D6068] transition-colors hover:text-[#0D0D0F]"
        >
          <ArrowLeft className="h-4 w-4 shrink-0" strokeWidth={1.85} />
          <span>Leave</span>
        </button>

        <div className="min-w-0 shrink-0 justify-self-center">
          <BrandLogo variant="header" className="text-[22px]" />
        </div>

        <button
          type="button"
          onClick={() => setInstructionsOpen(true)}
          className="min-h-[44px] shrink-0 justify-self-end whitespace-nowrap text-xs font-medium text-[#0D0D0F] underline underline-offset-4 decoration-[#E5E6EA] active:opacity-60"
        >
          Instructions
        </button>
      </header>

      <main className="mx-auto flex w-full max-w-md min-w-0 flex-1 flex-col gap-8 px-5 py-6">
        {/* Open Typographic Room Code — Zero Cards, Zero QR */}
        <section className="w-full min-w-0 max-w-full border-b border-[#E5E6EA] pb-6 text-center">
          <p className="text-[11px] font-semibold tracking-[0.14em] text-[#5D6068] uppercase">
            Room code
          </p>

          <p className="mt-2 select-all font-mono text-[2.6rem] font-extrabold leading-none tracking-[0.22em] text-[#0D0D0F] tabular-nums pl-[0.22em]">
            {room.roomCode}
          </p>

          <div className="mt-3 flex items-center justify-center gap-6 text-[13px]">
            <button
              type="button"
              onClick={() => void handleCopyCode()}
              className="min-h-[36px] font-semibold text-[#0D0D0F] underline underline-offset-4 transition-colors hover:text-[#C81E2B]"
            >
              {copiedCode ? 'Copied' : 'Copy code'}
            </button>
            <button
              type="button"
              onClick={() => void handleShareLink()}
              className="min-h-[36px] font-semibold text-[#0D0D0F] underline underline-offset-4 transition-colors hover:text-[#C81E2B]"
            >
              {copiedLink ? 'Link copied' : 'Share link'}
            </button>
          </div>

          {isHost && (
            <p className="mt-3 break-words text-[12px] text-[#5D6068]">
              Keep this screen open while friends join.
            </p>
          )}
        </section>

        {noticeMessage && (
          <p className="break-words text-sm font-medium text-[#C81E2B]" role="status">
            {noticeMessage}
          </p>
        )}

        {/* Borderless Hairline Player List */}
        <section className="w-full min-w-0 max-w-full">
          <div className="mb-2 flex items-center justify-between text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
            <span>Players</span>
            <div className="flex items-center gap-3">
              {mode === 'teams' && (
                <span className="font-mono tabular-nums">
                  <strong className="text-[#0D0D0F]">A:{alphaCount}</strong>
                  {' / '}
                  <strong className="text-[#C81E2B]">B:{betaCount}</strong>
                </span>
              )}
              {mode === 'teams' && isHost && (
                <button
                  type="button"
                  onClick={() => {
                    sound.unlock();
                    sound.playLock();
                    onAutoBalanceTeams();
                  }}
                  className="text-[11px] font-bold tracking-[0.06em] text-[#0D0D0F] underline underline-offset-4 active:scale-95"
                >
                  Auto Balance
                </button>
              )}
              <span className="font-mono tabular-nums">
                {room.players.length}/{MAX_PLAYERS}
              </span>
            </div>
          </div>

          <div className="divide-y divide-[#E5E6EA] border-t border-b border-[#E5E6EA]">
            {room.players.map((player) => {
              const isMe = player.id === selfId;
              const colourLabel = player.hsv
                ? describeColorName(player.hsv)
                : 'Unscanned';
              const playerTeam: TeamId = player.team === 'beta' ? 'beta' : 'alpha';
              const isBoss =
                mode === 'juggernaut' &&
                (room.settings.bossPlayerId
                  ? room.settings.bossPlayerId === player.id
                  : player.isHost);
              const canSwapTeam = isHost || isMe;

              return (
                <div
                  key={player.id}
                  className="flex min-h-[56px] w-full min-w-0 items-center justify-between gap-3 py-3"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span
                      className={`h-3.5 w-3.5 shrink-0 rounded-full ${
                        player.colorHex
                          ? 'border border-black/15'
                          : 'border border-dashed border-[#8B8E96] bg-transparent'
                      }`}
                      style={
                        player.colorHex
                          ? { backgroundColor: player.colorHex }
                          : undefined
                      }
                      title={colourLabel}
                    />

                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5 text-[14px] font-semibold text-[#0D0D0F]">
                        <span className="truncate">{player.nickname}</span>
                        {isMe && (
                          <span className="shrink-0 text-[12px] font-normal text-[#5D6068]">
                            (you)
                          </span>
                        )}
                        {player.isHost && (
                          <span className="shrink-0 text-[11px] font-semibold tracking-[0.06em] text-[#5D6068] uppercase">
                            · Host
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] text-[#5D6068]">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${qualityColor(
                            player.quality,
                            player.connected
                          )}`}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {qualityLabel(player.quality, player.connected)} · {colourLabel}
                          {mode !== 'sniper' && player.weapon
                            ? ` · ${WEAPONS[player.weapon].label}`
                            : ''}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2.5">
                    {mode === 'teams' && (
                      <button
                        type="button"
                        disabled={!canSwapTeam}
                        onClick={() => {
                          sound.unlock();
                          sound.playLock();
                          onSwapTeam(player.id, playerTeam === 'alpha' ? 'beta' : 'alpha');
                        }}
                        className={`min-h-[30px] rounded-[4px] border px-2 text-[10px] font-bold tracking-[0.08em] uppercase transition-none active:scale-95 disabled:cursor-default ${
                          playerTeam === 'beta'
                            ? 'border-[#C81E2B] text-[#C81E2B]'
                            : 'border-[#0D0D0F] text-[#0D0D0F]'
                        }`}
                      >
                        {playerTeam === 'beta' ? 'Beta' : 'Alpha'}
                      </button>
                    )}

                    {mode === 'juggernaut' && (
                      <button
                        type="button"
                        disabled={!isHost}
                        onClick={() => {
                          sound.unlock();
                          sound.playLock();
                          onSelectBoss(player.id);
                        }}
                        className={`min-h-[30px] rounded-[4px] border px-2 text-[10px] font-bold tracking-[0.08em] uppercase transition-none active:scale-95 disabled:cursor-default ${
                          isBoss
                            ? 'border-[#C81E2B] bg-[#C81E2B] text-white'
                            : 'border-[#E5E6EA] text-[#8B8E96]'
                        }`}
                      >
                        {isBoss ? 'Boss' : 'Hunter'}
                      </button>
                    )}

                    <span
                      className={`shrink-0 text-[11px] font-semibold tracking-[0.08em] uppercase ${
                        player.ready ? 'text-[#0D0D0F]' : 'text-[#8B8E96]'
                      }`}
                    >
                      {player.ready ? 'Ready' : 'Waiting'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Calibration Actions — sharp outline/solid */}
          <div className="mt-5 grid w-full min-w-0 grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => {
                sound.unlock();
                sound.playLock();
                setScannerMode('scan');
              }}
              className="flex min-h-[46px] min-w-0 items-center justify-center gap-1.5 rounded-[6px] bg-[#0D0D0F] px-3 text-[13px] font-bold text-white transition-none hover:bg-[#1E1E22] active:scale-[0.97]"
            >
              <Camera className="h-4 w-4 shrink-0" strokeWidth={1.9} />
              <span className="truncate">
                {me?.colorHex ? 'Re-scan Shirt' : 'Scan My Shirt'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                sound.unlock();
                sound.playLock();
                setScannerMode('test');
              }}
              className="flex min-h-[46px] min-w-0 items-center justify-center gap-1.5 rounded-[6px] border border-[#0D0D0F] bg-transparent px-3 text-[13px] font-semibold text-[#0D0D0F] transition-none hover:bg-[#0D0D0F] hover:text-white active:scale-[0.97]"
            >
              <Crosshair className="h-4 w-4 shrink-0" strokeWidth={1.9} />
              <span className="truncate">Test Shot</span>
            </button>

            <button
              type="button"
              onClick={() => {
                sound.unlock();
                sound.playLock();
                onToggleReady();
              }}
              className={`col-span-2 flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[6px] border px-3 text-[13px] font-semibold transition-none active:scale-[0.97] ${
                me?.ready
                  ? 'border-[#0D0D0F] bg-[#0D0D0F] text-white'
                  : 'border-[#C8CBD2] bg-transparent text-[#0D0D0F] hover:border-[#0D0D0F]'
              }`}
            >
              <Check className="h-4 w-4 shrink-0" strokeWidth={2.2} />
              <span>{me?.ready ? 'Ready' : "I'm Ready"}</span>
            </button>
          </div>
        </section>

        {/* Flat Hairline Loadout Picker */}
        <section className="w-full min-w-0 max-w-full border-t border-[#E5E6EA] pt-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
              Loadout
            </span>
            {mode === 'sniper' ? (
              <span className="text-[12px] font-bold tracking-[0.04em] text-[#C81E2B]">
                Sniper (locked)
              </span>
            ) : (
              <div className="flex items-center gap-2">
                {SELECTABLE_WEAPONS.map((wid) => {
                  const active = myWeapon === wid;
                  return (
                    <button
                      key={wid}
                      type="button"
                      onClick={() => {
                        sound.unlock();
                        sound.playLock();
                        onSelectWeapon(wid);
                      }}
                      className={`min-h-[34px] rounded-[4px] px-2.5 text-[12px] font-bold transition-none active:scale-95 ${
                        active
                          ? 'bg-[#0D0D0F] text-white'
                          : 'text-[#5D6068] hover:text-[#0D0D0F]'
                      }`}
                    >
                      {WEAPONS[wid].label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <p className="mt-1.5 text-[11px] text-[#5D6068]">
            {WEAPONS[myWeapon].damage} dmg · {WEAPONS[myWeapon].magSize}{' '}
            {WEAPONS[myWeapon].magSize === 1 ? 'round' : 'rounds'} ·{' '}
            {(WEAPONS[myWeapon].reloadMs / 1000).toFixed(1)}s reload
            {WEAPONS[myWeapon].autoFire ? ' · hold to spray' : ''}
          </p>
        </section>

        {/* Sleek Flat Hairline Match Setup */}
        <section className="w-full min-w-0 max-w-full border-t border-[#E5E6EA] pt-6">
          <p className="mb-3 text-[11px] font-semibold tracking-[0.12em] text-[#5D6068] uppercase">
            Match setup
          </p>

          {isHost ? (
            <div className="divide-y divide-[#E5E6EA]">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3.5">
                <span className="text-[13px] font-semibold text-[#0D0D0F]">
                  Mode
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {MODE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        sound.unlock();
                        sound.playLock();
                        onUpdateSettings({ ...room.settings, mode: opt.value });
                      }}
                      className={`min-h-[34px] rounded-[4px] px-2 text-[12px] font-semibold transition-none active:scale-95 ${
                        mode === opt.value
                          ? 'bg-[#0D0D0F] text-white'
                          : 'text-[#5D6068] hover:text-[#0D0D0F]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex min-w-0 items-center justify-between gap-3 py-3.5">
                <span className="text-[13px] font-semibold text-[#0D0D0F]">
                  Health
                </span>
                <div className="flex items-center gap-2">
                  {HP_OPTIONS.map((hp) => (
                    <button
                      key={hp}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({ ...room.settings, maxHp: hp })
                      }
                      className={`min-h-[34px] min-w-[38px] rounded-[4px] font-mono text-[12px] font-semibold tabular-nums transition-colors ${
                        room.settings.maxHp === hp
                          ? 'bg-[#0D0D0F] text-white'
                          : 'border-b border-transparent text-[#5D6068] hover:text-[#0D0D0F]'
                      }`}
                    >
                      {hp}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex min-w-0 items-center justify-between gap-3 py-3.5">
                <span className="text-[13px] font-semibold text-[#0D0D0F]">
                  Damage
                </span>
                <div className="flex items-center gap-1.5">
                  {DAMAGE_OPTIONS.map((dmg) => (
                    <button
                      key={dmg}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({ ...room.settings, damagePerHit: dmg })
                      }
                      className={`min-h-[34px] min-w-[32px] rounded-[4px] font-mono text-[12px] font-semibold tabular-nums transition-colors ${
                        room.settings.damagePerHit === dmg
                          ? 'bg-[#0D0D0F] text-white'
                          : 'text-[#5D6068] hover:text-[#0D0D0F]'
                      }`}
                    >
                      {dmg}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex min-w-0 items-center justify-between gap-3 py-3.5">
                <span className="text-[13px] font-semibold text-[#0D0D0F]">
                  Duration
                </span>
                <div className="flex items-center gap-2">
                  {DURATION_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          ...room.settings,
                          durationSec: opt.value,
                        })
                      }
                      className={`min-h-[34px] rounded-[4px] px-2 text-[12px] font-semibold transition-colors ${
                        room.settings.durationSec === opt.value
                          ? 'bg-[#0D0D0F] text-white'
                          : 'text-[#5D6068] hover:text-[#0D0D0F]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex min-w-0 items-center justify-between gap-3 py-3.5">
                <div className="min-w-0">
                  <p className="text-[13px] font-semibold text-[#0D0D0F]">
                    Respawn
                  </p>
                  <p className="text-[11px] text-[#5D6068]">
                    {room.settings.respawnEnabled ? '5s delay' : 'Elimination'}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-4 text-[12px] font-bold">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSettings({
                        ...room.settings,
                        respawnEnabled: true,
                      })
                    }
                    className={`min-h-[36px] border-b-2 px-1 transition-colors ${
                      room.settings.respawnEnabled
                        ? 'border-[#0D0D0F] text-[#0D0D0F]'
                        : 'border-transparent text-[#8B8E96]'
                    }`}
                  >
                    On
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateSettings({
                        ...room.settings,
                        respawnEnabled: false,
                      })
                    }
                    className={`min-h-[36px] border-b-2 px-1 transition-colors ${
                      !room.settings.respawnEnabled
                        ? 'border-[#0D0D0F] text-[#0D0D0F]'
                        : 'border-transparent text-[#8B8E96]'
                    }`}
                  >
                    Off
                  </button>
                </div>
              </div>

              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-3.5">
                <span className="text-[13px] font-semibold text-[#0D0D0F]">
                  Matching
                </span>
                <div className="flex items-center gap-3 text-[12px] font-bold">
                  {STRICTNESS_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({
                          ...room.settings,
                          strictness: opt.value,
                        })
                      }
                      className={`min-h-[34px] border-b-2 px-0.5 transition-colors ${
                        room.settings.strictness === opt.value
                          ? 'border-[#0D0D0F] text-[#0D0D0F]'
                          : 'border-transparent text-[#8B8E96] hover:text-[#0D0D0F]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="w-full min-w-0 space-y-2.5 pt-5">
                <button
                  type="button"
                  disabled={!allColorsLocked || !teamsValid}
                  onClick={() => {
                    sound.unlock();
                    sound.playLock();
                    onStartMatch(false);
                  }}
                  className="flex h-13 w-full max-w-full items-center justify-center gap-2 rounded-[6px] bg-[#0D0D0F] px-4 text-[15px] font-bold text-white transition-none hover:bg-[#1E1E22] active:scale-[0.97] disabled:cursor-not-allowed disabled:bg-[#E5E6EA] disabled:text-[#8B8E96]"
                >
                  <Play className="h-4 w-4 shrink-0 fill-current" />
                  <span>Start Match</span>
                </button>

                {!teamsValid && (
                  <p className="text-[12px] font-medium text-[#C81E2B]" role="status">
                    Need at least 2 players per team (2v2 min).
                  </p>
                )}

                {teamsValid && !allColorsLocked && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#5D6068]">
                    <span className="min-w-0 break-words">
                      {missingColorsCount}{' '}
                      {missingColorsCount === 1 ? 'player needs' : 'players need'}{' '}
                      to lock a shirt colour.
                    </span>
                    <button
                      type="button"
                      onClick={() => onStartMatch(true)}
                      className="shrink-0 font-semibold text-[#0D0D0F] underline underline-offset-4"
                    >
                      Start Anyway
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="w-full min-w-0 space-y-4">
              <div className="divide-y divide-[#E5E6EA] border-t border-b border-[#E5E6EA] text-[13px]">
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Mode</span>
                  <span className="font-semibold text-[#0D0D0F]">
                    {MODE_OPTIONS.find((m) => m.value === mode)?.label ?? 'FFA'}
                  </span>
                </div>
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Health</span>
                  <span className="font-mono font-semibold text-[#0D0D0F] tabular-nums">
                    {room.settings.maxHp}
                  </span>
                </div>
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Damage</span>
                  <span className="font-mono font-semibold text-[#0D0D0F] tabular-nums">
                    {room.settings.damagePerHit}
                  </span>
                </div>
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Duration</span>
                  <span className="font-semibold text-[#0D0D0F]">
                    {room.settings.durationSec === 0
                      ? 'Open'
                      : `${Math.round(room.settings.durationSec / 60)} min`}
                  </span>
                </div>
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Respawn</span>
                  <span className="font-semibold text-[#0D0D0F]">
                    {room.settings.respawnEnabled ? '5 seconds' : 'Off'}
                  </span>
                </div>
                <div className="flex justify-between gap-2 py-3">
                  <span className="text-[#5D6068]">Matching</span>
                  <span className="capitalize font-semibold text-[#0D0D0F]">
                    {room.settings.strictness}
                  </span>
                </div>
              </div>
              <p className="break-words text-[12px] leading-relaxed text-[#5D6068]">
                Waiting for the host to start the match. Scan your shirt and tap
                Ready when set.
              </p>
            </div>
          )}
        </section>
      </main>

      <footer className="mx-auto w-full max-w-md min-w-0 break-words px-5 pb-5 pt-4 text-center text-[11px] tracking-[0.04em] text-[#8B8E96]">
        Designed and developed by Anurag jadoun
      </footer>

      {scannerMode && (
        <ColorScanner
          mode={scannerMode}
          players={room.players}
          selfId={selfId}
          strictness={room.settings.strictness}
          initialColorHex={me?.colorHex ?? null}
          onSaveColor={onSaveColor}
          onClose={() => setScannerMode(null)}
        />
      )}

      {instructionsOpen && (
        <InstructionsModal onClose={() => setInstructionsOpen(false)} />
      )}
    </div>
  );
}
