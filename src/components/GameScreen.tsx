import {
  Camera,
  Flag,
  Flashlight,
  FlashlightOff,
  RotateCw,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { poseDetector } from '../lib/poseDetector';
import { sound } from '../lib/sound';
import {
  ConnectionQuality,
  DisputeAlert,
  FIRE_COOLDOWN_MS,
  HitProof,
  LocalSettings,
  MAG_SIZE,
  RELOAD_DURATION_MS,
  RoomState,
} from '../types';
import { DamageOverlay } from './DamageOverlay';
import { TacticalPistol } from './TacticalPistol';

interface GameScreenProps {
  mode: 'multiplayer' | 'practice';
  room: RoomState | null;
  selfId: string;
  isHost: boolean;
  localSettings: LocalSettings;
  selfQuality: ConnectionQuality;
  activeHitProof: HitProof | null;
  disputeAlerts: DisputeAlert[];
  onDismissHitProof: () => void;
  onDisputeHit: (hitId: string) => void;
  onResolveDispute: (hitId: string, undo: boolean) => void;
  onShotFired: () => void;
  onHitClaim: (targetId: string, snapshotDataUrl?: string) => void;
  onEndMatch?: () => void;
  onLeave: () => void;
}

interface ReticleState {
  kind: 'idle' | 'checking' | 'hit' | 'miss';
  label?: string;
  seq: number;
}

interface PracticeTarget {
  id: string;
  name: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  color: string;
  hitAt: number | null;
}

function formatTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function GameScreen({
  mode,
  room,
  selfId,
  isHost,
  localSettings,
  selfQuality,
  activeHitProof,
  disputeAlerts,
  onDismissHitProof,
  onDisputeHit,
  onResolveDispute,
  onShotFired,
  onHitClaim,
  onEndMatch,
  onLeave,
}: GameScreenProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastFireAtRef = useRef<number>(0);
  const reloadTimerRef = useRef<number | null>(null);
  const reticleTimerRef = useRef<number | null>(null);
  const bloomTimerRef = useRef<number | null>(null);
  const shakeTimerRef = useRef<number | null>(null);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [simpleMode, setSimpleMode] = useState(false);

  const [ammo, setAmmo] = useState(MAG_SIZE);
  const [reloading, setReloading] = useState(false);
  const [recoilSeq, setRecoilSeq] = useState(0);
  const [flashMeta, setFlashMeta] = useState<{ rotation: number; scale: number }>({
    rotation: 0,
    scale: 1,
  });
  const [crosshairBloom, setCrosshairBloom] = useState(false);
  const [viewportShake, setViewportShake] = useState<{
    kind: 'none' | 'shot' | 'damage';
    seq: number;
  }>({ kind: 'none', seq: 0 });

  // Damage & Hit FX state
  const [hitSplashSeq, setHitSplashSeq] = useState(0);
  const [hitSplashCorner, setHitSplashCorner] = useState<0 | 1 | 2 | 3>(0);
  const [impactBurstSeq, setImpactBurstSeq] = useState(0);

  const [reticle, setReticle] = useState<ReticleState>({ kind: 'idle', seq: 0 });
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [leaveConfirm, setLeaveConfirm] = useState(false);

  // Practice mode state
  const [practiceView, setPracticeView] = useState<'targets' | 'camera'>('targets');
  const [practiceScore, setPracticeScore] = useState(0);
  const [practiceShots, setPracticeShots] = useState(0);
  const [practiceHp, setPracticeHp] = useState(100);
  const [practiceTargets, setPracticeTargets] = useState<PracticeTarget[]>([
    { id: 't1', name: 'Red', x: 30, y: 38, vx: 0.42, vy: 0.14, color: '#C81E2B', hitAt: null },
    { id: 't2', name: 'Blue', x: 68, y: 48, vx: -0.36, vy: 0.18, color: '#2A63C9', hitAt: null },
    { id: 't3', name: 'Green', x: 50, y: 30, vx: 0.28, vy: -0.15, color: '#2D8A57', hitAt: null },
  ]);

  const [displayTimeSec, setDisplayTimeSec] = useState<number>(
    room?.timeRemainingSec ?? 0
  );
  const [respawnCountdown, setRespawnCountdown] = useState<number | null>(null);

  const me = useMemo(
    () => room?.players.find((p) => p.id === selfId) ?? null,
    [room, selfId]
  );

  const prevHpRef = useRef<number | null>(me?.hp ?? null);

  const triggerShake = useCallback((kind: 'shot' | 'damage') => {
    if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
    setViewportShake((prev) => ({ kind, seq: prev.seq + 1 }));
    shakeTimerRef.current = window.setTimeout(
      () => setViewportShake((prev) => ({ kind: 'none', seq: prev.seq })),
      kind === 'damage' ? 210 : 100
    );
  }, []);

  const triggerIncomingHitFx = useCallback(() => {
    setHitSplashCorner(Math.floor(Math.random() * 4) as 0 | 1 | 2 | 3);
    setHitSplashSeq((s) => s + 1);
    triggerShake('damage');
  }, [triggerShake]);

  // Ensure AudioContext unlocks cleanly on very first pointer/touch inside GameScreen
  useEffect(() => {
    const unlock = () => sound.unlock();
    window.addEventListener('pointerdown', unlock, { once: true, passive: true });
    window.addEventListener('touchstart', unlock, { once: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
    };
  }, []);

  // Detect HP drop for asymmetric corner splash + shake + visceral audio + haptic
  useEffect(() => {
    if (!me) return;
    if (prevHpRef.current !== null && me.hp < prevHpRef.current) {
      triggerIncomingHitFx();
      if (me.hp <= 0) {
        sound.playEliminated();
        navigator.vibrate?.([120, 60, 180]);
      } else {
        sound.playDamage();
        navigator.vibrate?.([80, 40, 80]);
      }
    }
    prevHpRef.current = me.hp;
  }, [me?.hp, me, triggerIncomingHitFx]);

  // Local timer tick synced from Host
  useEffect(() => {
    if (mode !== 'multiplayer' || !room || room.settings.durationSec === 0) return;

    const updateTick = () => {
      const elapsedSec = Math.max(0, (Date.now() - room.lastSyncAt) / 1000);
      setDisplayTimeSec(Math.max(0, room.timeRemainingSec - elapsedSec));
    };

    updateTick();
    const id = window.setInterval(updateTick, 250);
    return () => window.clearInterval(id);
  }, [mode, room]);

  // Respawn countdown when knocked out with respawn enabled
  useEffect(() => {
    if (!me || me.alive || !me.respawnAt) {
      setRespawnCountdown(null);
      return;
    }

    const update = () => {
      const remaining = Math.ceil((me.respawnAt! - Date.now()) / 1000);
      setRespawnCountdown(Math.max(0, remaining));
    };

    update();
    const id = window.setInterval(update, 250);
    return () => window.clearInterval(id);
  }, [me, me?.alive, me?.respawnAt]);

  // Moving virtual targets animation for Practice Mode
  useEffect(() => {
    if (mode !== 'practice' || practiceView !== 'targets') return;
    let rafId = 0;
    let lastTs = performance.now();

    const step = (now: number) => {
      const dt = Math.min(48, now - lastTs) / 16.67;
      lastTs = now;

      setPracticeTargets((prev) =>
        prev.map((t) => {
          let nx = t.x + t.vx * dt;
          let ny = t.y + t.vy * dt;
          let vx = t.vx;
          let vy = t.vy;

          if (nx < 16 || nx > 84) {
            vx = -vx;
            nx = Math.max(16, Math.min(84, nx));
          }
          if (ny < 22 || ny > 64) {
            vy = -vy;
            ny = Math.max(22, Math.min(64, ny));
          }

          const hitAt = t.hitAt && now - t.hitAt < 500 ? t.hitAt : null;
          return { ...t, x: nx, y: ny, vx, vy, hitAt };
        })
      );

      rafId = window.requestAnimationFrame(step);
    };

    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [mode, practiceView]);

  // Start live camera (rear preferred, ideal constraints)
  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const startCamera = async () => {
      if (
        typeof window !== 'undefined' &&
        !window.isSecureContext &&
        window.location.hostname !== 'localhost' &&
        window.location.hostname !== '127.0.0.1'
      ) {
        setCameraError(
          'Camera needs a secure HTTPS link. Open frenemy over HTTPS to play live.'
        );
        return;
      }

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError('Camera is not available on this device or browser.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }

        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as { torch?: boolean };
          setTorchSupported(Boolean(caps.torch));
        }

        void poseDetector.ensureLoaded().then((st) => {
          if (!cancelled && st === 'fallback') setSimpleMode(true);
        });
      } catch {
        if (!cancelled) {
          setCameraError(
            mode === 'practice'
              ? 'Camera permission was blocked. You can still use Moving Targets to practise.'
              : 'Camera permission was blocked. Allow camera access in your browser settings and try again.'
          );
        }
      }
    };

    void startCamera();

    return () => {
      cancelled = true;
      stopCamera();
      if (reloadTimerRef.current) window.clearTimeout(reloadTimerRef.current);
      if (reticleTimerRef.current) window.clearTimeout(reticleTimerRef.current);
      if (bloomTimerRef.current) window.clearTimeout(bloomTimerRef.current);
      if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
    };
  }, [mode, stopCamera]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const setTransientReticle = useCallback(
    (kind: 'hit' | 'miss', label?: string, ms = 680) => {
      if (reticleTimerRef.current) window.clearTimeout(reticleTimerRef.current);
      setReticle((prev) => ({ kind, label, seq: prev.seq + 1 }));
      reticleTimerRef.current = window.setTimeout(() => {
        setReticle((prev) => ({ kind: 'idle', seq: prev.seq + 1 }));
      }, ms);
    },
    []
  );

  const startReload = useCallback(() => {
    if (reloading || ammo >= MAG_SIZE) return;
    sound.unlock();
    setReloading(true);
    sound.playReload();
    if (reloadTimerRef.current) window.clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = window.setTimeout(() => {
      setAmmo(MAG_SIZE);
      setReloading(false);
      reloadTimerRef.current = null;
    }, RELOAD_DURATION_MS);
  }, [ammo, reloading]);

  // Practice-mode helper to preview all progressive injury tiers easily
  const handlePracticeTestHit = useCallback(() => {
    sound.unlock();
    setPracticeHp((prev) => {
      if (prev <= 15) {
        return 100;
      }
      const next =
        prev > 70 ? 55 : prev > 40 ? 28 : 12;
      sound.playDamage();
      navigator.vibrate?.([70, 35, 70]);
      triggerIncomingHitFx();
      return next;
    });
  }, [triggerIncomingHitFx]);

  const handleFire = useCallback(async () => {
    sound.unlock();

    if (mode === 'multiplayer' && (!me || !me.alive)) return;

    const now = Date.now();
    if (now - lastFireAtRef.current < FIRE_COOLDOWN_MS) return;

    if (reloading) return;
    if (ammo <= 0) {
      sound.playEmpty();
      startReload();
      return;
    }

    lastFireAtRef.current = now;

    // Instant zero-lag firing response + randomized muzzle fire
    const nextAmmo = ammo - 1;
    setAmmo(nextAmmo);
    setFlashMeta({
      rotation: (Math.random() - 0.5) * 50, // ±25 deg
      scale: 0.85 + Math.random() * 0.4, // 0.85x–1.25x
    });
    setRecoilSeq((s) => s + 1);
    triggerShake('shot');

    // Crosshair bloom outward (~6px) then snap cleanly back in
    setCrosshairBloom(true);
    if (bloomTimerRef.current) window.clearTimeout(bloomTimerRef.current);
    bloomTimerRef.current = window.setTimeout(() => {
      setCrosshairBloom(false);
    }, 110);

    sound.playShot();
    navigator.vibrate?.(35);

    if (nextAmmo === 0) {
      window.setTimeout(() => startReload(), 180);
    }

    // Practice Mode (virtual moving targets)
    if (mode === 'practice' && practiceView === 'targets') {
      setPracticeShots((s) => s + 1);
      const hitIdx = practiceTargets.findIndex((t) => {
        const dx = t.x - 50;
        const dy = t.y - 50;
        return Math.hypot(dx, dy) <= 13;
      });
      if (hitIdx >= 0) {
        const target = practiceTargets[hitIdx];
        sound.playHit();
        setImpactBurstSeq((s) => s + 1);
        setPracticeScore((s) => s + 1);
        setTransientReticle('hit', `Hit ${target.name}`);
        const hitTime = performance.now();
        setPracticeTargets((prev) =>
          prev.map((t, i) =>
            i === hitIdx
              ? {
                  ...t,
                  hitAt: hitTime,
                  x: 20 + Math.random() * 60,
                  y: 26 + Math.random() * 32,
                }
              : t
          )
        );
      } else {
        sound.playMiss();
        setTransientReticle('miss', 'Miss');
      }
      return;
    }

    const video = videoRef.current;
    const frame = video ? poseDetector.captureFrame(video) : null;

    if (mode === 'practice') {
      setPracticeShots((s) => s + 1);
      if (!video || !frame) {
        sound.playMiss();
        setTransientReticle('miss', 'Camera not ready');
        return;
      }
      setReticle((prev) => ({ kind: 'checking', seq: prev.seq + 1 }));
      const check = await poseDetector.detectPersonOnly(video);
      setSimpleMode(check.usedFallback);
      if (check.found) {
        sound.playHit();
        setImpactBurstSeq((s) => s + 1);
        setPracticeScore((s) => s + 1);
        setTransientReticle('hit', 'Person detected');
      } else {
        sound.playMiss();
        setTransientReticle(
          'miss',
          check.usedFallback ? 'Simple Color Mode' : 'No person in sights'
        );
      }
      return;
    }

    onShotFired();

    if (!frame || !room) {
      sound.playMiss();
      setTransientReticle('miss', 'Camera not ready');
      return;
    }

    const candidates = room.players.filter(
      (p) => p.id !== selfId && p.alive && Boolean(p.hsv)
    );

    if (candidates.length === 0) {
      sound.playMiss();
      setTransientReticle('miss', 'No targets left');
      return;
    }

    setReticle((prev) => ({ kind: 'checking', seq: prev.seq + 1 }));

    const result = await poseDetector.analyzeFrame(
      frame,
      candidates,
      room.settings.strictness,
      true
    );
    setSimpleMode(result.usedFallback);

    if (result.hit && result.matchedPlayer) {
      sound.playHit();
      setImpactBurstSeq((s) => s + 1);
      setTransientReticle('hit', `Hit ${result.matchedPlayer.nickname}`, 850);
      onHitClaim(result.matchedPlayer.id, result.snapshotDataUrl);
    } else {
      sound.playMiss();
      setTransientReticle('miss', result.message, 750);
    }
  }, [
    ammo,
    me,
    mode,
    onHitClaim,
    onShotFired,
    practiceTargets,
    practiceView,
    reloading,
    room,
    selfId,
    setTransientReticle,
    startReload,
    triggerShake,
  ]);

  const sortedPlayers = useMemo(() => {
    if (!room) return [];
    return [...room.players].sort(
      (a, b) => b.kills - a.kills || b.hp - a.hp || b.hits - a.hits
    );
  }, [room]);

  const hpPercent =
    mode === 'multiplayer'
      ? me
        ? Math.max(0, Math.min(100, (me.hp / me.maxHp) * 100))
        : 100
      : practiceHp;
  const isDangerHp = hpPercent <= 40;
  const isLeftHanded = localSettings.leftHanded;

  const qualityDotClass =
    selfQuality === 'reconnecting'
      ? 'bg-[#C81E2B]'
      : selfQuality === 'weak'
        ? 'bg-[#C8CBD2]'
        : 'bg-white';

  const fireShutter = (
    <button
      type="button"
      onClick={() => void handleFire()}
      disabled={mode === 'multiplayer' && (!me || !me.alive)}
      className="flex h-[78px] w-[78px] shrink-0 items-center justify-center rounded-full border-[3px] border-[#C81E2B] bg-[#0D0D0F]/45 text-[11px] font-extrabold tracking-[0.16em] text-white uppercase backdrop-blur-[2px] transition-transform active:scale-92 disabled:opacity-35"
      aria-label="Fire"
    >
      <span className="flex h-[62px] w-[62px] items-center justify-center rounded-full bg-[#C81E2B] shadow-[0_0_24px_rgba(200,30,43,0.45)]">
        Fire
      </span>
    </button>
  );

  const ammoAndReload = (alignRight: boolean) => (
    <div
      className={`flex flex-col gap-2.5 ${
        alignRight ? 'items-end' : 'items-start'
      }`}
    >
      <div className="flex items-center gap-3">
        {!alignRight && (
          <button
            type="button"
            onClick={startReload}
            disabled={reloading || ammo >= MAG_SIZE}
            className="inline-flex min-h-[40px] items-center gap-1.5 text-[12px] font-bold tracking-[0.08em] text-white uppercase drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)] disabled:opacity-50"
          >
            <RotateCw
              className={`h-3.5 w-3.5 shrink-0 ${reloading ? 'animate-spin' : ''}`}
              strokeWidth={2.2}
            />
            <span>{reloading ? 'Reloading' : 'Reload'}</span>
          </button>
        )}

        {torchSupported && (
          <button
            type="button"
            onClick={() => void toggleTorch()}
            className="flex h-10 w-10 items-center justify-center text-white drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)]"
            aria-label="Toggle flashlight"
          >
            {torchOn ? (
              <FlashlightOff className="h-4.5 w-4.5" strokeWidth={1.9} />
            ) : (
              <Flashlight className="h-4.5 w-4.5" strokeWidth={1.9} />
            )}
          </button>
        )}

        {alignRight && (
          <button
            type="button"
            onClick={startReload}
            disabled={reloading || ammo >= MAG_SIZE}
            className="inline-flex min-h-[40px] items-center gap-1.5 text-[12px] font-bold tracking-[0.08em] text-white uppercase drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)] disabled:opacity-50"
          >
            <RotateCw
              className={`h-3.5 w-3.5 shrink-0 ${reloading ? 'animate-spin' : ''}`}
              strokeWidth={2.2}
            />
            <span>{reloading ? 'Reloading' : 'Reload'}</span>
          </button>
        )}
      </div>

      {/* Crisp minimal ammo ticks directly over scrim */}
      <div className="flex items-center gap-1.5 drop-shadow-[0_1px_4px_rgba(0,0,0,0.9)]">
        <span className="mr-1 font-mono text-[13px] font-bold tabular-nums text-white">
          {ammo}
        </span>
        {Array.from({ length: MAG_SIZE }).map((_, i) => (
          <span
            key={i}
            className={`h-3 w-[3px] transition-colors ${
              i < ammo ? 'bg-white' : 'bg-white/25'
            }`}
          />
        ))}
      </div>
    </div>
  );

  const shakeClass =
    viewportShake.kind === 'damage'
      ? 'animate-damage-shake'
      : viewportShake.kind === 'shot'
        ? 'animate-screen-shake'
        : '';

  const tickOffset = crosshairBloom ? 6 : 0;

  return (
    <div className="match-lock fixed inset-0 z-40 h-[100dvh] w-full max-w-full overflow-hidden bg-[#0D0D0F] text-white select-none">
      {/* Shaking Gameplay Viewport Layer (Camera + Virtual Targets + Pistol) */}
      <div
        key={`shake-${viewportShake.seq}`}
        className={`relative h-full w-full ${shakeClass}`}
      >
        {/* Live Camera Feed */}
        {!cameraError ? (
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center bg-[#141417] px-6 text-center">
            <Camera className="mb-3 h-10 w-10 text-white/40" strokeWidth={1.5} />
            <p className="max-w-xs text-sm leading-relaxed text-white/80">
              {cameraError}
            </p>
          </div>
        )}

        {/* Practice Mode Virtual Moving Targets */}
        {mode === 'practice' && practiceView === 'targets' && (
          <div className="pointer-events-none fixed inset-0 z-10 overflow-hidden">
            {practiceTargets.map((t) => (
              <div
                key={t.id}
                className="absolute -translate-x-1/2 -translate-y-1/2 transition-transform duration-100"
                style={{ left: `${t.x}%`, top: `${t.y}%` }}
              >
                <div
                  className="flex h-20 w-20 flex-col items-center justify-center rounded-full border-2 border-white/95"
                  style={{
                    backgroundColor: t.color,
                    opacity: t.hitAt ? 0.3 : 0.9,
                  }}
                >
                  <span className="text-[11px] font-bold tracking-[0.06em] text-white uppercase">
                    {t.name}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Realistic First-Person Tactical Pistol & Muzzle Fire System */}
        <TacticalPistol
          shotSeq={recoilSeq}
          flashRotation={flashMeta.rotation}
          flashScale={flashMeta.scale}
        />
      </div>

      {/* Subtle top & bottom scrim gradients strictly along edges */}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-12 h-28 bg-gradient-to-b from-black/70 via-black/28 to-transparent" />
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-12 h-44 bg-gradient-to-t from-black/75 via-black/30 to-transparent" />

      {/* Progressive Corner/Edge Blood Splatter + Hit Splash + Impact Burst (strictly below HUD) */}
      <DamageOverlay
        hpPercent={hpPercent}
        enabled={localSettings.hitFxEnabled}
        hitSplashSeq={hitSplashSeq}
        hitSplashCorner={hitSplashCorner}
        impactBurstSeq={impactBurstSeq}
      />

      {/* Reconnecting text banner */}
      {mode === 'multiplayer' && !isHost && selfQuality === 'reconnecting' && (
        <div className="fixed top-16 left-1/2 z-30 -translate-x-1/2 text-[12px] font-bold tracking-[0.1em] text-[#FF8C94] uppercase drop-shadow-[0_1px_6px_rgba(0,0,0,0.9)]">
          Reconnecting...
        </div>
      )}

      {/* Top HUD — guaranteed left/right safe padding (never clips at 360px) */}
      <header className="hud-safe-top hud-safe-x fixed inset-x-0 top-0 z-30 flex w-full max-w-full min-w-0 items-center justify-between gap-2">
        {mode === 'multiplayer' && me ? (
          <div className="flex min-w-0 items-center gap-3.5 drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)]">
            <div className="flex items-center gap-2">
              <span
                className="h-2 w-2 shrink-0 rounded-full bg-[#C81E2B]"
                aria-hidden="true"
              />
              <span
                className={`font-mono text-[15px] font-bold tabular-nums ${
                  isDangerHp ? 'text-[#FF6B77]' : 'text-white'
                }`}
              >
                {me.hp}
              </span>
              <div className="h-[2px] w-14 overflow-hidden bg-white/30 sm:w-24">
                <div
                  className={`h-full transition-all duration-200 ${
                    isDangerHp ? 'bg-[#C81E2B]' : 'bg-white'
                  }`}
                  style={{ width: `${hpPercent}%` }}
                />
              </div>
            </div>

            {room && room.settings.durationSec > 0 && (
              <span className="shrink-0 font-mono text-[13px] font-semibold tabular-nums text-white/95">
                {formatTimer(displayTimeSec)}
              </span>
            )}
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-2.5 drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)]">
            <span className="shrink-0 font-mono text-[13px] font-bold tabular-nums text-white">
              {practiceScore}/{practiceShots}
            </span>
            <div className="flex items-center gap-2.5 text-[11px] font-bold tracking-[0.08em] uppercase">
              <button
                type="button"
                onClick={() => setPracticeView('targets')}
                className={`min-h-[36px] border-b-2 transition-colors ${
                  practiceView === 'targets'
                    ? 'border-white text-white'
                    : 'border-transparent text-white/55'
                }`}
              >
                Targets
              </button>
              <button
                type="button"
                onClick={() => setPracticeView('camera')}
                className={`min-h-[36px] border-b-2 transition-colors ${
                  practiceView === 'camera'
                    ? 'border-white text-white'
                    : 'border-transparent text-white/55'
                }`}
              >
                Camera
              </button>
            </div>
          </div>
        )}

        <div className="flex shrink-0 items-center gap-2.5 drop-shadow-[0_1px_6px_rgba(0,0,0,0.85)]">
          {mode === 'practice' && (
            <button
              type="button"
              onClick={handlePracticeTestHit}
              className="min-h-[36px] border-b border-white/55 px-0.5 text-[11px] font-bold tracking-[0.08em] text-white/90 uppercase transition-colors hover:border-[#C81E2B] hover:text-[#FF8C94]"
            >
              {practiceHp <= 15 ? 'Reset HP' : 'Test Hit'}
            </button>
          )}

          {mode === 'multiplayer' && (
            <>
              <span
                className={`h-1.5 w-1.5 rounded-full ${qualityDotClass}`}
                title={
                  selfQuality === 'good'
                    ? 'Connection good'
                    : selfQuality === 'weak'
                      ? 'Connection weak'
                      : 'Reconnecting'
                }
              />
              <button
                type="button"
                onClick={() => setDrawerOpen((prev) => !prev)}
                className="flex h-10 w-10 items-center justify-center text-white"
                aria-label="Scoreboard"
              >
                <Users className="h-[18px] w-[18px]" strokeWidth={1.9} />
              </button>
            </>
          )}

          {leaveConfirm ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setLeaveConfirm(false);
                  stopCamera();
                  onLeave();
                }}
                className="min-h-[36px] border-b-2 border-[#C81E2B] px-1 text-[11px] font-bold tracking-[0.1em] text-[#FF8C94] uppercase"
              >
                Exit
              </button>
              <button
                type="button"
                onClick={() => setLeaveConfirm(false)}
                className="flex h-9 w-9 items-center justify-center text-white/80"
                aria-label="Cancel exit"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setLeaveConfirm(true)}
              className="min-h-[40px] px-0.5 text-[11px] font-bold tracking-[0.12em] text-white/90 uppercase"
            >
              Leave
            </button>
          )}
        </div>
      </header>

      {/* Practice Mode HP Indicator (only when damaged so user sees exact injury tier) */}
      {mode === 'practice' && practiceHp < 100 && (
        <div className="pointer-events-none hud-safe-x fixed top-[60px] left-0 z-25 flex items-center gap-2 drop-shadow-[0_1px_6px_rgba(0,0,0,0.9)]">
          <span
            className="h-2 w-2 rounded-full bg-[#C81E2B]"
            aria-hidden="true"
          />
          <span className="font-mono text-[12px] font-bold tabular-nums text-[#FF8C94]">
            {practiceHp} HP
          </span>
        </div>
      )}

      {/* Simple Color Mode subtle text */}
      {simpleMode && (
        <div className="pointer-events-none hud-safe-x fixed top-[82px] left-0 z-20 text-[10px] font-semibold tracking-[0.12em] text-white/75 uppercase drop-shadow">
          Simple Color Mode
        </div>
      )}

      {/* Center Minimalist Precision Reticle with Bloom on Fire */}
      <div className="pointer-events-none fixed top-1/2 left-1/2 z-20 -translate-x-1/2 -translate-y-1/2">
        <svg
          width="72"
          height="72"
          viewBox="0 0 72 72"
          fill="none"
          className={`transition-transform duration-100 ${
            reticle.kind === 'checking' ? 'scale-92 opacity-85' : 'scale-100'
          }`}
          aria-hidden="true"
        >
          <circle
            cx="36"
            cy="36"
            r="16"
            stroke={reticle.kind === 'hit' ? '#C81E2B' : 'rgba(255,255,255,0.86)'}
            strokeWidth={reticle.kind === 'hit' ? '1.8' : '1.2'}
            className="transition-all duration-100"
          />
          {/* Top Tick */}
          <line
            x1="36"
            y1={11 - tickOffset}
            x2="36"
            y2={19 - tickOffset}
            stroke={reticle.kind === 'hit' ? '#C81E2B' : 'rgba(255,255,255,0.92)'}
            strokeWidth="1.6"
            strokeLinecap="square"
            className="transition-all duration-100"
          />
          {/* Bottom Tick */}
          <line
            x1="36"
            y1={53 + tickOffset}
            x2="36"
            y2={61 + tickOffset}
            stroke={reticle.kind === 'hit' ? '#C81E2B' : 'rgba(255,255,255,0.92)'}
            strokeWidth="1.6"
            strokeLinecap="square"
            className="transition-all duration-100"
          />
          {/* Left Tick */}
          <line
            x1={11 - tickOffset}
            y1="36"
            x2={19 - tickOffset}
            y2="36"
            stroke={reticle.kind === 'hit' ? '#C81E2B' : 'rgba(255,255,255,0.92)'}
            strokeWidth="1.6"
            strokeLinecap="square"
            className="transition-all duration-100"
          />
          {/* Right Tick */}
          <line
            x1={53 + tickOffset}
            y1="36"
            x2={61 + tickOffset}
            y2="36"
            stroke={reticle.kind === 'hit' ? '#C81E2B' : 'rgba(255,255,255,0.92)'}
            strokeWidth="1.6"
            strokeLinecap="square"
            className="transition-all duration-100"
          />
          <circle
            cx="36"
            cy="36"
            r="2"
            fill={reticle.kind === 'hit' ? '#C81E2B' : '#FFFFFF'}
          />
        </svg>

        {reticle.kind === 'miss' && (
          <span
            key={`miss-${reticle.seq}`}
            className="animate-reticle-pop absolute top-1/2 left-1/2 h-14 w-14 rounded-full border border-white/60"
          />
        )}

        {reticle.label && reticle.kind !== 'idle' && (
          <div
            key={`lbl-${reticle.seq}`}
            className={`mt-1 whitespace-nowrap text-center text-[11px] font-bold tracking-[0.08em] uppercase drop-shadow-[0_1px_6px_rgba(0,0,0,0.95)] ${
              reticle.kind === 'hit' ? 'text-[#FF8C94]' : 'text-white/90'
            }`}
          >
            {reticle.label}
          </div>
        )}
      </div>

      {/* Host Dispute Prompt */}
      {isHost && disputeAlerts.length > 0 && (
        <div className="fixed top-[68px] left-1/2 z-30 w-[calc(100%-32px)] max-w-sm -translate-x-1/2 border-t-2 border-[#C81E2B] bg-[#FAFAFB] px-4 py-3.5 text-[#0D0D0F] shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-bold tracking-[0.12em] text-[#C81E2B] uppercase">
                Hit disputed
              </p>
              <p className="mt-1 text-[13px] leading-snug text-[#0D0D0F]">
                <strong>{disputeAlerts[0].targetName}</strong> disputed a hit by{' '}
                <strong>{disputeAlerts[0].attackerName}</strong>.
              </p>
            </div>
            {disputeAlerts[0].snapshotDataUrl && (
              <img
                src={disputeAlerts[0].snapshotDataUrl}
                alt="Disputed shot"
                className="h-12 w-16 shrink-0 bg-black object-cover"
              />
            )}
          </div>
          <div className="mt-3 flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onResolveDispute(disputeAlerts[0].hitId, true)}
              className="min-h-[40px] flex-1 rounded-[6px] bg-[#0D0D0F] text-[12px] font-bold text-white"
            >
              Undo Hit
            </button>
            <button
              type="button"
              onClick={() => onResolveDispute(disputeAlerts[0].hitId, false)}
              className="min-h-[40px] flex-1 rounded-[6px] border border-[#0D0D0F] bg-transparent text-[12px] font-semibold text-[#0D0D0F]"
            >
              Keep Hit
            </button>
          </div>
        </div>
      )}

      {/* Hit Proof Strip */}
      {activeHitProof && me && me.alive && (
        <div className="animate-slide-up fixed top-16 left-1/2 z-30 flex w-[calc(100%-32px)] max-w-xs -translate-x-1/2 items-center gap-3 border-t-2 border-[#C81E2B] bg-[#FAFAFB] p-3 text-[#0D0D0F] shadow-xl">
          {activeHitProof.snapshotDataUrl && (
            <img
              src={activeHitProof.snapshotDataUrl}
              alt="Shot proof"
              className="h-14 w-18 shrink-0 bg-black object-cover"
            />
          )}
          <div className="min-w-0 flex-1">
            <p className="text-[12px] font-bold text-[#C81E2B]">
              Hit by {activeHitProof.attackerName}
            </p>
            <p className="font-mono text-[11px] tabular-nums text-[#5D6068]">
              -{activeHitProof.damage} HP · {activeHitProof.newHp} left
            </p>
            <div className="mt-1">
              {!activeHitProof.disputed ? (
                <button
                  type="button"
                  onClick={() => onDisputeHit(activeHitProof.hitId)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0D0D0F] underline underline-offset-2"
                >
                  <Flag className="h-3 w-3" />
                  <span>Dispute</span>
                </button>
              ) : (
                <span className="text-[11px] font-medium text-[#5D6068]">
                  Sent to host
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onDismissHitProof}
            className="flex h-8 w-8 shrink-0 items-center justify-center text-[#5D6068]"
            aria-label="Close hit proof"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Bottom Controls Bar — guaranteed left/right safe padding (never clips at 360px) */}
      <div className="hud-safe-bottom hud-safe-x fixed inset-x-0 bottom-0 z-30 flex w-full max-w-full min-w-0 items-end justify-between gap-2">
        {isLeftHanded ? (
          <>
            {fireShutter}
            {ammoAndReload(true)}
          </>
        ) : (
          <>
            {ammoAndReload(false)}
            {fireShutter}
          </>
        )}
      </div>

      {/* Scoreboard Drawer — Zero-Card Flat Sheet */}
      {drawerOpen && mode === 'multiplayer' && room && (
        <div
          className="fixed inset-0 z-40 flex items-end justify-center bg-black/55"
          onClick={() => setDrawerOpen(false)}
        >
          <div
            className="animate-slide-up hud-safe-bottom hud-safe-x w-full max-w-md bg-[#FAFAFB] pt-5 text-[#0D0D0F]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[#E5E6EA] pb-3">
              <h3 className="text-[11px] font-bold tracking-[0.12em] text-[#5D6068] uppercase">
                Live standings
              </h3>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="flex h-10 w-10 items-center justify-center text-[#5D6068]"
                aria-label="Close standings"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="divide-y divide-[#E5E6EA]">
              {sortedPlayers.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between py-3 text-[13px]"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className="h-3 w-3 shrink-0 rounded-full border border-black/15"
                      style={{ backgroundColor: p.colorHex ?? '#D4D4D8' }}
                    />
                    <span
                      className={`truncate font-semibold ${
                        !p.alive ? 'line-through text-[#8B8E96]' : ''
                      }`}
                    >
                      {p.nickname}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-4 font-mono text-[12px] tabular-nums text-[#5D6068]">
                    <span>{p.kills} KO</span>
                    <span className="font-bold text-[#0D0D0F]">{p.hp} HP</span>
                  </div>
                </div>
              ))}
            </div>
            {isHost && onEndMatch && (
              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  onEndMatch();
                }}
                className="mt-5 h-12 w-full rounded-[6px] bg-[#0D0D0F] text-[13px] font-bold text-white"
              >
                End Match Now
              </button>
            )}
          </div>
        </div>
      )}

      {/* Knocked Out / Respawn Overlay */}
      {mode === 'multiplayer' && me && !me.alive && room && (
        <div className="fixed inset-0 z-35 flex w-full max-w-full flex-col justify-center bg-[#FAFAFB]/96 px-5 text-[#0D0D0F] backdrop-blur-sm">
          <div className="mx-auto w-full max-w-md min-w-0">
            <p className="text-[11px] font-bold tracking-[0.14em] text-[#C81E2B] uppercase">
              {respawnCountdown !== null ? 'Knocked out' : 'Eliminated'}
            </p>
            <h2 className="mt-1.5 break-words text-[2rem] font-extrabold leading-[1.08] tracking-[-0.03em]">
              {activeHitProof?.targetId === selfId
                ? `Got by ${activeHitProof.attackerName}`
                : 'You are out'}
            </h2>

            {respawnCountdown !== null && (
              <p className="mt-2 font-mono text-[14px] font-semibold tabular-nums text-[#5D6068]">
                Back in {respawnCountdown}s
              </p>
            )}

            {activeHitProof?.targetId === selfId &&
              activeHitProof.snapshotDataUrl && (
                <img
                  src={activeHitProof.snapshotDataUrl}
                  alt="Elimination proof"
                  className="mt-5 h-36 w-full max-w-[240px] bg-black object-cover"
                />
              )}

            <div className="mt-6 divide-y divide-[#E5E6EA] border-t border-b border-[#E5E6EA] text-[13px]">
              {sortedPlayers.slice(0, 5).map((p) => (
                <div
                  key={p.id}
                  className="flex items-center justify-between py-2.5"
                >
                  <span className="truncate font-semibold text-[#0D0D0F]">
                    {p.nickname}
                  </span>
                  <span className="shrink-0 font-mono text-[12px] tabular-nums text-[#5D6068]">
                    {p.kills} KO · {p.hp} HP
                  </span>
                </div>
              ))}
            </div>

            <div className="mt-5 flex flex-col gap-2.5">
              {activeHitProof?.targetId === selfId && !activeHitProof.disputed && (
                <button
                  type="button"
                  onClick={() => onDisputeHit(activeHitProof.hitId)}
                  className="min-h-[44px] w-full rounded-[6px] border border-[#0D0D0F] bg-transparent text-[13px] font-semibold text-[#0D0D0F]"
                >
                  Dispute Hit
                </button>
              )}

              {isHost && onEndMatch && (
                <button
                  type="button"
                  onClick={onEndMatch}
                  className="min-h-[46px] w-full rounded-[6px] bg-[#0D0D0F] text-[13px] font-bold text-white"
                >
                  End Match
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
