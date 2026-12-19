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
import { CapturedShotFrame, poseDetector } from '../lib/poseDetector';
import { sound } from '../lib/sound';
import { getEffectiveWeapon, getWeaponSpec } from '../lib/weapons';
import {
  ConnectionQuality,
  DisputeAlert,
  GameMode,
  HitProof,
  LocalSettings,
  PlayerState,
  RoomState,
  WeaponId,
} from '../types';
import { DamageOverlay } from './DamageOverlay';
import { TacticalPistol, TacticalPistolHandle } from './TacticalPistol';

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
  onHitClaim: (
    targetId: string,
    shotId?: string,
    meta?: { weapon?: WeaponId; crit?: boolean }
  ) => void;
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

type QueuedShot =
  | {
      kind: 'practice-camera';
      frame: CapturedShotFrame;
    }
  | {
      kind: 'multiplayer';
      frame: CapturedShotFrame;
      shotId: string;
      strictness: NonNullable<RoomState>['settings']['strictness'];
      candidates: RoomState['players'];
      matchMode: GameMode;
      weapon: WeaponId;
    };

const MAX_PENDING_SHOTS = 3;

function isFriendlyTarget(
  self: PlayerState | null,
  target: PlayerState,
  matchMode: GameMode
): boolean {
  if (!self) return false;
  if (matchMode === 'teams') {
    return Boolean(self.team && target.team && self.team === target.team);
  }
  if (matchMode === 'juggernaut') {
    return !self.isBoss && !target.isBoss;
  }
  return false;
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
  const shakeLayerRef = useRef<HTMLDivElement | null>(null);
  const lastFireAtRef = useRef<number>(0);
  const reloadTimerRef = useRef<number | null>(null);
  const reticleTimerRef = useRef<number | null>(null);
  const bloomTimerRef = useRef<number | null>(null);
  const shakeTimerRef = useRef<number | null>(null);
  const autoReloadTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const reacquiringRef = useRef(false);
  const reacquireCountRef = useRef(0);
  const shotQueueRef = useRef<QueuedShot[]>([]);
  const processingQueueRef = useRef(false);

  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraNeedsTap, setCameraNeedsTap] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [simpleMode, setSimpleMode] = useState(false);
  const [zoomLevel, setZoomLevel] = useState<1 | 2 | 3>(1);
  const [digitalZoom, setDigitalZoom] = useState<1 | 2 | 3>(1);
  const hwZoomSupportedRef = useRef(false);
  const hwZoomMinRef = useRef(1);
  const hwZoomMaxRef = useRef(1);
  const [isShortLandscape, setIsShortLandscape] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth > window.innerHeight && window.innerHeight <= 540;
  });
  const [aimLock, setAimLock] = useState<'none' | 'enemy' | 'teammate'>('none');

  const pistolRef = useRef<TacticalPistolHandle | null>(null);
  const tickTopRef = useRef<SVGGElement | null>(null);
  const tickBottomRef = useRef<SVGGElement | null>(null);
  const tickLeftRef = useRef<SVGGElement | null>(null);
  const tickRightRef = useRef<SVGGElement | null>(null);
  const captureRafRef = useRef<number | null>(null);
  const captureTimeoutRef = useRef<number | null>(null);
  const sprayIntervalRef = useRef<number | null>(null);
  const sprayingRef = useRef(false);
  const [ammo, setAmmo] = useState(20);
  const [reloading, setReloading] = useState(false);
  const ammoRef = useRef(20);
  const reloadingRef = useRef(false);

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

  const matchMode: GameMode =
    mode === 'multiplayer' ? (room?.settings.mode ?? 'ffa') : 'ffa';
  const effectiveWeapon: WeaponId = getEffectiveWeapon(
    mode === 'multiplayer' ? me?.weapon : 'pistol',
    matchMode
  );
  const weaponSpec = getWeaponSpec(
    mode === 'multiplayer' ? me?.weapon : 'pistol',
    matchMode
  );
  const reticleDiameterPx = isShortLandscape
    ? weaponSpec.reticleLandscapePx
    : weaponSpec.reticlePortraitPx;
  const reticleSvgSizePx = Math.round((reticleDiameterPx / 88) * 140);

  // Track short landscape orientation for dynamic reticle sizing
  useEffect(() => {
    const updateOrientation = () => {
      setIsShortLandscape(
        window.innerWidth > window.innerHeight && window.innerHeight <= 540
      );
    };
    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);
    return () => {
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
    };
  }, []);

  // Sync magazine capacity when weapon changes (e.g. entering Sniper mode)
  useEffect(() => {
    if (reloadTimerRef.current) {
      window.clearTimeout(reloadTimerRef.current);
      reloadTimerRef.current = null;
    }
    if (autoReloadTimerRef.current) {
      window.clearTimeout(autoReloadTimerRef.current);
      autoReloadTimerRef.current = null;
    }
    reloadingRef.current = false;
    setReloading(false);
    ammoRef.current = weaponSpec.magSize;
    setAmmo(weaponSpec.magSize);
  }, [weaponSpec.id, weaponSpec.magSize]);

  // Live refs so camera effect stays strictly mount-only and rapid shots never read stale state
  const modeRef = useRef(mode);
  const roomRef = useRef(room);
  const meRef = useRef(me);
  const selfIdRef = useRef(selfId);
  const matchModeRef = useRef(matchMode);
  const weaponRef = useRef(effectiveWeapon);
  const weaponSpecRef = useRef(weaponSpec);
  const digitalZoomRef = useRef(digitalZoom);
  const reticleDiameterRef = useRef(reticleDiameterPx);
  const practiceViewRef = useRef(practiceView);
  const practiceTargetsRef = useRef(practiceTargets);
  const onShotFiredRef = useRef(onShotFired);
  const onHitClaimRef = useRef(onHitClaim);
  const leavingRef = useRef(false);

  useEffect(() => {
    modeRef.current = mode;
    roomRef.current = room;
    meRef.current = me;
    selfIdRef.current = selfId;
    matchModeRef.current = matchMode;
    weaponRef.current = effectiveWeapon;
    weaponSpecRef.current = weaponSpec;
    digitalZoomRef.current = digitalZoom;
    reticleDiameterRef.current = reticleDiameterPx;
    practiceViewRef.current = practiceView;
    practiceTargetsRef.current = practiceTargets;
    onShotFiredRef.current = onShotFired;
    onHitClaimRef.current = onHitClaim;
  }, [
    mode,
    room,
    me,
    selfId,
    matchMode,
    effectiveWeapon,
    weaponSpec,
    digitalZoom,
    reticleDiameterPx,
    practiceView,
    practiceTargets,
    onShotFired,
    onHitClaim,
  ]);

  const prevHpRef = useRef<number | null>(me?.hp ?? null);

  const triggerShake = useCallback((kind: 'shot' | 'damage') => {
    const el = shakeLayerRef.current;
    if (!el) return;
    if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
    el.classList.remove('animate-screen-shake', 'animate-damage-shake');
    // Force reflow on the isolated z-20 transparent overlay ONLY (never touches <video>)
    void el.offsetWidth;
    el.classList.add(kind === 'damage' ? 'animate-damage-shake' : 'animate-screen-shake');
    shakeTimerRef.current = window.setTimeout(() => {
      el.classList.remove('animate-screen-shake', 'animate-damage-shake');
    }, kind === 'damage' ? 210 : 100);
  }, []);

  const triggerIncomingHitFx = useCallback(() => {
    setHitSplashCorner(Math.floor(Math.random() * 4) as 0 | 1 | 2 | 3);
    setHitSplashSeq((s) => s + 1);
    triggerShake('damage');
  }, [triggerShake]);

  // Ensure AudioContext unlocks cleanly on very first pointer/touch inside GameScreen
  useEffect(() => {
    const unlock = () => {
      try {
        sound.unlock();
      } catch {
        // Ignore audio errors
      }
    };
    window.addEventListener('pointerdown', unlock, { once: true, passive: true });
    window.addEventListener('touchstart', unlock, { once: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
    };
  }, []);

  // Detect HP drop for asymmetric corner splash + shake + visceral audio + haptic (never touches video)
  useEffect(() => {
    if (!me) return;
    if (prevHpRef.current !== null && me.hp < prevHpRef.current) {
      triggerIncomingHitFx();
      try {
        if (me.hp <= 0) {
          sound.playEliminated();
        } else {
          sound.playDamage();
        }
      } catch {
        // Ignore audio playback errors
      }
      try {
        navigator.vibrate?.(me.hp <= 0 ? [120, 60, 180] : [80, 40, 80]);
      } catch {
        // Ignore vibrate restrictions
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

  // Stop camera helper (called strictly on explicit Leave or unmount)
  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        track.onmute = null;
        track.stop();
      });
      streamRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      video.onpause = null;
      video.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
    hwZoomSupportedRef.current = false;
    setZoomLevel(1);
    setDigitalZoom(1);
  }, []);

  // Camera lifecycle strictly keyed on [mode] with 150ms release delay & 800ms auto-heal watchdog
  const startCameraRef = useRef<((isReacquire?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    leavingRef.current = false;
    reacquiringRef.current = false;
    reacquireCountRef.current = 0;

    let cancelled = false;
    let startDelayTimer: number | null = null;
    let watchdogTimer: number | null = null;

    const resumeVideoIfPaused = () => {
      const video = videoRef.current;
      const stream = streamRef.current;
      if (!video || !stream || cancelled || leavingRef.current) return;
      if (video.srcObject !== stream) {
        video.srcObject = stream;
      }
      if (video.paused || video.ended) {
        void video
          .play()
          .then(() => {
            if (!cancelled && mountedRef.current) setCameraNeedsTap(false);
          })
          .catch(() => {
            if (!cancelled && mountedRef.current && reacquireCountRef.current >= 1) {
              setCameraNeedsTap(true);
            }
          });
      }
    };

    const startCamera = async (isReacquire = false) => {
      if (cancelled || leavingRef.current) return;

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

      if (isReacquire) {
        if (reacquiringRef.current) return;
        if (reacquireCountRef.current >= 1) {
          setCameraNeedsTap(true);
          return;
        }
        reacquiringRef.current = true;
        reacquireCountRef.current += 1;
        stopCamera();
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

        if (cancelled || leavingRef.current || !mountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        setCameraError(null);
        setCameraNeedsTap(false);

        const video = videoRef.current;
        if (video) {
          if (video.srcObject !== stream) {
            video.srcObject = stream;
          }
          video.onpause = () => {
            if (
              !cancelled &&
              !leavingRef.current &&
              streamRef.current &&
              document.visibilityState === 'visible'
            ) {
              void video.play().catch(() => {});
            }
          };
          await video.play().catch(() => {
            if (!cancelled && mountedRef.current) setCameraNeedsTap(true);
          });
        }

        const track = stream.getVideoTracks()[0];
        if (track) {
          track.onended = () => {
            if (!cancelled && !leavingRef.current && mountedRef.current) {
              window.setTimeout(() => {
                void startCamera(true);
              }, 200);
            }
          };
          track.onmute = () => {
            resumeVideoIfPaused();
          };
          if (typeof track.getCapabilities === 'function') {
            const caps = track.getCapabilities() as {
              torch?: boolean;
              zoom?: { min?: number; max?: number };
            };
            setTorchSupported(Boolean(caps.torch));
            if (
              caps.zoom &&
              typeof caps.zoom.max === 'number' &&
              caps.zoom.max > (caps.zoom.min ?? 1)
            ) {
              hwZoomSupportedRef.current = true;
              hwZoomMinRef.current = caps.zoom.min ?? 1;
              hwZoomMaxRef.current = caps.zoom.max;
            } else {
              hwZoomSupportedRef.current = false;
            }
          }
          setZoomLevel(1);
          setDigitalZoom(1);
        }

        void poseDetector.ensureLoaded().then((st) => {
          if (!cancelled && mountedRef.current && st === 'fallback') setSimpleMode(true);
        });
      } catch {
        if (!cancelled && mountedRef.current) {
          if (isReacquire) {
            setCameraNeedsTap(true);
          } else {
            setCameraError(
              modeRef.current === 'practice'
                ? 'Camera permission was blocked. You can still use Moving Targets to practise.'
                : 'Camera permission was blocked. Allow camera access in your browser settings and try again.'
            );
          }
        }
      } finally {
        reacquiringRef.current = false;
      }
    };

    startCameraRef.current = startCamera;

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible' || cancelled || leavingRef.current) return;
      const track = streamRef.current?.getVideoTracks()[0];
      if (!track || track.readyState === 'ended') {
        void startCamera(true);
      } else {
        resumeVideoIfPaused();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Wait ~150ms so ColorScanner / previous view cleanly releases camera hardware
    startDelayTimer = window.setTimeout(() => {
      void startCamera(false);
    }, 150);

    // Silent 800ms auto-heal watchdog (zero UI clutter while camera works)
    watchdogTimer = window.setInterval(() => {
      if (cancelled || leavingRef.current || !mountedRef.current) return;
      if (document.visibilityState !== 'visible') return;
      const video = videoRef.current;
      const stream = streamRef.current;
      if (!video || !stream) return;

      const tracks = stream.getVideoTracks();
      const allEnded =
        tracks.length === 0 || tracks.every((t) => t.readyState === 'ended');
      if (allEnded) {
        void startCamera(true);
        return;
      }

      if (video.srcObject !== stream) {
        video.srcObject = stream;
        void video.play().catch(() => {});
        return;
      }

      if (video.paused || video.ended) {
        void video.play().catch(() => {});
      }
    }, 800);

    return () => {
      cancelled = true;
      mountedRef.current = false;
      startCameraRef.current = null;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (startDelayTimer !== null) window.clearTimeout(startDelayTimer);
      if (watchdogTimer !== null) window.clearInterval(watchdogTimer);
      stopCamera();
      shotQueueRef.current = [];
      if (reloadTimerRef.current) window.clearTimeout(reloadTimerRef.current);
      if (autoReloadTimerRef.current) window.clearTimeout(autoReloadTimerRef.current);
      if (reticleTimerRef.current) window.clearTimeout(reticleTimerRef.current);
      if (bloomTimerRef.current) window.clearTimeout(bloomTimerRef.current);
      if (shakeTimerRef.current) window.clearTimeout(shakeTimerRef.current);
      if (captureRafRef.current !== null) window.cancelAnimationFrame(captureRafRef.current);
      if (captureTimeoutRef.current !== null) window.clearTimeout(captureTimeoutRef.current);
      if (sprayIntervalRef.current !== null) {
        window.clearInterval(sprayIntervalRef.current);
        sprayIntervalRef.current = null;
      }
      sprayingRef.current = false;
    };
  }, [mode, stopCamera]);

  const handleManualRestoreCamera = useCallback(() => {
    reacquireCountRef.current = 0;
    setCameraNeedsTap(false);
    setZoomLevel(1);
    setDigitalZoom(1);
    const fn = startCameraRef.current;
    if (fn) {
      void fn(true);
    }
  }, []);

  const cycleZoom = useCallback(async () => {
    const next: 1 | 2 | 3 = zoomLevel === 1 ? 2 : zoomLevel === 2 ? 3 : 1;
    setZoomLevel(next);
    const track = streamRef.current?.getVideoTracks()[0];
    if (track && hwZoomSupportedRef.current) {
      const clamped = Math.min(hwZoomMaxRef.current, Math.max(hwZoomMinRef.current, next));
      try {
        await track.applyConstraints({
          advanced: [{ zoom: clamped } as unknown as MediaTrackConstraintSet],
        });
        setDigitalZoom(1);
        return;
      } catch {
        hwZoomSupportedRef.current = false;
      }
    }
    setDigitalZoom(next);
  }, [zoomLevel]);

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
    (kind: 'hit' | 'miss', label?: string, ms = 650) => {
      if (reticleTimerRef.current) window.clearTimeout(reticleTimerRef.current);
      setReticle((prev) => ({ kind, label, seq: prev.seq + 1 }));
      reticleTimerRef.current = window.setTimeout(() => {
        setReticle((prev) => ({ kind: 'idle', seq: prev.seq + 1 }));
      }, ms);
    },
    []
  );

  const startReload = useCallback(() => {
    const spec = weaponSpecRef.current;
    if (reloadingRef.current || ammoRef.current >= spec.magSize) return;
    if (sprayIntervalRef.current !== null) {
      window.clearInterval(sprayIntervalRef.current);
      sprayIntervalRef.current = null;
    }
    sprayingRef.current = false;
    try {
      sound.unlock();
    } catch {
      // Ignore
    }
    reloadingRef.current = true;
    setReloading(true);
    try {
      sound.playReload(weaponRef.current);
    } catch {
      // Ignore
    }
    if (reloadTimerRef.current) window.clearTimeout(reloadTimerRef.current);
    reloadTimerRef.current = window.setTimeout(() => {
      const cap = weaponSpecRef.current.magSize;
      ammoRef.current = cap;
      reloadingRef.current = false;
      setAmmo(cap);
      setReloading(false);
      reloadTimerRef.current = null;
    }, spec.reloadMs);
  }, []);

  // Practice-mode helper to preview all progressive injury tiers easily
  const handlePracticeTestHit = useCallback(() => {
    try {
      sound.unlock();
    } catch {
      // Ignore
    }
    setPracticeHp((prev) => {
      if (prev <= 15) {
        return 100;
      }
      const next =
        prev > 70 ? 55 : prev > 40 ? 28 : 12;
      try {
        sound.playDamage();
      } catch {
        // Ignore
      }
      try {
        navigator.vibrate?.([70, 35, 70]);
      } catch {
        // Ignore
      }
      triggerIncomingHitFx();
      return next;
    });
  }, [triggerIncomingHitFx]);

  // Lightweight sequential async queue so rapid-fire shots NEVER block each other
  const drainShotQueue = useCallback(async () => {
    if (processingQueueRef.current) return;
    processingQueueRef.current = true;
    try {
      while (shotQueueRef.current.length > 0 && mountedRef.current) {
        const job = shotQueueRef.current.shift()!;
        if (job.kind === 'practice-camera') {
          const check = await poseDetector.detectPersonInFrame(job.frame);
          if (!mountedRef.current) break;
          setSimpleMode(check.usedFallback);
          if (check.found) {
            try {
              sound.playHit();
            } catch {
              // Ignore
            }
            setImpactBurstSeq((s) => s + 1);
            setPracticeScore((s) => s + 1);
            setTransientReticle('hit', 'HIT', 650);
          } else {
            try {
              sound.playMiss();
            } catch {
              // Ignore
            }
            setTransientReticle(
              'miss',
              check.usedFallback ? 'Wrong shirt' : 'No target',
              650
            );
          }
          continue;
        }

        const result = await poseDetector.analyzeFrame(
          job.frame,
          job.candidates,
          job.strictness,
          false
        );
        if (!mountedRef.current) break;
        setSimpleMode(result.usedFallback);

        if (result.hit && result.matchedPlayer) {
          const selfPlayer = meRef.current;
          if (isFriendlyTarget(selfPlayer, result.matchedPlayer, job.matchMode)) {
            try {
              sound.playMiss();
            } catch {
              // Ignore
            }
            setTransientReticle('miss', 'Teammate', 650);
            continue;
          }

          const isCrit = Boolean(result.crit);
          const isRevenge = Boolean(
            job.matchMode !== 'sniper' &&
              selfPlayer?.lastAttackerId &&
              result.matchedPlayer.id === selfPlayer.lastAttackerId
          );

          try {
            if (isCrit) {
              sound.playCrit();
            } else {
              sound.playHit();
            }
          } catch {
            // Ignore
          }
          setImpactBurstSeq((s) => s + 1);
          const hitLabel = isCrit ? 'CRIT' : isRevenge ? 'REVENGE' : 'HIT';
          setTransientReticle('hit', hitLabel, isCrit || isRevenge ? 900 : 650);
          onHitClaimRef.current(result.matchedPlayer.id, job.shotId, {
            weapon: job.weapon,
            crit: isCrit,
          });
        } else {
          try {
            sound.playMiss();
          } catch {
            // Ignore
          }
          const label =
            result.reason === 'color_mismatch' ? 'Wrong shirt' : 'No target';
          setTransientReticle('miss', label, 650);
        }
      }
    } catch {
      // Never let a frame detection error interrupt the live camera or match loop
    } finally {
      processingQueueRef.current = false;
    }
  }, [setTransientReticle]);

  const enqueueShot = useCallback(
    (job: QueuedShot) => {
      if (shotQueueRef.current.length >= MAX_PENDING_SHOTS) {
        // Keep queue fresh with latest shots during rapid bursts
        shotQueueRef.current.shift();
      }
      shotQueueRef.current.push(job);
      void drainShotQueue();
    },
    [drainShotQueue]
  );

  const stopSpray = useCallback(() => {
    sprayingRef.current = false;
    if (sprayIntervalRef.current !== null) {
      window.clearInterval(sprayIntervalRef.current);
      sprayIntervalRef.current = null;
    }
  }, []);

  // Instant non-blocking zero-delay fire triggered strictly on onPointerDown
  const handleFire = useCallback(() => {
    const currentMode = modeRef.current;
    const currentMe = meRef.current;
    if (currentMode === 'multiplayer' && (!currentMe || !currentMe.alive)) {
      stopSpray();
      return;
    }

    const spec = weaponSpecRef.current;
    const activeWeapon = weaponRef.current;
    const now = Date.now();
    if (now - lastFireAtRef.current < spec.cooldownMs) return;

    if (reloadingRef.current) return;
    if (ammoRef.current <= 0) {
      stopSpray();
      try {
        sound.playEmpty();
      } catch {
        // Ignore
      }
      startReload();
      return;
    }

    // LINE 1: Fire gunshot audio immediately BEFORE any state updates, DOM work, or canvas work
    try {
      sound.playShot(activeWeapon);
    } catch {
      // Ignore
    }

    lastFireAtRef.current = now;

    // Trigger recoil, blowback slide, muzzle flame, smoke, shell eject, rim light & isolated shake via DOM refs ONLY
    pistolRef.current?.triggerShot();
    triggerShake('shot');

    // Synchronous zero-render crosshair bloom outward then snap back
    if (tickTopRef.current) tickTopRef.current.style.transform = 'translateY(-6px)';
    if (tickBottomRef.current) tickBottomRef.current.style.transform = 'translateY(6px)';
    if (tickLeftRef.current) tickLeftRef.current.style.transform = 'translateX(-6px)';
    if (tickRightRef.current) tickRightRef.current.style.transform = 'translateX(6px)';
    if (bloomTimerRef.current) window.clearTimeout(bloomTimerRef.current);
    bloomTimerRef.current = window.setTimeout(() => {
      if (tickTopRef.current) tickTopRef.current.style.transform = '';
      if (tickBottomRef.current) tickBottomRef.current.style.transform = '';
      if (tickLeftRef.current) tickLeftRef.current.style.transform = '';
      if (tickRightRef.current) tickRightRef.current.style.transform = '';
    }, 85);

    // Minimal state update (DamageOverlay & TacticalPistol are memoized and never re-render)
    const nextAmmo = Math.max(0, ammoRef.current - 1);
    ammoRef.current = nextAmmo;
    setAmmo(nextAmmo);

    try {
      navigator.vibrate?.(35);
    } catch {
      // Ignore vibrate restrictions
    }

    if (nextAmmo === 0) {
      stopSpray();
      if (autoReloadTimerRef.current) window.clearTimeout(autoReloadTimerRef.current);
      autoReloadTimerRef.current = window.setTimeout(() => startReload(), 120);
    }

    // Practice Mode (virtual moving targets)
    if (currentMode === 'practice' && practiceViewRef.current === 'targets') {
      setPracticeShots((s) => s + 1);
      const targets = practiceTargetsRef.current;
      const hitIdx = targets.findIndex((t) => {
        const dx = t.x - 50;
        const dy = t.y - 50;
        return Math.hypot(dx, dy) <= 15;
      });
      if (hitIdx >= 0) {
        try {
          sound.playHit();
        } catch {
          // Ignore
        }
        setImpactBurstSeq((s) => s + 1);
        setPracticeScore((s) => s + 1);
        setTransientReticle('hit', 'HIT', 650);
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
        try {
          sound.playMiss();
        } catch {
          // Ignore
        }
        setTransientReticle('miss', 'No target', 650);
      }
      return;
    }

    if (currentMode === 'multiplayer') {
      onShotFiredRef.current();
    } else {
      setPracticeShots((s) => s + 1);
    }

    const shotTimestamp = now;

    // Defer ALL camera frame capture & AI work so audio + weapon kick paint instantaneously on this tick
    captureRafRef.current = window.requestAnimationFrame(() => {
      captureRafRef.current = null;
      captureTimeoutRef.current = window.setTimeout(() => {
        captureTimeoutRef.current = null;
        if (!mountedRef.current) return;

        const video = videoRef.current;
        const frame = video
          ? poseDetector.captureFrame(video, {
              digitalZoom: digitalZoomRef.current,
              reticleRadiusCssPx: reticleDiameterRef.current / 2,
              includeRoi: true,
            })
          : null;

        if (modeRef.current === 'practice') {
          if (!video || !frame) {
            try {
              sound.playMiss();
            } catch {
              // Ignore
            }
            setTransientReticle('miss', 'No target', 650);
            return;
          }
          enqueueShot({ kind: 'practice-camera', frame });
          return;
        }

        const currentRoom = roomRef.current;
        if (!frame || !currentRoom) {
          try {
            sound.playMiss();
          } catch {
            // Ignore
          }
          setTransientReticle('miss', 'No target', 650);
          return;
        }

        // Include ALL alive players (including teammates) so friendly hits cleanly show "Teammate"
        const candidates = currentRoom.players.filter(
          (p) => p.id !== selfIdRef.current && p.alive && Boolean(p.hsv)
        );

        if (candidates.length === 0) {
          try {
            sound.playMiss();
          } catch {
            // Ignore
          }
          setTransientReticle('miss', 'No target', 650);
          return;
        }

        const shotId = `shot-${shotTimestamp}-${Math.random().toString(36).slice(2, 8)}`;
        enqueueShot({
          kind: 'multiplayer',
          frame,
          shotId,
          strictness: currentRoom.settings.strictness,
          candidates,
          matchMode: matchModeRef.current,
          weapon: weaponRef.current,
        });
      }, 0);
    });
  }, [enqueueShot, setTransientReticle, startReload, stopSpray, triggerShake]);

  const startSpray = useCallback(() => {
    handleFire();
    if (!weaponSpecRef.current.autoFire) return;
    if (sprayingRef.current) return;
    sprayingRef.current = true;
    if (sprayIntervalRef.current !== null) window.clearInterval(sprayIntervalRef.current);
    sprayIntervalRef.current = window.setInterval(() => {
      if (!sprayingRef.current || !mountedRef.current) {
        stopSpray();
        return;
      }
      if (reloadingRef.current || ammoRef.current <= 0) {
        stopSpray();
        return;
      }
      handleFire();
    }, weaponSpecRef.current.cooldownMs);
  }, [handleFire, stopSpray]);

  // Safety stop for SMG hold-to-spray on blur / visibilitychange / death
  useEffect(() => {
    const onBlurOrHide = () => stopSpray();
    window.addEventListener('blur', onBlurOrHide);
    document.addEventListener('visibilitychange', onBlurOrHide);
    return () => {
      window.removeEventListener('blur', onBlurOrHide);
      document.removeEventListener('visibilitychange', onBlurOrHide);
      stopSpray();
    };
  }, [stopSpray]);

  useEffect(() => {
    if (mode === 'multiplayer' && (!me || !me.alive)) {
      stopSpray();
    }
  }, [me, mode, stopSpray]);

  // Passive live aim-lock (~3.5 fps when idle; auto-disables if slow on low-end phones)
  useEffect(() => {
    if (mode !== 'multiplayer' || cameraError) {
      setAimLock('none');
      return;
    }

    const id = window.setInterval(() => {
      if (!mountedRef.current || document.visibilityState !== 'visible') return;
      const currentMe = meRef.current;
      const currentRoom = roomRef.current;
      const video = videoRef.current;
      if (
        !currentMe ||
        !currentMe.alive ||
        !currentRoom ||
        !video ||
        video.readyState < 2 ||
        sprayingRef.current ||
        reloadingRef.current ||
        Date.now() - lastFireAtRef.current < 240
      ) {
        return;
      }

      const targets = currentRoom.players.filter(
        (p) => p.id !== selfIdRef.current && p.alive && Boolean(p.hsv)
      );
      if (targets.length === 0) {
        setAimLock('none');
        return;
      }

      const activeMode = matchModeRef.current;
      const lock = poseDetector.probeAimLock(
        video,
        targets,
        currentRoom.settings.strictness,
        (target) => !isFriendlyTarget(currentMe, target, activeMode),
        {
          digitalZoom: digitalZoomRef.current,
          reticleRadiusCssPx: reticleDiameterRef.current / 2,
        }
      );
      setAimLock((prev) => (prev === lock ? prev : lock));
    }, 280);

    return () => window.clearInterval(id);
  }, [cameraError, mode]);

  const sortedPlayers = useMemo(() => {
    if (!room) return [];
    return [...room.players].sort(
      (a, b) => b.kills - a.kills || b.hp - a.hp || b.hits - a.hits
    );
  }, [room]);

  const teamScore = useMemo(() => {
    if (!room || matchMode !== 'teams') return { alpha: 0, beta: 0 };
    if (typeof room.alphaKills === 'number' && typeof room.betaKills === 'number') {
      return { alpha: room.alphaKills, beta: room.betaKills };
    }
    let alpha = 0;
    let beta = 0;
    for (const p of room.players) {
      if (p.team === 'alpha') alpha += p.kills;
      if (p.team === 'beta') beta += p.kills;
    }
    return { alpha, beta };
  }, [matchMode, room]);

  const bossPlayer = useMemo(() => {
    if (!room || matchMode !== 'juggernaut') return null;
    return room.players.find((p) => p.isBoss) ?? null;
  }, [matchMode, room]);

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

  const lowAmmoThreshold = Math.max(1, Math.floor(weaponSpec.magSize * 0.2));

  const fireShutter = (
    <button
      type="button"
      onPointerDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
        startSpray();
      }}
      onPointerUp={(e) => {
        e.preventDefault();
        stopSpray();
      }}
      onPointerCancel={stopSpray}
      onPointerLeave={stopSpray}
      disabled={mode === 'multiplayer' && (!me || !me.alive)}
      className="flex h-[78px] w-[78px] shrink-0 touch-none select-none items-center justify-center rounded-full border-[3px] border-[#C81E2B] bg-[#0D0D0F]/55 text-[11px] font-extrabold tracking-[0.16em] text-white uppercase transition-none active:scale-92 disabled:opacity-35 landscape-short:h-[70px] landscape-short:w-[70px]"
      aria-label="Fire"
    >
      <span className="pointer-events-none flex h-[62px] w-[62px] items-center justify-center rounded-full bg-[#C81E2B] shadow-[0_0_24px_rgba(200,30,43,0.45)] landscape-short:h-[54px] landscape-short:w-[54px]">
        Fire
      </span>
    </button>
  );

  const zoomButton = (
    <button
      type="button"
      onPointerDown={(e) => {
        e.preventDefault();
        void cycleZoom();
      }}
      className="inline-flex min-h-[36px] min-w-[38px] touch-none select-none items-center justify-center border border-white/35 bg-[#0D0D0F]/45 px-2 font-mono text-[11px] font-bold tabular-nums text-white active:scale-95"
      aria-label={`Zoom ${zoomLevel}x`}
    >
      {zoomLevel}x
    </button>
  );

  const ammoAndReload = (alignRight: boolean) => (
    <div
      className={`flex flex-col gap-2.5 ${
        alignRight ? 'items-end' : 'items-start'
      }`}
    >
      <div className="flex items-center gap-2.5">
        {!alignRight && (
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              startReload();
            }}
            disabled={reloading || ammo >= weaponSpec.magSize}
            className="inline-flex min-h-[40px] touch-none select-none items-center gap-1.5 text-[12px] font-bold tracking-[0.08em] text-white uppercase transition-none [text-shadow:0_1px_5px_rgba(0,0,0,0.9)] active:scale-95 disabled:opacity-50"
          >
            <RotateCw
              className={`h-3.5 w-3.5 shrink-0 ${reloading ? 'animate-spin' : ''}`}
              strokeWidth={2.2}
            />
            <span>{reloading ? 'Reloading' : 'Reload'}</span>
          </button>
        )}

        {zoomButton}

        {torchSupported && (
          <button
            type="button"
            onClick={() => void toggleTorch()}
            className="flex h-10 w-10 items-center justify-center text-white active:scale-90"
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
            onPointerDown={(e) => {
              e.preventDefault();
              startReload();
            }}
            disabled={reloading || ammo >= weaponSpec.magSize}
            className="inline-flex min-h-[40px] touch-none select-none items-center gap-1.5 text-[12px] font-bold tracking-[0.08em] text-white uppercase transition-none [text-shadow:0_1px_5px_rgba(0,0,0,0.9)] active:scale-95 disabled:opacity-50"
          >
            <RotateCw
              className={`h-3.5 w-3.5 shrink-0 ${reloading ? 'animate-spin' : ''}`}
              strokeWidth={2.2}
            />
            <span>{reloading ? 'Reloading' : 'Reload'}</span>
          </button>
        )}
      </div>

      {/* Compact numeric + slim progress bar sized for active weapon */}
      <div className="flex flex-col gap-1.5 [text-shadow:0_1px_5px_rgba(0,0,0,0.9)]">
        <div
          className={`flex items-baseline gap-1 font-mono tabular-nums ${
            alignRight ? 'justify-end' : 'justify-start'
          }`}
        >
          <span
            className={`text-[15px] font-bold leading-none ${
              ammo === 0 ? 'text-[#FF8C94]' : 'text-white'
            }`}
          >
            {ammo}
          </span>
          <span className="text-[11px] font-semibold leading-none text-white/60">
            / {weaponSpec.magSize}
          </span>
          <span className="ml-1.5 text-[10px] font-bold tracking-[0.08em] text-white/65 uppercase">
            {weaponSpec.label}
          </span>
        </div>
        <div className="h-[3px] w-24 overflow-hidden bg-white/25">
          <div
            className={`h-full transition-all duration-100 ${
              ammo <= lowAmmoThreshold ? 'bg-[#C81E2B]' : 'bg-white'
            }`}
            style={{
              width: `${Math.max(0, Math.min(100, (ammo / weaponSpec.magSize) * 100))}%`,
            }}
          />
        </div>
      </div>
    </div>
  );

  const ringStroke =
    reticle.kind === 'hit' || aimLock === 'enemy'
      ? '#C81E2B'
      : aimLock === 'teammate'
        ? 'rgba(255,255,255,0.42)'
        : 'rgba(255,255,255,0.92)';

  return (
    <div className="match-lock fixed inset-0 z-0 h-[100dvh] w-full max-w-full bg-[#000] text-white select-none">
      {/* z-0: Isolated non-transformed wrapper with overflow-hidden; digital CSS zoom applies strictly to <video> only when HW zoom is unavailable */}
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-black">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          style={{
            transform: digitalZoom > 1 ? `scale(${digitalZoom})` : undefined,
            transformOrigin: 'center center',
          }}
          className="pointer-events-none h-full w-full object-cover"
        />
      </div>

      {/* Camera error fallback (only shown if permission blocked / unavailable) */}
      {cameraError && (
        <div className="fixed inset-0 z-5 flex flex-col items-center justify-center bg-[#141417]/95 px-6 text-center">
          <Camera className="mb-3 h-10 w-10 text-white/40" strokeWidth={1.5} />
          <p className="max-w-xs text-sm leading-relaxed text-white/80">
            {cameraError}
          </p>
        </div>
      )}

      {/* Minimal recovery button — completely hidden while camera is working */}
      {cameraNeedsTap && !cameraError && (
        <div className="fixed inset-0 z-30 flex items-center justify-center bg-transparent pointer-events-none">
          <button
            type="button"
            onClick={handleManualRestoreCamera}
            className="pointer-events-auto rounded-[6px] bg-[#0D0D0F]/85 px-4 py-2.5 text-[12px] font-bold tracking-[0.08em] text-white uppercase border border-white/25"
          >
            Tap to restore camera
          </button>
        </div>
      )}

      {/* z-10: Subtle top & bottom rgba scrims (no backdrop-filter, no mix-blend-mode, no filter) */}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-10 h-28 bg-gradient-to-b from-black/68 via-black/24 to-transparent" />
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-10 h-44 bg-gradient-to-t from-black/72 via-black/26 to-transparent" />

      {/* z-10: Progressive Corner/Edge Blood Splatter + Hit Splash + Impact Burst (strictly bg-transparent) */}
      <DamageOverlay
        hpPercent={hpPercent}
        enabled={localSettings.hitFxEnabled}
        hitSplashSeq={hitSplashSeq}
        hitSplashCorner={hitSplashCorner}
        impactBurstSeq={impactBurstSeq}
      />

      {/* z-20: Isolated Shake Wrapper — Practice Targets + Crosshair + Weapon SVG (strictly bg-transparent) */}
      <div
        ref={shakeLayerRef}
        className="pointer-events-none fixed inset-0 z-20 bg-transparent"
      >
        {/* Practice Mode Virtual Moving Targets */}
        {mode === 'practice' && practiceView === 'targets' && (
          <div className="pointer-events-none fixed inset-0 bg-transparent overflow-hidden">
            {practiceTargets.map((t) => (
              <div
                key={t.id}
                className="absolute -translate-x-1/2 -translate-y-1/2 transition-transform duration-100"
                style={{ left: `${t.x}%`, top: `${t.y}%` }}
              >
                <div
                  className="flex h-20 w-20 flex-col items-center justify-center rounded-full border-2 border-white/95 landscape-short:h-14 landscape-short:w-14"
                  style={{
                    backgroundColor: t.color,
                    opacity: t.hitAt ? 0.3 : 0.9,
                  }}
                >
                  <span className="text-[11px] font-bold tracking-[0.06em] text-white uppercase landscape-short:text-[10px]">
                    {t.name}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Center Precision Lens Reticle (weapon/orientation-sized — DOM-ref bloom, zero lag) */}
        <div className="pointer-events-none fixed top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center bg-transparent">
          <svg
            viewBox="0 0 140 140"
            fill="none"
            style={{ width: `${reticleSvgSizePx}px`, height: `${reticleSvgSizePx}px` }}
            className="overflow-visible"
            aria-hidden="true"
          >
            {/* Outer ring dark halo + foreground */}
            <circle cx="70" cy="70" r="44" stroke="rgba(0,0,0,0.6)" strokeWidth="3.5" />
            <circle
              cx="70"
              cy="70"
              r="44"
              stroke={ringStroke}
              strokeWidth={reticle.kind === 'hit' || aimLock === 'enemy' ? '2.25' : '1.75'}
            />

            {/* Top tick */}
            <g ref={tickTopRef}>
              <line x1="70" y1={7} x2="70" y2={21} stroke="rgba(0,0,0,0.6)" strokeWidth="3.5" strokeLinecap="square" />
              <line x1="70" y1={7} x2="70" y2={21} stroke={reticle.kind === 'hit' ? '#C81E2B' : 'rgba(255,255,255,0.95)'} strokeWidth="1.75" strokeLinecap="square" />
            </g>

            {/* Bottom tick */}
            <g ref={tickBottomRef}>
              <line x1="70" y1={119} x2="70" y2={133} stroke="rgba(0,0,0,0.6)" strokeWidth="3.5" strokeLinecap="square" />
              <line x1="70" y1={119} x2="70" y2={133} stroke={reticle.kind === 'hit' ? '#C81E2B' : 'rgba(255,255,255,0.95)'} strokeWidth="1.75" strokeLinecap="square" />
            </g>

            {/* Left tick */}
            <g ref={tickLeftRef}>
              <line x1={7} y1="70" x2={21} y2="70" stroke="rgba(0,0,0,0.6)" strokeWidth="3.5" strokeLinecap="square" />
              <line x1={7} y1="70" x2={21} y2="70" stroke={reticle.kind === 'hit' ? '#C81E2B' : 'rgba(255,255,255,0.95)'} strokeWidth="1.75" strokeLinecap="square" />
            </g>

            {/* Right tick */}
            <g ref={tickRightRef}>
              <line x1={119} y1="70" x2={133} y2="70" stroke="rgba(0,0,0,0.6)" strokeWidth="3.5" strokeLinecap="square" />
              <line x1={119} y1="70" x2={133} y2="70" stroke={reticle.kind === 'hit' ? '#C81E2B' : 'rgba(255,255,255,0.95)'} strokeWidth="1.75" strokeLinecap="square" />
            </g>

            {/* Center dot */}
            <circle cx="70" cy="70" r="3" fill="rgba(0,0,0,0.6)" />
            <circle
              cx="70"
              cy="70"
              r="2"
              fill={reticle.kind === 'hit' || aimLock === 'enemy' ? '#C81E2B' : '#FFFFFF'}
            />
          </svg>

          {reticle.label && reticle.kind !== 'idle' && (
            <div
              key={`lbl-${reticle.seq}`}
              className={`absolute top-full mt-1 whitespace-nowrap rounded-sm px-2 py-0.5 text-[11px] font-bold tracking-[0.08em] uppercase ${
                reticle.kind === 'hit'
                  ? 'bg-[#C81E2B]/90 text-white'
                  : 'bg-[#0D0D0F]/68 text-white/95'
              }`}
            >
              {reticle.label}
            </div>
          )}
        </div>

        {/* Realistic First-Person Weapon & Muzzle Fire System (DOM-ref triggered) */}
        <TacticalPistol ref={pistolRef} weapon={effectiveWeapon} />
      </div>

      {/* Reconnecting text banner */}
      {mode === 'multiplayer' && !isHost && selfQuality === 'reconnecting' && (
        <div className="fixed top-16 left-1/2 z-30 -translate-x-1/2 text-[12px] font-bold tracking-[0.1em] text-[#FF8C94] uppercase [text-shadow:0_1px_5px_rgba(0,0,0,0.9)]">
          Reconnecting...
        </div>
      )}

      {/* Top HUD — guaranteed left/right safe padding (never clips at 360px or short landscape) */}
      <header className="hud-safe-top hud-safe-x fixed inset-x-0 top-0 z-30 flex w-full max-w-full min-w-0 items-center justify-between gap-2 landscape-short:py-1">
        {mode === 'multiplayer' && me ? (
          <div className="flex min-w-0 items-center gap-3.5 [text-shadow:0_1px_5px_rgba(0,0,0,0.9)]">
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

            {matchMode === 'teams' && (
              <span className="shrink-0 font-mono text-[12px] font-bold tabular-nums text-white">
                A {teamScore.alpha}
                <span className="mx-1 text-white/50">·</span>
                <span className="text-[#FF8C94]">B {teamScore.beta}</span>
              </span>
            )}

            {matchMode === 'juggernaut' && bossPlayer && (
              <span className="shrink-0 font-mono text-[11px] font-bold tracking-[0.06em] tabular-nums text-[#FF8C94] uppercase">
                Boss {bossPlayer.hp}
              </span>
            )}
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-2.5 [text-shadow:0_1px_5px_rgba(0,0,0,0.9)]">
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

        <div className="flex shrink-0 items-center gap-2.5 [text-shadow:0_1px_5px_rgba(0,0,0,0.9)]">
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
                  try {
                    sound.playLock();
                  } catch {
                    // Ignore
                  }
                  setLeaveConfirm(false);
                  leavingRef.current = true;
                  stopCamera();
                  onLeave();
                }}
                className="min-h-[36px] border-b-2 border-[#C81E2B] px-1 text-[11px] font-bold tracking-[0.1em] text-[#FF8C94] uppercase active:scale-95"
              >
                Exit
              </button>
              <button
                type="button"
                onClick={() => setLeaveConfirm(false)}
                className="flex h-9 w-9 items-center justify-center text-white/80 active:scale-90"
                aria-label="Cancel exit"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                try {
                  sound.unlock();
                  sound.playLock();
                } catch {
                  // Ignore
                }
                setLeaveConfirm(true);
              }}
              className="min-h-[40px] px-0.5 text-[11px] font-bold tracking-[0.12em] text-white/90 uppercase active:scale-95"
            >
              Leave
            </button>
          )}
        </div>
      </header>

      {/* Practice Mode HP Indicator (only when damaged so user sees exact injury tier) */}
      {mode === 'practice' && practiceHp < 100 && (
        <div className="pointer-events-none hud-safe-x fixed top-[60px] left-0 z-30 flex items-center gap-2 [text-shadow:0_1px_5px_rgba(0,0,0,0.9)]">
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
        <div className="pointer-events-none hud-safe-x fixed top-[82px] left-0 z-30 text-[10px] font-semibold tracking-[0.12em] text-white/75 uppercase [text-shadow:0_1px_4px_rgba(0,0,0,0.9)]">
          Simple Color Mode
        </div>
      )}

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
              {activeHitProof.crit ? ' · CRIT' : ''}
              {activeHitProof.revenge ? ' · REVENGE' : ''}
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
                    {matchMode === 'teams' && p.team && (
                      <span
                        className={`shrink-0 text-[10px] font-bold tracking-[0.08em] uppercase ${
                          p.team === 'beta' ? 'text-[#C81E2B]' : 'text-[#0D0D0F]'
                        }`}
                      >
                        {p.team === 'beta' ? 'B' : 'A'}
                      </span>
                    )}
                    {matchMode === 'juggernaut' && p.isBoss && (
                      <span className="shrink-0 text-[10px] font-bold tracking-[0.08em] text-[#C81E2B] uppercase">
                        Boss
                      </span>
                    )}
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
        <div className="fixed inset-0 z-35 flex w-full max-w-full flex-col justify-center bg-[#FAFAFB]/96 px-5 text-[#0D0D0F]">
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
