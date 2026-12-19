import { useCallback, useEffect, useRef, useState } from 'react';
import { GameScreen } from './components/GameScreen';
import { HomeScreen } from './components/HomeScreen';
import { LobbyScreen } from './components/LobbyScreen';
import { ResultsScreen } from './components/ResultsScreen';
import { SettingsModal } from './components/SettingsModal';
import { SplashIntro } from './components/SplashIntro';
import {
  AimClientSession,
  AimHostSession,
  ConnectionMode,
  HostPeerHandle,
  WakeLockGuard,
  generateRoomCode,
  getConnectionMode,
  sanitizeRoomCode,
} from './lib/network';
import { sound } from './lib/sound';
import {
  getOrCreatePlayerId,
  loadActiveRoom,
  loadLastShirtColor,
  loadLocalSettings,
  loadNickname,
  saveActiveRoom,
  saveLastShirtColor,
  saveLocalSettings,
  saveNickname,
} from './lib/storage';
import { WEAPONS, getEffectiveWeapon } from './lib/weapons';
import {
  ClientToHostMessage,
  ConnectionQuality,
  DEFAULT_MATCH_SETTINGS,
  DeltaPacket,
  DisputeAlert,
  GameMode,
  HSV,
  HitProof,
  HostToClientMessage,
  LocalSettings,
  MAX_PLAYERS,
  MatchSettings,
  PlayerState,
  RoomState,
  ScreenId,
  TeamId,
  WeaponId,
} from './types';

function createEmptyPlayer(
  id: string,
  nickname: string,
  isHost: boolean,
  maxHp: number,
  colorHex: string | null,
  hsv: HSV | null
): PlayerState {
  return {
    id,
    nickname: nickname.trim() || (isHost ? 'Host' : 'Player'),
    isHost,
    connected: true,
    quality: 'good',
    ready: isHost,
    colorHex,
    hsv,
    hp: maxHp,
    maxHp,
    alive: true,
    respawnAt: null,
    kills: 0,
    deaths: 0,
    shots: 0,
    hits: 0,
    lastSeenAt: Date.now(),
    team: 'alpha',
    isBoss: false,
    weapon: 'pistol',
    crits: 0,
    revengeKills: 0,
    lastAttackerId: null,
  };
}

export default function App() {
  const [selfId] = useState<string>(() => getOrCreatePlayerId());
  const [screen, setScreen] = useState<ScreenId>('splash');
  const [nickname, setNicknameState] = useState<string>(() => loadNickname());
  const [localSettings, setLocalSettings] = useState<LocalSettings>(() => {
    const loaded = loadLocalSettings();
    sound.setMuted(loaded.muted);
    return loaded;
  });
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Room & PeerJS state
  const [room, setRoom] = useState<RoomState | null>(null);
  const [isHost, setIsHost] = useState(false);
  const [selfQuality, setSelfQuality] = useState<ConnectionQuality>('good');
  const [connectionMode] = useState<ConnectionMode>(() => getConnectionMode());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorRef, setErrorRef] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [isCreatingRoom, setIsCreatingRoom] = useState(false);
  const [isJoiningRoom, setIsJoiningRoom] = useState(false);

  // Active hit proof & disputes
  const [activeHitProof, setActiveHitProof] = useState<HitProof | null>(null);
  const [disputeAlerts, setDisputeAlerts] = useState<DisputeAlert[]>([]);

  // Refs for authoritative Host logic & safe cleanup
  const roomRef = useRef<RoomState | null>(null);
  const hostSessionRef = useRef<AimHostSession | null>(null);
  const clientSessionRef = useRef<AimClientSession | null>(null);
  const wakeLockRef = useRef<WakeLockGuard>(new WakeLockGuard());
  const hitHistoryRef = useRef<Map<string, HitProof>>(new Map());
  const processedShotIdsRef = useRef<Set<string>>(new Set());
  const hitProofTimerRef = useRef<number | null>(null);
  const hostTickTimerRef = useRef<number | null>(null);
  const lastBroadcastSyncRef = useRef<number>(0);
  const screenRef = useRef<ScreenId>('splash');
  const nicknameRef = useRef<string>(nickname);
  const isNavigatingFromPopStateRef = useRef(false);

  useEffect(() => {
    screenRef.current = screen;
  }, [screen]);

  useEffect(() => {
    nicknameRef.current = nickname;
  }, [nickname]);

  // Unlock Web Audio on first user interaction
  useEffect(() => {
    const unlock = () => sound.unlock();
    window.addEventListener('pointerdown', unlock, { once: true, passive: true });
    window.addEventListener('touchstart', unlock, { once: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('touchstart', unlock);
    };
  }, []);

  // Screen Wake Lock listener
  useEffect(() => {
    const onVis = wakeLockRef.current.handleVisibilityChange;
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      void wakeLockRef.current.release();
    };
  }, []);

  // Keep Wake Lock on during Lobby & Match; release on Home/Results
  useEffect(() => {
    if (screen === 'lobby' || screen === 'game' || screen === 'practice') {
      void wakeLockRef.current.request();
    } else {
      void wakeLockRef.current.release();
    }
  }, [screen]);

  // Clean navigation helper with History popstate support + instant scroll top
  const navigateTo = useCallback((next: ScreenId, replace = false) => {
    setScreen(next);
    window.scrollTo(0, 0);

    if (isNavigatingFromPopStateRef.current) {
      isNavigatingFromPopStateRef.current = false;
      return;
    }

    if (next === 'splash') return;
    try {
      const stateObj = { aimScreen: next };
      if (replace) {
        window.history.replaceState(stateObj, '');
      } else {
        window.history.pushState(stateObj, '');
      }
    } catch {
      // Ignore history API restrictions
    }
  }, []);

  const teardownNetwork = useCallback((notifyClients = true) => {
    if (hostTickTimerRef.current) {
      window.clearInterval(hostTickTimerRef.current);
      hostTickTimerRef.current = null;
    }
    if (hitProofTimerRef.current) {
      window.clearTimeout(hitProofTimerRef.current);
      hitProofTimerRef.current = null;
    }
    if (hostSessionRef.current) {
      hostSessionRef.current.destroy(notifyClients);
      hostSessionRef.current = null;
    }
    if (clientSessionRef.current) {
      clientSessionRef.current.destroy();
      clientSessionRef.current = null;
    }
    roomRef.current = null;
    setRoom(null);
    setIsHost(false);
    setSelfQuality('good');
    setActiveHitProof(null);
    setDisputeAlerts([]);
    setIsCreatingRoom(false);
    setIsJoiningRoom(false);
    hitHistoryRef.current.clear();
    processedShotIdsRef.current.clear();
    saveActiveRoom(null);
  }, []);

  // Cleanup everything on unmount
  useEffect(() => {
    return () => {
      teardownNetwork(false);
    };
  }, [teardownNetwork]);

  // Browser Back button (popstate) handling
  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const current = screenRef.current;
      const target = (event.state as { aimScreen?: ScreenId } | null)?.aimScreen;

      if (target === current) return;
      isNavigatingFromPopStateRef.current = true;

      if (current === 'practice') {
        navigateTo('home', true);
        return;
      }

      if (current === 'game' || current === 'results' || current === 'lobby') {
        teardownNetwork(true);
        navigateTo('home', true);
        return;
      }

      if (target && target !== 'splash') {
        navigateTo(target, true);
      } else {
        navigateTo('home', true);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [navigateTo, teardownNetwork]);

  const showHitProofTemporarily = useCallback((hit: HitProof) => {
    if (hitProofTimerRef.current) {
      window.clearTimeout(hitProofTimerRef.current);
    }
    setActiveHitProof(hit);
    hitProofTimerRef.current = window.setTimeout(() => {
      setActiveHitProof((prev) => (prev?.hitId === hit.hitId ? null : prev));
    }, 3400);
  }, []);

  // ---------------------------------------------------------------------------
  // Host Authoritative State Helpers
  // ---------------------------------------------------------------------------

  const commitHostState = useCallback(
    (next: RoomState, messageOverride?: HostToClientMessage) => {
      const stamped: RoomState = {
        ...next,
        lastSyncAt: Date.now(),
      };
      roomRef.current = stamped;
      setRoom(stamped);
      lastBroadcastSyncRef.current = stamped.lastSyncAt;

      if (hostSessionRef.current) {
        hostSessionRef.current.broadcast(
          messageOverride ?? { type: 'STATE_SYNC', state: stamped }
        );
      }
    },
    []
  );

  const endMatchAsHost = useCallback(
    (reason: 'time' | 'elimination' | 'host_ended') => {
      const current = roomRef.current;
      if (!current || current.phase === 'ended') return;

      const mode: GameMode = current.settings.mode ?? 'ffa';
      const sorted = [...current.players].sort(
        (a, b) => b.kills - a.kills || b.hp - a.hp || b.hits - a.hits
      );

      let winningTeam: RoomState['winningTeam'] = null;
      let alphaKills = 0;
      let betaKills = 0;
      for (const p of current.players) {
        if (p.team === 'alpha') alphaKills += p.kills;
        if (p.team === 'beta') betaKills += p.kills;
      }

      if (mode === 'teams') {
        if (alphaKills > betaKills) winningTeam = 'alpha';
        else if (betaKills > alphaKills) winningTeam = 'beta';
        else winningTeam = null;
      } else if (mode === 'juggernaut') {
        const boss = current.players.find((p) => p.isBoss);
        winningTeam = boss && boss.alive ? 'boss' : 'hunters';
      }

      const next: RoomState = {
        ...current,
        phase: 'ended',
        timeRemainingSec: reason === 'time' ? 0 : current.timeRemainingSec,
        winnerId: sorted[0]?.id ?? null,
        endReason: reason,
        winningTeam,
        alphaKills,
        betaKills,
      };

      commitHostState(next, { type: 'MATCH_END', state: { ...next, lastSyncAt: Date.now() } });
      sound.playVictory();
      navigateTo('results');
    },
    [commitHostState, navigateTo]
  );

  const startHostMatchTicker = useCallback(() => {
    if (hostTickTimerRef.current) window.clearInterval(hostTickTimerRef.current);

    hostTickTimerRef.current = window.setInterval(() => {
      const current = roomRef.current;
      if (!current || current.phase !== 'playing') return;

      const now = Date.now();
      let changed = false;

      // Handle respawns if enabled
      const updatedPlayers = current.players.map((p) => {
        if (!p.alive && p.respawnAt && now >= p.respawnAt) {
          changed = true;
          return {
            ...p,
            alive: true,
            hp: p.isBoss ? 300 : current.settings.maxHp,
            respawnAt: null,
          };
        }
        return p;
      });

      // Compute remaining match time
      let timeRemainingSec = current.timeRemainingSec;
      if (current.settings.durationSec > 0 && current.matchStartedAt) {
        const elapsed = Math.floor((now - current.matchStartedAt) / 1000);
        timeRemainingSec = Math.max(0, current.settings.durationSec - elapsed);
        if (timeRemainingSec <= 0) {
          const endedState: RoomState = {
            ...current,
            players: updatedPlayers,
            timeRemainingSec: 0,
          };
          roomRef.current = endedState;
          endMatchAsHost('time');
          return;
        }
      }

      // Full STATE_SYNC only when a respawn actually completes; ultra-compact timer delta every 5s
      if (changed) {
        commitHostState({
          ...current,
          players: updatedPlayers,
          timeRemainingSec,
        });
      } else if (now - lastBroadcastSyncRef.current >= 5000) {
        lastBroadcastSyncRef.current = now;
        const next: RoomState = {
          ...current,
          timeRemainingSec,
          lastSyncAt: now,
        };
        roomRef.current = next;
        setRoom(next);
        hostSessionRef.current?.broadcastDelta({ t: 'tm', rem: timeRemainingSec });
      }
    }, 500);
  }, [commitHostState, endMatchAsHost]);

  const handleHostIncomingMessage = useCallback(
    (
      knownPlayerId: string | null,
      msg: ClientToHostMessage,
      conn: HostPeerHandle
    ) => {
      const host = hostSessionRef.current;
      const current = roomRef.current;
      if (!host || !current) return;

      const senderId = knownPlayerId ?? ('playerId' in msg ? msg.playerId : null);

      if (msg.type === 'JOIN' || msg.type === 'REJOIN') {
        const existingIdx = current.players.findIndex((p) => p.id === msg.playerId);

        // Returning player (auto-rejoin or reconnect after signal drop)
        if (existingIdx >= 0) {
          const existingPlayer = current.players[existingIdx];
          host.bindPlayer(msg.playerId, conn);
          const updatedPlayers = current.players.map((p, idx) =>
            idx === existingIdx
              ? {
                  ...p,
                  connected: true,
                  quality: 'good' as ConnectionQuality,
                  nickname: msg.nickname.trim() || p.nickname,
                  lastSeenAt: Date.now(),
                }
              : p
          );
          const next: RoomState = {
            ...current,
            players: updatedPlayers,
            lastSyncAt: Date.now(),
          };
          roomRef.current = next;
          setRoom(next);
          lastBroadcastSyncRef.current = next.lastSyncAt;

          host.sendToConn(conn, {
            type: 'JOIN_ACCEPTED',
            playerId: msg.playerId,
            state: next,
            rejoined: true,
          });
          // Skip redundant broadcast if this was just a duplicate resend from an already-online player
          if (!existingPlayer.connected || msg.type === 'REJOIN') {
            host.broadcast({ type: 'STATE_SYNC', state: next }, msg.playerId);
          }
          return;
        }

        // New player joining checks
        if (msg.type === 'REJOIN') {
          host.sendToConn(conn, {
            type: 'JOIN_REJECTED',
            reason: 'invalid_request',
            message: 'Room session has reset. Please join again from Home.',
          });
          return;
        }

        if (current.players.length >= MAX_PLAYERS) {
          host.sendToConn(conn, {
            type: 'JOIN_REJECTED',
            reason: 'room_full',
            message: `This room is full (max ${MAX_PLAYERS} players).`,
          });
          return;
        }

        if (current.phase === 'playing') {
          host.sendToConn(conn, {
            type: 'JOIN_REJECTED',
            reason: 'match_in_progress',
            message: 'Match is already running. Wait for the next round.',
          });
          return;
        }

        host.bindPlayer(msg.playerId, conn);
        const alphaCount = current.players.filter((p) => p.team === 'alpha').length;
        const betaCount = current.players.filter((p) => p.team === 'beta').length;
        const newPlayer = createEmptyPlayer(
          msg.playerId,
          msg.nickname,
          false,
          current.settings.maxHp,
          msg.colorHex,
          msg.hsv
        );
        newPlayer.team = alphaCount <= betaCount ? 'alpha' : 'beta';
        const next: RoomState = {
          ...current,
          players: [...current.players, newPlayer],
          lastSyncAt: Date.now(),
        };
        roomRef.current = next;
        setRoom(next);
        lastBroadcastSyncRef.current = next.lastSyncAt;

        host.sendToConn(conn, {
          type: 'JOIN_ACCEPTED',
          playerId: msg.playerId,
          state: next,
          rejoined: false,
        });
        host.broadcast({ type: 'STATE_SYNC', state: next }, msg.playerId);
        return;
      }

      if (!senderId) return;

      if (msg.type === 'PING') {
        const idx = current.players.findIndex((p) => p.id === senderId);
        if (idx >= 0) {
          const p = current.players[idx];
          if (!p.connected || p.quality !== 'good') {
            commitHostState({
              ...current,
              players: current.players.map((pl) =>
                pl.id === senderId
                  ? { ...pl, connected: true, quality: 'good', lastSeenAt: Date.now() }
                  : pl
              ),
            });
          } else {
            p.lastSeenAt = Date.now();
          }
        }
        return;
      }

      if (msg.type === 'UPDATE_PLAYER') {
        const updatedPlayers = current.players.map((p) => {
          if (p.id !== senderId) return p;
          return {
            ...p,
            nickname: msg.nickname !== undefined ? msg.nickname.trim() || p.nickname : p.nickname,
            ready: msg.ready !== undefined ? msg.ready : p.ready,
            colorHex: msg.colorHex !== undefined ? msg.colorHex : p.colorHex,
            hsv: msg.hsv !== undefined ? msg.hsv : p.hsv,
            team: msg.team !== undefined ? msg.team : p.team,
            weapon: msg.weapon !== undefined ? msg.weapon : p.weapon,
            lastSeenAt: Date.now(),
          };
        });
        commitHostState({ ...current, players: updatedPlayers });
        return;
      }

      if (msg.type === 'SHOT_FIRED') {
        if (current.phase !== 'playing') return;
        const updatedPlayers = current.players.map((p) =>
          p.id === senderId ? { ...p, shots: p.shots + 1 } : p
        );
        const next = { ...current, players: updatedPlayers };
        roomRef.current = next;
        setRoom(next);
        return;
      }

      if (msg.type === 'HIT_CLAIM') {
        if (current.phase !== 'playing') return;
        const dedupId =
          msg.shotId || `hit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        if (msg.shotId) {
          if (processedShotIdsRef.current.has(msg.shotId)) return;
          if (processedShotIdsRef.current.size > 500) {
            processedShotIdsRef.current.clear();
          }
          processedShotIdsRef.current.add(msg.shotId);
        }
        const attacker = current.players.find((p) => p.id === senderId);
        const target = current.players.find((p) => p.id === msg.targetId);
        if (!attacker || !target || !attacker.alive || !target.alive) return;
        if (attacker.id === target.id) return;

        const mode: GameMode = current.settings.mode ?? 'ffa';

        // Strict Friendly Fire OFF
        if (mode === 'teams' && attacker.team && target.team && attacker.team === target.team) {
          return;
        }
        if (mode === 'juggernaut' && !attacker.isBoss && !target.isBoss) {
          return;
        }

        // Authoritative weapon + mode damage calculation
        const weaponId = getEffectiveWeapon(msg.weapon ?? attacker.weapon, mode);
        let damage = WEAPONS[weaponId].damage;
        if (mode === 'juggernaut' && attacker.isBoss) {
          damage *= 2;
        }
        const isCrit = Boolean(msg.crit);
        if (isCrit && mode !== 'sniper') {
          damage *= 2;
        }
        const isRevenge = Boolean(
          mode !== 'sniper' &&
            attacker.lastAttackerId &&
            attacker.lastAttackerId === target.id
        );
        if (isRevenge) {
          damage += 2;
        }

        const newHp = Math.max(0, target.hp - damage);
        const knockedOut = newHp <= 0;
        const now = Date.now();

        const hit: HitProof = {
          hitId: dedupId,
          attackerId: attacker.id,
          attackerName: attacker.nickname,
          targetId: target.id,
          targetName: target.nickname,
          damage,
          newHp,
          timestamp: now,
          crit: isCrit,
          revenge: isRevenge,
        };
        hitHistoryRef.current.set(dedupId, hit);

        let alphaKills = current.alphaKills ?? 0;
        let betaKills = current.betaKills ?? 0;
        if (knockedOut && mode === 'teams') {
          if (attacker.team === 'alpha') alphaKills += 1;
          else if (attacker.team === 'beta') betaKills += 1;
        }

        const updatedPlayers = current.players.map((p) => {
          if (p.id === attacker.id) {
            return {
              ...p,
              hits: p.hits + 1,
              kills: knockedOut ? p.kills + 1 : p.kills,
              crits: isCrit ? (p.crits ?? 0) + 1 : (p.crits ?? 0),
              revengeKills: isRevenge
                ? (p.revengeKills ?? 0) + (knockedOut ? 1 : 0)
                : (p.revengeKills ?? 0),
              lastAttackerId:
                knockedOut && p.lastAttackerId === target.id
                  ? null
                  : p.lastAttackerId,
            };
          }
          if (p.id === target.id) {
            return {
              ...p,
              hp: newHp,
              alive: !knockedOut,
              deaths: knockedOut ? p.deaths + 1 : p.deaths,
              lastAttackerId: attacker.id,
              respawnAt:
                knockedOut && current.settings.respawnEnabled
                  ? now + current.settings.respawnDelaySec * 1000
                  : null,
            };
          }
          return p;
        });

        const next: RoomState = {
          ...current,
          players: updatedPlayers,
          lastHit: hit,
          lastSyncAt: now,
          alphaKills,
          betaKills,
        };
        roomRef.current = next;
        setRoom(next);

        // Broadcast ONLY ultra-compact delta packet over MQTT (zero full STATE_SYNC spam)
        host.broadcastDelta({
          t: 'h',
          s: dedupId,
          f: attacker.id,
          v: target.id,
          d: damage,
          c: isCrit ? 1 : 0,
          rv: isRevenge ? 1 : 0,
          hp: newHp,
          ko: knockedOut ? 1 : 0,
        });

        if (target.id === selfId) {
          showHitProofTemporarily(hit);
        }

        // Check win conditions
        if (current.players.length > 1) {
          if (mode === 'teams' && !current.settings.respawnEnabled) {
            const alphaAlive = updatedPlayers.some((p) => p.team === 'alpha' && p.alive);
            const betaAlive = updatedPlayers.some((p) => p.team === 'beta' && p.alive);
            if (!alphaAlive || !betaAlive) {
              window.setTimeout(() => endMatchAsHost('elimination'), 900);
            }
          } else if (mode === 'juggernaut') {
            const bossAlive = updatedPlayers.some((p) => p.isBoss && p.alive);
            const huntersAlive = updatedPlayers.some((p) => !p.isBoss && p.alive);
            if (!bossAlive || !huntersAlive) {
              window.setTimeout(() => endMatchAsHost('elimination'), 900);
            }
          } else if (!current.settings.respawnEnabled) {
            const aliveCount = updatedPlayers.filter((p) => p.alive).length;
            if (aliveCount <= 1) {
              window.setTimeout(() => endMatchAsHost('elimination'), 900);
            }
          }
        }
        return;
      }

      if (msg.type === 'DISPUTE_HIT') {
        const hit = hitHistoryRef.current.get(msg.hitId);
        if (!hit || hit.disputed) return;
        hit.disputed = true;
        setDisputeAlerts((prev) => [
          ...prev.filter((d) => d.hitId !== hit.hitId),
          {
            hitId: hit.hitId,
            attackerId: hit.attackerId,
            attackerName: hit.attackerName,
            targetId: hit.targetId,
            targetName: hit.targetName,
            damage: hit.damage,
            snapshotDataUrl: hit.snapshotDataUrl,
            timestamp: Date.now(),
          },
        ]);
        return;
      }

      if (msg.type === 'LEAVE') {
        const remaining = current.players.filter((p) => p.id !== senderId);
        commitHostState({ ...current, players: remaining });
      }
    },
    [commitHostState, endMatchAsHost, selfId, showHitProofTemporarily]
  );

  // ---------------------------------------------------------------------------
  // Create Room (Host) & Join Room (Client)
  // ---------------------------------------------------------------------------

  const handleCreateRoom = useCallback(
    (attemptCode?: string) => {
      sound.unlock();
      setErrorMessage(null);
      setErrorRef(null);
      setNoticeMessage(null);
      setIsJoiningRoom(false);
      setIsCreatingRoom(true);

      const cleanName = nicknameRef.current.trim() || 'Player 1';
      saveNickname(cleanName);
      setNicknameState(cleanName);

      const code = attemptCode ? sanitizeRoomCode(attemptCode) : generateRoomCode();
      const savedColor = loadLastShirtColor();

      if (hostSessionRef.current) {
        hostSessionRef.current.destroy(false);
        hostSessionRef.current = null;
      }

      const initialSettings: MatchSettings = {
        ...DEFAULT_MATCH_SETTINGS,
        maxHp: localSettings.defaultMaxHp,
        damagePerHit: localSettings.defaultDamage,
        durationSec: localSettings.defaultDurationSec,
      };

      const initialRoom: RoomState = {
        roomCode: code,
        phase: 'lobby',
        settings: initialSettings,
        players: [
          createEmptyPlayer(
            selfId,
            cleanName,
            true,
            initialSettings.maxHp,
            savedColor?.colorHex ?? null,
            savedColor?.hsv ?? null
          ),
        ],
        timeRemainingSec: initialSettings.durationSec,
        matchStartedAt: null,
        lastSyncAt: Date.now(),
        lastHit: null,
        winnerId: null,
      };

      const session = new AimHostSession(
        code,
        {
          onReady: (openedCode) => {
            setIsCreatingRoom(false);
            roomRef.current = { ...initialRoom, roomCode: openedCode };
            setRoom(roomRef.current);
            setIsHost(true);
            setErrorMessage(null);
            setErrorRef(null);
            setNoticeMessage(null);
            saveActiveRoom(openedCode);
            navigateTo('lobby');
          },
          onError: (friendlyMessage, _retryable, refCode) => {
            setIsCreatingRoom(false);
            if (screenRef.current === 'home') {
              setErrorMessage(friendlyMessage);
              setErrorRef(refCode ?? null);
            } else {
              setNoticeMessage(friendlyMessage);
            }
          },
          onMessage: (pid, msg, handle) => {
            handleHostIncomingMessage(pid, msg, handle);
          },
          onConnectionClosed: (pid) => {
            if (!pid) return;
            const current = roomRef.current;
            if (!current) return;
            commitHostState({
              ...current,
              players: current.players.map((p) =>
                p.id === pid
                  ? { ...p, connected: false, quality: 'reconnecting' }
                  : p
              ),
            });
          },
        },
        selfId,
        cleanName
      );

      hostSessionRef.current = session;
      session.start();
    },
    [
      commitHostState,
      handleHostIncomingMessage,
      localSettings.defaultDamage,
      localSettings.defaultDurationSec,
      localSettings.defaultMaxHp,
      navigateTo,
      selfId,
    ]
  );

  const handleClientDelta = useCallback(
    (pkt: DeltaPacket) => {
      const current = roomRef.current;
      if (!current) return;

      if (pkt.t === 'tm') {
        const next: RoomState = {
          ...current,
          timeRemainingSec: pkt.rem,
          lastSyncAt: Date.now(),
        };
        roomRef.current = next;
        setRoom(next);
        return;
      }

      if (pkt.t === 'h') {
        if (processedShotIdsRef.current.has(pkt.s)) return;
        if (processedShotIdsRef.current.size > 500) {
          processedShotIdsRef.current.clear();
        }
        processedShotIdsRef.current.add(pkt.s);

        const attacker = current.players.find((p) => p.id === pkt.f);
        const target = current.players.find((p) => p.id === pkt.v);
        if (!attacker || !target) return;

        const knockedOut = pkt.ko === 1;
        const isCrit = pkt.c === 1;
        const isRevenge = pkt.rv === 1;
        const now = Date.now();
        const mode: GameMode = current.settings.mode ?? 'ffa';

        let alphaKills = current.alphaKills ?? 0;
        let betaKills = current.betaKills ?? 0;
        if (knockedOut && mode === 'teams') {
          if (attacker.team === 'alpha') alphaKills += 1;
          else if (attacker.team === 'beta') betaKills += 1;
        }

        const updatedPlayers = current.players.map((p) => {
          if (p.id === attacker.id) {
            return {
              ...p,
              hits: p.hits + 1,
              kills: knockedOut ? p.kills + 1 : p.kills,
              crits: isCrit ? (p.crits ?? 0) + 1 : (p.crits ?? 0),
              revengeKills: isRevenge
                ? (p.revengeKills ?? 0) + (knockedOut ? 1 : 0)
                : (p.revengeKills ?? 0),
              lastAttackerId:
                knockedOut && p.lastAttackerId === target.id
                  ? null
                  : p.lastAttackerId,
            };
          }
          if (p.id === target.id) {
            return {
              ...p,
              hp: pkt.hp,
              alive: !knockedOut,
              deaths: knockedOut ? p.deaths + 1 : p.deaths,
              lastAttackerId: attacker.id,
              respawnAt:
                knockedOut && current.settings.respawnEnabled
                  ? now + current.settings.respawnDelaySec * 1000
                  : null,
            };
          }
          return p;
        });

        const hit: HitProof = {
          hitId: pkt.s,
          attackerId: attacker.id,
          attackerName: attacker.nickname,
          targetId: target.id,
          targetName: target.nickname,
          damage: pkt.d,
          newHp: pkt.hp,
          timestamp: now,
          crit: isCrit,
          revenge: isRevenge,
        };

        const next: RoomState = {
          ...current,
          players: updatedPlayers,
          lastHit: hit,
          lastSyncAt: now,
          alphaKills,
          betaKills,
        };
        roomRef.current = next;
        setRoom(next);

        if (target.id === selfId) {
          showHitProofTemporarily(hit);
        }
      }
    },
    [selfId, showHitProofTemporarily]
  );

  const handleClientMessage = useCallback(
    (msg: HostToClientMessage) => {
      switch (msg.type) {
        case 'JOIN_ACCEPTED': {
          setIsJoiningRoom(false);
          setErrorMessage(null);
          setErrorRef(null);
          setNoticeMessage(null);
          setIsHost(false);
          roomRef.current = msg.state;
          setRoom(msg.state);
          saveActiveRoom(msg.state.roomCode);

          if (msg.state.phase === 'playing') {
            navigateTo('game');
          } else if (msg.state.phase === 'ended') {
            navigateTo('results');
          } else {
            navigateTo('lobby');
          }
          break;
        }
        case 'JOIN_REJECTED': {
          setIsJoiningRoom(false);
          setErrorMessage(msg.message);
          setErrorRef(msg.reason);
          teardownNetwork(false);
          break;
        }
        case 'STATE_SYNC': {
          roomRef.current = msg.state;
          setRoom(msg.state);
          if (msg.state.phase === 'lobby' && screenRef.current !== 'lobby') {
            navigateTo('lobby');
          }
          break;
        }
        case 'MATCH_START': {
          processedShotIdsRef.current.clear();
          roomRef.current = msg.state;
          setRoom(msg.state);
          setActiveHitProof(null);
          setDisputeAlerts([]);
          navigateTo('game');
          break;
        }
        case 'HIT_CONFIRMED': {
          roomRef.current = msg.state;
          setRoom(msg.state);
          if (msg.hit.targetId === selfId) {
            showHitProofTemporarily(msg.hit);
          }
          break;
        }
        case 'HIT_UNDONE': {
          roomRef.current = msg.state;
          setRoom(msg.state);
          setActiveHitProof((prev) =>
            prev?.hitId === msg.hitId ? null : prev
          );
          break;
        }
        case 'MATCH_END': {
          roomRef.current = msg.state;
          setRoom(msg.state);
          sound.playVictory();
          navigateTo('results');
          break;
        }
        case 'HOST_CLOSING': {
          teardownNetwork(false);
          setErrorMessage('The host closed the room.');
          navigateTo('home');
          break;
        }
        default:
          break;
      }
    },
    [navigateTo, selfId, showHitProofTemporarily, teardownNetwork]
  );

  const handleJoinRoom = useCallback(
    (rawCode: string) => {
      sound.unlock();
      const code = sanitizeRoomCode(rawCode);
      if (code.length !== 4) {
        setErrorMessage('Enter a valid 4-character room code.');
        setErrorRef('invalid-code');
        return;
      }

      const cleanName = nicknameRef.current.trim() || 'Player';
      saveNickname(cleanName);
      setNicknameState(cleanName);
      setErrorMessage(null);
      setErrorRef(null);
      setNoticeMessage(null);
      setIsCreatingRoom(false);
      setIsJoiningRoom(true);

      if (hostSessionRef.current) {
        hostSessionRef.current.destroy(false);
        hostSessionRef.current = null;
      }
      if (clientSessionRef.current) {
        clientSessionRef.current.destroy();
        clientSessionRef.current = null;
      }

      const savedColor = loadLastShirtColor();
      const canRejoin = loadActiveRoom() === code;

      const session = new AimClientSession(
        code,
        selfId,
        {
          onStatus: () => {},
          onQuality: (quality) => {
            setSelfQuality(quality);
          },
          onConnected: (isRejoin) => {
            if (isRejoin) {
              session.send({
                type: 'REJOIN',
                playerId: selfId,
                nickname: cleanName,
              });
            } else {
              session.send({
                type: 'JOIN',
                playerId: selfId,
                nickname: cleanName,
                colorHex: savedColor?.colorHex ?? null,
                hsv: savedColor?.hsv ?? null,
              });
            }
          },
          onMessage: (msg) => {
            handleClientMessage(msg);
          },
          onDelta: (pkt) => {
            handleClientDelta(pkt);
          },
          onFailed: (friendlyMessage, refCode) => {
            setIsJoiningRoom(false);
            setErrorMessage(friendlyMessage);
            setErrorRef(refCode ?? null);
          },
        },
        canRejoin
      );

      clientSessionRef.current = session;
      session.start();
    },
    [handleClientDelta, handleClientMessage, selfId]
  );

  // ---------------------------------------------------------------------------
  // Shared Player / Host Actions
  // ---------------------------------------------------------------------------

  const handleUpdateSettings = useCallback(
    (next: MatchSettings) => {
      if (!isHost || !roomRef.current) return;
      const current = roomRef.current;
      let players = current.players;
      let bossPlayerId = next.bossPlayerId ?? current.settings.bossPlayerId ?? null;

      if (next.mode === 'teams' && players.some((p) => !p.team)) {
        players = players.map((p, idx) => ({
          ...p,
          team: p.team ?? (idx % 2 === 0 ? 'alpha' : 'beta'),
        }));
      }
      if (next.mode === 'juggernaut' && !bossPlayerId) {
        bossPlayerId = selfId;
      }

      commitHostState({
        ...current,
        players,
        settings: { ...next, bossPlayerId },
        timeRemainingSec: next.durationSec,
      });
    },
    [commitHostState, isHost, selfId]
  );

  const handleSelectWeapon = useCallback(
    (weapon: WeaponId) => {
      if (isHost && roomRef.current) {
        commitHostState({
          ...roomRef.current,
          players: roomRef.current.players.map((p) =>
            p.id === selfId ? { ...p, weapon } : p
          ),
        });
      } else if (clientSessionRef.current) {
        clientSessionRef.current.send({
          type: 'UPDATE_PLAYER',
          playerId: selfId,
          weapon,
        });
      }
    },
    [commitHostState, isHost, selfId]
  );

  const handleSwapTeam = useCallback(
    (targetPlayerId: string, team: TeamId) => {
      if (isHost && roomRef.current) {
        commitHostState({
          ...roomRef.current,
          players: roomRef.current.players.map((p) =>
            p.id === targetPlayerId ? { ...p, team } : p
          ),
        });
      } else if (targetPlayerId === selfId && clientSessionRef.current) {
        clientSessionRef.current.send({
          type: 'UPDATE_PLAYER',
          playerId: selfId,
          team,
        });
      }
    },
    [commitHostState, isHost, selfId]
  );

  const handleAutoBalanceTeams = useCallback(() => {
    if (!isHost || !roomRef.current) return;
    const current = roomRef.current;
    const shuffled = [...current.players].sort(() => Math.random() - 0.5);
    const teamById = new Map<string, TeamId>();
    shuffled.forEach((p, idx) => {
      teamById.set(p.id, idx % 2 === 0 ? 'alpha' : 'beta');
    });
    commitHostState({
      ...current,
      players: current.players.map((p) => ({
        ...p,
        team: teamById.get(p.id) ?? 'alpha',
      })),
    });
  }, [commitHostState, isHost]);

  const handleSelectBoss = useCallback(
    (bossPlayerId: string) => {
      if (!isHost || !roomRef.current) return;
      commitHostState({
        ...roomRef.current,
        settings: { ...roomRef.current.settings, bossPlayerId },
      });
    },
    [commitHostState, isHost]
  );

  const handleSaveColor = useCallback(
    (colorHex: string, hsv: HSV) => {
      saveLastShirtColor(colorHex, hsv);

      if (isHost && roomRef.current) {
        commitHostState({
          ...roomRef.current,
          players: roomRef.current.players.map((p) =>
            p.id === selfId ? { ...p, colorHex, hsv } : p
          ),
        });
      } else if (clientSessionRef.current) {
        clientSessionRef.current.send({
          type: 'UPDATE_PLAYER',
          playerId: selfId,
          colorHex,
          hsv,
        });
      }
    },
    [commitHostState, isHost, selfId]
  );

  const handleToggleReady = useCallback(() => {
    const current = roomRef.current;
    if (!current) return;
    const me = current.players.find((p) => p.id === selfId);
    if (!me) return;
    const nextReady = !me.ready;

    if (isHost) {
      commitHostState({
        ...current,
        players: current.players.map((p) =>
          p.id === selfId ? { ...p, ready: nextReady } : p
        ),
      });
    } else if (clientSessionRef.current) {
      clientSessionRef.current.send({
        type: 'UPDATE_PLAYER',
        playerId: selfId,
        ready: nextReady,
      });
    }
  }, [commitHostState, isHost, selfId]);

  const handleStartMatch = useCallback(
    (force = false) => {
      if (!isHost || !roomRef.current) return;
      const current = roomRef.current;
      const mode: GameMode = current.settings.mode ?? 'ffa';

      if (mode === 'teams') {
        const alphaCount = current.players.filter((p) => p.team === 'alpha').length;
        const betaCount = current.players.filter((p) => p.team === 'beta').length;
        if (alphaCount < 2 || betaCount < 2) return;
      }

      const allLocked = current.players.every((p) => Boolean(p.colorHex));
      if (!force && !allLocked) return;

      let chosenBossId: string | null = null;
      if (mode === 'juggernaut' && current.players.length > 0) {
        const candidate = current.players.find(
          (p) => p.id === current.settings.bossPlayerId
        );
        chosenBossId =
          candidate?.id ??
          current.players[Math.floor(Math.random() * current.players.length)].id;
      }

      const now = Date.now();
      hitHistoryRef.current.clear();
      processedShotIdsRef.current.clear();
      setDisputeAlerts([]);
      setActiveHitProof(null);

      const started: RoomState = {
        ...current,
        phase: 'playing',
        matchStartedAt: now,
        timeRemainingSec: current.settings.durationSec,
        lastSyncAt: now,
        lastHit: null,
        winnerId: null,
        winningTeam: null,
        alphaKills: 0,
        betaKills: 0,
        endReason: undefined,
        settings: {
          ...current.settings,
          bossPlayerId: chosenBossId,
        },
        players: current.players.map((p) => {
          const isBoss = mode === 'juggernaut' && p.id === chosenBossId;
          const maxHp = isBoss ? 300 : current.settings.maxHp;
          return {
            ...p,
            hp: maxHp,
            maxHp,
            alive: true,
            isBoss,
            weapon: mode === 'sniper' ? 'sniper' : getEffectiveWeapon(p.weapon, mode),
            respawnAt: null,
            kills: 0,
            deaths: 0,
            shots: 0,
            hits: 0,
            crits: 0,
            revengeKills: 0,
            lastAttackerId: null,
          };
        }),
      };

      commitHostState(started, { type: 'MATCH_START', state: started });
      startHostMatchTicker();
      navigateTo('game');
    },
    [commitHostState, isHost, navigateTo, startHostMatchTicker]
  );

  // Track shots strictly locally so rapid SMG sprays never spam MQTT brokers
  const handleShotFired = useCallback(() => {
    const current = roomRef.current;
    if (!current) return;
    const next: RoomState = {
      ...current,
      players: current.players.map((p) =>
        p.id === selfId ? { ...p, shots: p.shots + 1 } : p
      ),
    };
    roomRef.current = next;
    setRoom(next);
  }, [selfId]);

  const handleHitClaim = useCallback(
    (
      targetId: string,
      shotId?: string,
      meta?: { weapon?: WeaponId; crit?: boolean }
    ) => {
      const current = roomRef.current;
      if (!current) return;

      if (isHost) {
        const selfHandle: HostPeerHandle = { id: selfId, send: () => {} };
        handleHostIncomingMessage(
          selfId,
          {
            type: 'HIT_CLAIM',
            playerId: selfId,
            targetId,
            timestamp: Date.now(),
            shotId,
            weapon: meta?.weapon,
            crit: meta?.crit,
          },
          selfHandle
        );
      } else {
        clientSessionRef.current?.send({
          type: 'HIT_CLAIM',
          playerId: selfId,
          targetId,
          timestamp: Date.now(),
          shotId,
          weapon: meta?.weapon,
          crit: meta?.crit,
        });
      }
    },
    [handleHostIncomingMessage, isHost, selfId]
  );

  const handleDisputeHit = useCallback(
    (hitId: string) => {
      setActiveHitProof((prev) =>
        prev && prev.hitId === hitId ? { ...prev, disputed: true } : prev
      );
      if (isHost) {
        const hit = hitHistoryRef.current.get(hitId);
        if (hit && !hit.disputed) {
          hit.disputed = true;
          setDisputeAlerts((prev) => [
            ...prev.filter((d) => d.hitId !== hitId),
            {
              hitId: hit.hitId,
              attackerId: hit.attackerId,
              attackerName: hit.attackerName,
              targetId: hit.targetId,
              targetName: hit.targetName,
              damage: hit.damage,
              snapshotDataUrl: hit.snapshotDataUrl,
              timestamp: Date.now(),
            },
          ]);
        }
      } else {
        clientSessionRef.current?.send({
          type: 'DISPUTE_HIT',
          playerId: selfId,
          hitId,
        });
      }
    },
    [isHost, selfId]
  );

  const handleResolveDispute = useCallback(
    (hitId: string, undo: boolean) => {
      setDisputeAlerts((prev) => prev.filter((d) => d.hitId !== hitId));
      if (!undo || !isHost || !roomRef.current) return;

      const hit = hitHistoryRef.current.get(hitId);
      if (!hit) return;

      const current = roomRef.current;
      const wasKnockout = hit.newHp <= 0;

      const updatedPlayers = current.players.map((p) => {
        if (p.id === hit.targetId) {
          const restoredHp = Math.min(p.maxHp, p.hp + hit.damage);
          return {
            ...p,
            hp: restoredHp,
            alive: true,
            respawnAt: null,
            deaths: wasKnockout ? Math.max(0, p.deaths - 1) : p.deaths,
          };
        }
        if (p.id === hit.attackerId) {
          return {
            ...p,
            hits: Math.max(0, p.hits - 1),
            kills: wasKnockout ? Math.max(0, p.kills - 1) : p.kills,
          };
        }
        return p;
      });

      hitHistoryRef.current.delete(hitId);

      const next: RoomState = {
        ...current,
        players: updatedPlayers,
        lastSyncAt: Date.now(),
      };
      commitHostState(next, { type: 'HIT_UNDONE', hitId, state: next });
      setActiveHitProof((prev) => (prev?.hitId === hitId ? null : prev));
    },
    [commitHostState, isHost]
  );

  const handleRematch = useCallback(() => {
    if (!isHost || !roomRef.current) return;
    if (hostTickTimerRef.current) {
      window.clearInterval(hostTickTimerRef.current);
      hostTickTimerRef.current = null;
    }
    const current = roomRef.current;
    hitHistoryRef.current.clear();
    processedShotIdsRef.current.clear();
    setActiveHitProof(null);
    setDisputeAlerts([]);

    const resetRoom: RoomState = {
      ...current,
      phase: 'lobby',
      matchStartedAt: null,
      timeRemainingSec: current.settings.durationSec,
      lastHit: null,
      winnerId: null,
      winningTeam: null,
      alphaKills: 0,
      betaKills: 0,
      endReason: undefined,
      players: current.players.map((p) => ({
        ...p,
        hp: current.settings.maxHp,
        maxHp: current.settings.maxHp,
        alive: true,
        isBoss: false,
        respawnAt: null,
        ready: p.isHost,
        kills: 0,
        deaths: 0,
        shots: 0,
        hits: 0,
        crits: 0,
        revengeKills: 0,
        lastAttackerId: null,
      })),
    };

    commitHostState(resetRoom);
    navigateTo('lobby');
  }, [commitHostState, isHost, navigateTo]);

  const handleLeaveToHome = useCallback(() => {
    if (!isHost && clientSessionRef.current) {
      clientSessionRef.current.send({ type: 'LEAVE', playerId: selfId });
    }
    teardownNetwork(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    navigateTo('home');
  }, [isHost, navigateTo, selfId, teardownNetwork]);

  const handleUpdateLocalSettings = useCallback((next: LocalSettings) => {
    setLocalSettings(next);
    saveLocalSettings(next);
    sound.setMuted(next.muted);
  }, []);

  const handleNicknameChange = useCallback((value: string) => {
    setNicknameState(value);
    saveNickname(value);
  }, []);

  // ---------------------------------------------------------------------------
  // Render Active Screen
  // ---------------------------------------------------------------------------

  if (screen === 'splash') {
    return <SplashIntro onDone={() => navigateTo('home', true)} />;
  }

  return (
    <>
      {screen === 'home' && (
        <HomeScreen
          nickname={nickname}
          onNicknameChange={handleNicknameChange}
          onCreateRoom={() => handleCreateRoom()}
          onJoinRoom={handleJoinRoom}
          onPracticeMode={() => {
            sound.unlock();
            navigateTo('practice');
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          isCreatingRoom={isCreatingRoom}
          isJoiningRoom={isJoiningRoom}
          errorMessage={errorMessage}
          errorRef={errorRef}
        />
      )}

      {screen === 'lobby' && room && (
        <LobbyScreen
          room={room}
          selfId={selfId}
          isHost={isHost}
          selfQuality={selfQuality}
          onUpdateSettings={handleUpdateSettings}
          onSaveColor={handleSaveColor}
          onSelectWeapon={handleSelectWeapon}
          onSwapTeam={handleSwapTeam}
          onAutoBalanceTeams={handleAutoBalanceTeams}
          onSelectBoss={handleSelectBoss}
          onToggleReady={handleToggleReady}
          onStartMatch={handleStartMatch}
          onLeaveRoom={handleLeaveToHome}
          noticeMessage={noticeMessage}
        />
      )}

      {screen === 'game' && room && (
        <GameScreen
          mode="multiplayer"
          room={room}
          selfId={selfId}
          isHost={isHost}
          localSettings={localSettings}
          selfQuality={selfQuality}
          activeHitProof={activeHitProof}
          disputeAlerts={disputeAlerts}
          onDismissHitProof={() => setActiveHitProof(null)}
          onDisputeHit={handleDisputeHit}
          onResolveDispute={handleResolveDispute}
          onShotFired={handleShotFired}
          onHitClaim={handleHitClaim}
          onEndMatch={() => endMatchAsHost('host_ended')}
          onLeave={handleLeaveToHome}
        />
      )}

      {screen === 'practice' && (
        <GameScreen
          mode="practice"
          room={null}
          selfId={selfId}
          isHost={true}
          localSettings={localSettings}
          selfQuality="good"
          activeHitProof={null}
          disputeAlerts={[]}
          onDismissHitProof={() => {}}
          onDisputeHit={() => {}}
          onResolveDispute={() => {}}
          onShotFired={() => {}}
          onHitClaim={() => {}}
          onLeave={() => navigateTo('home')}
        />
      )}

      {screen === 'results' && room && (
        <ResultsScreen
          room={room}
          selfId={selfId}
          isHost={isHost}
          onRematch={handleRematch}
          onBackToHome={handleLeaveToHome}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          settings={localSettings}
          onUpdateSettings={handleUpdateLocalSettings}
          onClose={() => setSettingsOpen(false)}
          connectionMode={connectionMode}
        />
      )}
    </>
  );
}
