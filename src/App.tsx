import { useCallback, useEffect, useRef, useState } from 'react';
import { GameScreen } from './components/GameScreen';
import { HomeScreen } from './components/HomeScreen';
import { LanJoinView } from './components/LanJoinView';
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
  clampHitSnapshot,
  generateRoomCode,
  getConnectionMode,
  sanitizeRoomCode,
} from './lib/network';
import { sound } from './lib/sound';
import {
  getOrCreatePlayerId,
  loadLastShirtColor,
  loadLocalSettings,
  loadNickname,
  saveActiveRoom,
  saveLastShirtColor,
  saveLocalSettings,
  saveNickname,
} from './lib/storage';
import {
  ClientToHostMessage,
  ConnectionQuality,
  DEFAULT_MATCH_SETTINGS,
  DisputeAlert,
  HSV,
  HitProof,
  HostToClientMessage,
  LocalSettings,
  MAX_PLAYERS,
  MatchSettings,
  PlayerState,
  RoomState,
  ScreenId,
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

  // Room & LAN pairing state
  const [room, setRoom] = useState<RoomState | null>(null);
  const [isHost, setIsHost] = useState(false);
  const [selfQuality, setSelfQuality] = useState<ConnectionQuality>('good');
  const [connectionMode] = useState<ConnectionMode>(() => getConnectionMode());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);
  const [lanJoinOpen, setLanJoinOpen] = useState(false);
  const [lanJoinError, setLanJoinError] = useState<string | null>(null);
  const [pairSuccessTick, setPairSuccessTick] = useState(0);
  const [pairError, setPairError] = useState<{
    pairId: string;
    message: string;
  } | null>(null);

  // Active hit proof & disputes
  const [activeHitProof, setActiveHitProof] = useState<HitProof | null>(null);
  const [disputeAlerts, setDisputeAlerts] = useState<DisputeAlert[]>([]);

  // Refs for authoritative Host logic & safe cleanup
  const roomRef = useRef<RoomState | null>(null);
  const hostSessionRef = useRef<AimHostSession | null>(null);
  const clientSessionRef = useRef<AimClientSession | null>(null);
  const wakeLockRef = useRef<WakeLockGuard>(new WakeLockGuard());
  const hitHistoryRef = useRef<Map<string, HitProof>>(new Map());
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
    return () => window.removeEventListener('pointerdown', unlock);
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
    setLanJoinOpen(false);
    setLanJoinError(null);
    setPairError(null);
    hitHistoryRef.current.clear();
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

      const sorted = [...current.players].sort(
        (a, b) => b.kills - a.kills || b.hp - a.hp || b.hits - a.hits
      );
      const next: RoomState = {
        ...current,
        phase: 'ended',
        timeRemainingSec: reason === 'time' ? 0 : current.timeRemainingSec,
        winnerId: sorted[0]?.id ?? null,
        endReason: reason,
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
            hp: current.settings.maxHp,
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

      // Broadcast only on meaningful change OR every 5 seconds for timer sync
      const dueForTimerSync = now - lastBroadcastSyncRef.current >= 5000;
      if (changed || dueForTimerSync) {
        commitHostState({
          ...current,
          players: updatedPlayers,
          timeRemainingSec,
        });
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
          host.broadcast({ type: 'STATE_SYNC', state: next }, msg.playerId);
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
            message: 'This room is full (max 8 players).',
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
        const newPlayer = createEmptyPlayer(
          msg.playerId,
          msg.nickname,
          false,
          current.settings.maxHp,
          msg.colorHex,
          msg.hsv
        );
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
        // Update locally without flooding network on every missed shot
        const next = { ...current, players: updatedPlayers };
        roomRef.current = next;
        setRoom(next);
        return;
      }

      if (msg.type === 'HIT_CLAIM') {
        if (current.phase !== 'playing') return;
        const attacker = current.players.find((p) => p.id === senderId);
        const target = current.players.find((p) => p.id === msg.targetId);
        if (!attacker || !target || !attacker.alive || !target.alive) return;
        if (attacker.id === target.id) return;

        const damage = current.settings.damagePerHit;
        const newHp = Math.max(0, target.hp - damage);
        const knockedOut = newHp <= 0;
        const hitId = `hit-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

        const hit: HitProof = {
          hitId,
          attackerId: attacker.id,
          attackerName: attacker.nickname,
          targetId: target.id,
          targetName: target.nickname,
          damage,
          newHp,
          timestamp: Date.now(),
          snapshotDataUrl: msg.snapshotDataUrl,
        };
        hitHistoryRef.current.set(hitId, hit);

        const updatedPlayers = current.players.map((p) => {
          if (p.id === attacker.id) {
            return {
              ...p,
              hits: p.hits + 1,
              kills: knockedOut ? p.kills + 1 : p.kills,
            };
          }
          if (p.id === target.id) {
            return {
              ...p,
              hp: newHp,
              alive: !knockedOut,
              deaths: knockedOut ? p.deaths + 1 : p.deaths,
              respawnAt:
                knockedOut && current.settings.respawnEnabled
                  ? Date.now() + current.settings.respawnDelaySec * 1000
                  : null,
            };
          }
          return p;
        });

        const next: RoomState = {
          ...current,
          players: updatedPlayers,
          lastHit: hit,
          lastSyncAt: Date.now(),
        };

        commitHostState(next, { type: 'HIT_CONFIRMED', hit, state: next });

        if (target.id === selfId) {
          showHitProofTemporarily(hit);
        }

        // Check elimination win condition when respawn is off
        if (!current.settings.respawnEnabled && current.players.length > 1) {
          const aliveCount = updatedPlayers.filter((p) => p.alive).length;
          if (aliveCount <= 1) {
            window.setTimeout(() => endMatchAsHost('elimination'), 900);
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
      setNoticeMessage(null);
      setPairError(null);
      setLanJoinOpen(false);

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
            roomRef.current = { ...initialRoom, roomCode: openedCode };
            setRoom(roomRef.current);
            setIsHost(true);
            setErrorMessage(null);
            setNoticeMessage(null);
            saveActiveRoom(openedCode);
            navigateTo('lobby');
          },
          onError: (friendlyMessage) => {
            if (screenRef.current === 'home') {
              setErrorMessage(friendlyMessage);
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
          onPeerPaired: () => {
            setPairError(null);
            setPairSuccessTick((prev) => prev + 1);
          },
          onPairFailed: (pairId, friendlyMessage) => {
            setPairError({ pairId, message: friendlyMessage });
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

  const handleClientMessage = useCallback(
    (msg: HostToClientMessage) => {
      switch (msg.type) {
        case 'JOIN_ACCEPTED': {
          setLanJoinOpen(false);
          setLanJoinError(null);
          setErrorMessage(null);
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
          setLanJoinError(msg.message);
          setErrorMessage(msg.message);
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

  const createFreshClientSession = useCallback(() => {
    if (clientSessionRef.current) {
      clientSessionRef.current.destroy();
      clientSessionRef.current = null;
    }

    const cleanName = nicknameRef.current.trim() || 'Player';
    const savedColor = loadLastShirtColor();

    const session = new AimClientSession('LAN', selfId, {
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
      onFailed: (friendlyMessage) => {
        setLanJoinError(friendlyMessage);
      },
    });

    clientSessionRef.current = session;
    return session;
  }, [handleClientMessage, selfId]);

  const handleOpenJoinWifiRoom = useCallback(() => {
    sound.unlock();
    const cleanName = nicknameRef.current.trim() || 'Player';
    saveNickname(cleanName);
    setNicknameState(cleanName);
    setErrorMessage(null);
    setLanJoinError(null);
    createFreshClientSession();
    setLanJoinOpen(true);
  }, [createFreshClientSession]);

  const handleOfferScanned = useCallback(
    async (offerCode: string) => {
      setLanJoinError(null);
      const session = clientSessionRef.current ?? createFreshClientSession();
      return session.acceptLanOfferAndCreateAnswer(offerCode);
    },
    [createFreshClientSession]
  );

  const handleResetLanJoin = useCallback(() => {
    setLanJoinError(null);
    createFreshClientSession();
  }, [createFreshClientSession]);

  const handleCancelLanJoin = useCallback(() => {
    if (clientSessionRef.current) {
      clientSessionRef.current.destroy();
      clientSessionRef.current = null;
    }
    setLanJoinError(null);
    setLanJoinOpen(false);
  }, []);

  const handleCreateLanOffer = useCallback(async () => {
    const host = hostSessionRef.current;
    if (!host) {
      throw new Error('Room is not ready yet.');
    }
    setPairError(null);
    return host.createLanOffer();
  }, []);

  const handleAcceptLanAnswer = useCallback(
    async (pairId: string, answerCode: string) => {
      const host = hostSessionRef.current;
      if (!host) {
        return { ok: false as const, error: 'Room is not ready yet.' };
      }
      setPairError(null);
      return host.acceptLanAnswer(pairId, answerCode);
    },
    []
  );

  const handleCancelLanOffer = useCallback((pairId?: string) => {
    setPairError(null);
    hostSessionRef.current?.cancelPendingOffer(pairId);
  }, []);

  // ---------------------------------------------------------------------------
  // Shared Player / Host Actions
  // ---------------------------------------------------------------------------

  const handleUpdateSettings = useCallback(
    (next: MatchSettings) => {
      if (!isHost || !roomRef.current) return;
      commitHostState({
        ...roomRef.current,
        settings: next,
        timeRemainingSec: next.durationSec,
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
      const allLocked = current.players.every((p) => Boolean(p.colorHex));
      if (!force && !allLocked) return;

      const now = Date.now();
      hitHistoryRef.current.clear();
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
        endReason: undefined,
        players: current.players.map((p) => ({
          ...p,
          hp: current.settings.maxHp,
          maxHp: current.settings.maxHp,
          alive: true,
          respawnAt: null,
          kills: 0,
          deaths: 0,
          shots: 0,
          hits: 0,
        })),
      };

      commitHostState(started, { type: 'MATCH_START', state: started });
      startHostMatchTicker();
      navigateTo('game');
    },
    [commitHostState, isHost, navigateTo, startHostMatchTicker]
  );

  const handleShotFired = useCallback(() => {
    const current = roomRef.current;
    if (!current) return;

    if (isHost) {
      const next: RoomState = {
        ...current,
        players: current.players.map((p) =>
          p.id === selfId ? { ...p, shots: p.shots + 1 } : p
        ),
      };
      roomRef.current = next;
      setRoom(next);
    } else {
      clientSessionRef.current?.send({
        type: 'SHOT_FIRED',
        playerId: selfId,
      });
    }
  }, [isHost, selfId]);

  const handleHitClaim = useCallback(
    (targetId: string, snapshotDataUrl?: string) => {
      const current = roomRef.current;
      if (!current) return;

      const safeSnapshot = clampHitSnapshot(snapshotDataUrl);

      if (isHost) {
        // Process Host's own shot through the exact same sequential authority rules
        const selfHandle: HostPeerHandle = { id: selfId, send: () => {} };
        handleHostIncomingMessage(
          selfId,
          {
            type: 'HIT_CLAIM',
            playerId: selfId,
            targetId,
            timestamp: Date.now(),
            snapshotDataUrl: safeSnapshot,
          },
          selfHandle
        );
      } else {
        clientSessionRef.current?.send({
          type: 'HIT_CLAIM',
          playerId: selfId,
          targetId,
          timestamp: Date.now(),
          snapshotDataUrl: safeSnapshot,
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
    setActiveHitProof(null);
    setDisputeAlerts([]);

    const resetRoom: RoomState = {
      ...current,
      phase: 'lobby',
      matchStartedAt: null,
      timeRemainingSec: current.settings.durationSec,
      lastHit: null,
      winnerId: null,
      endReason: undefined,
      players: current.players.map((p) => ({
        ...p,
        hp: current.settings.maxHp,
        maxHp: current.settings.maxHp,
        alive: true,
        respawnAt: null,
        ready: p.isHost,
        kills: 0,
        deaths: 0,
        shots: 0,
        hits: 0,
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
      {screen === 'home' && !lanJoinOpen && (
        <HomeScreen
          nickname={nickname}
          onNicknameChange={handleNicknameChange}
          onCreateRoom={() => handleCreateRoom()}
          onJoinWifiRoom={handleOpenJoinWifiRoom}
          onPracticeMode={() => {
            sound.unlock();
            navigateTo('practice');
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          errorMessage={errorMessage}
        />
      )}

      {screen === 'home' && lanJoinOpen && (
        <LanJoinView
          onOfferScanned={handleOfferScanned}
          onResetAttempt={handleResetLanJoin}
          onCancel={handleCancelLanJoin}
          connectionError={lanJoinError}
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
          onToggleReady={handleToggleReady}
          onStartMatch={handleStartMatch}
          onLeaveRoom={handleLeaveToHome}
          noticeMessage={noticeMessage}
          onCreateLanOffer={handleCreateLanOffer}
          onAcceptLanAnswer={handleAcceptLanAnswer}
          onCancelLanOffer={handleCancelLanOffer}
          pairSuccessTick={pairSuccessTick}
          pairError={pairError}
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
