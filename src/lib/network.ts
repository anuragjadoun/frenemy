import Peer, { DataConnection, PeerOptions } from 'peerjs';
import {
  AdvancedNetworkConfig,
  ClientToHostMessage,
  ConnectionQuality,
  HostToClientMessage,
} from '../types';
import { loadNetworkConfig } from './storage';

/**
 * Room Code & Peer ID Helpers
 * ----------------------------
 * Generates unambiguous 4-character room codes excluding O, 0, I, 1.
 * Host peer IDs are always lowercased as `frenemy-game-${code}` so case
 * mismatches never cause "Room Not Found" errors.
 */
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateRoomCode(): string {
  let code = '';
  const values =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? crypto.getRandomValues(new Uint8Array(4))
      : null;

  for (let i = 0; i < 4; i++) {
    const idx = values
      ? values[i] % ROOM_ALPHABET.length
      : Math.floor(Math.random() * ROOM_ALPHABET.length);
    code += ROOM_ALPHABET[idx];
  }
  return code;
}

export function sanitizeRoomCode(input: string): string {
  return input
    .replace(/[\s-]+/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
}

export function toHostPeerId(roomCode: string): string {
  const normalized = sanitizeRoomCode(roomCode);
  return `frenemy-game-${normalized.toLowerCase()}`;
}

/**
 * ICE & Signaling Server Configuration
 * ------------------------------------
 * Fetches optional relay settings from `/api/ice` (2.5s timeout) so deployed
 * builds automatically work across Jio/Airtel/Wi-Fi/Hotspot without database
 * storage. Falls back silently to Google's public STUN servers when unavailable
 * (e.g. local or preview environments).
 *
 * Manual overrides saved in Settings -> "Advanced Network" are still honored.
 */
const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

const ICE_FETCH_TIMEOUT_MS = 2500;
const VALID_ICE_URL_RE = /^(?:turns?|stuns?):/i;

function isValidIceServerEntry(entry: unknown): entry is RTCIceServer {
  if (!entry || typeof entry !== 'object') return false;
  const candidate = entry as { urls?: unknown };
  if (typeof candidate.urls === 'string') {
    return VALID_ICE_URL_RE.test(candidate.urls.trim());
  }
  if (Array.isArray(candidate.urls) && candidate.urls.length > 0) {
    return candidate.urls.every(
      (u) => typeof u === 'string' && VALID_ICE_URL_RE.test(u.trim())
    );
  }
  return false;
}

export async function fetchIceServers(
  timeoutMs = ICE_FETCH_TIMEOUT_MS
): Promise<RTCIceServer[]> {
  if (typeof fetch !== 'function') {
    return [...DEFAULT_ICE_SERVERS];
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch('/api/ice', {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return [...DEFAULT_ICE_SERVERS];

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return [...DEFAULT_ICE_SERVERS];
    }

    const data = (await res.json()) as { iceServers?: unknown };
    if (!Array.isArray(data?.iceServers)) {
      return [...DEFAULT_ICE_SERVERS];
    }

    const valid = data.iceServers.filter(isValidIceServerEntry);
    return valid.length > 0 ? valid : [...DEFAULT_ICE_SERVERS];
  } catch {
    // Preview environments without /api/ice silently use default STUN servers
    return [...DEFAULT_ICE_SERVERS];
  } finally {
    window.clearTimeout(timer);
  }
}

export function buildPeerOptions(
  overrideConfig?: AdvancedNetworkConfig,
  fetchedIceServers?: RTCIceServer[]
): PeerOptions {
  const cfg = overrideConfig ?? loadNetworkConfig();
  const manualRelayRaw = cfg.relayUrl.trim();

  let iceServers: RTCIceServer[];

  if (manualRelayRaw.length > 0) {
    // Honor manual relay override saved in Settings -> Advanced Network
    iceServers = [...DEFAULT_ICE_SERVERS];
    const parsedManualUrls = manualRelayRaw
      .split(',')
      .map((u) => u.trim())
      .filter((u) => u.length > 0);
    const turnServer: RTCIceServer = {
      urls: parsedManualUrls.length === 1 ? parsedManualUrls[0] : parsedManualUrls,
    };
    if (cfg.relayUsername.trim().length > 0) {
      turnServer.username = cfg.relayUsername.trim();
    }
    if (cfg.relayPassword.length > 0) {
      turnServer.credential = cfg.relayPassword;
    }
    iceServers.push(turnServer);
  } else if (fetchedIceServers && fetchedIceServers.length > 0) {
    iceServers = fetchedIceServers.map((server) => ({ ...server }));
  } else {
    iceServers = [...DEFAULT_ICE_SERVERS];
  }

  const options: PeerOptions = {
    debug: 0,
    config: {
      iceServers,
      iceTransportPolicy: 'all',
    },
  };

  if (cfg.peerHost.trim().length > 0) {
    options.host = cfg.peerHost.trim();
    options.secure = cfg.peerSecure;
    const parsedPort = Number(cfg.peerPort);
    if (Number.isFinite(parsedPort) && parsedPort > 0) {
      options.port = parsedPort;
    }
    if (cfg.peerPath.trim().length > 0) {
      options.path = cfg.peerPath.trim().startsWith('/')
        ? cfg.peerPath.trim()
        : `/${cfg.peerPath.trim()}`;
    }
  }

  return options;
}

/**
 * Wake Lock Helper (Safe on all browsers)
 * ---------------------------------------
 * Prevents the Host or player screen from dimming/sleeping during Lobby and Match.
 */
interface WakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
}

export class WakeLockGuard {
  private sentinel: WakeLockSentinelLike | null = null;
  private active = false;

  async request(): Promise<void> {
    this.active = true;
    await this.acquire();
  }

  private async acquire(): Promise<void> {
    if (!this.active || typeof navigator === 'undefined') return;
    try {
      const nav = navigator as unknown as {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      };
      if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') return;
      if (this.sentinel && !this.sentinel.released) return;
      this.sentinel = await nav.wakeLock.request('screen');
    } catch {
      // Silently ignore on unsupported browsers or low-power mode
    }
  }

  handleVisibilityChange = (): void => {
    if (document.visibilityState === 'visible' && this.active) {
      void this.acquire();
    }
  };

  async release(): Promise<void> {
    this.active = false;
    try {
      if (this.sentinel && !this.sentinel.released) {
        await this.sentinel.release();
      }
    } catch {
      // Ignore
    } finally {
      this.sentinel = null;
    }
  }
}

/**
 * Message Protocol Summary (strictly defined in src/types.ts)
 * -----------------------------------------------------------
 * Client -> Host:
 *   JOIN, REJOIN, UPDATE_PLAYER, HIT_CLAIM, SHOT_FIRED, DISPUTE_HIT, LEAVE, PING
 * Host -> Client(s):
 *   JOIN_ACCEPTED, JOIN_REJECTED, STATE_SYNC, HIT_CONFIRMED, HIT_UNDONE,
 *   MATCH_START, MATCH_END, HOST_CLOSING, PONG
 */

// ---------------------------------------------------------------------------
// Shared ICE Monitor & Error Reference Helpers
// ---------------------------------------------------------------------------

const HOST_RECONNECT_DELAYS_MS = [1000, 2000, 3500, 5000, 8000];
const SIGNALING_OPEN_TIMEOUT_MS = 10000;
const ICE_CHECKING_TIMEOUT_MS = 10000;
const ICE_FAILED_GRACE_MS = 2000;

function mapPeerErrorToRef(errType?: string): string {
  switch (errType) {
    case 'peer-unavailable':
      return 'peer-unavailable';
    case 'unavailable-id':
      return 'unavailable-id';
    case 'network':
      return 'network-blocked';
    case 'server-error':
    case 'socket-error':
    case 'socket-closed':
      return 'server-error';
    case 'disconnected':
      return 'disconnected';
    case 'browser-incompatible':
    case 'webrtc':
      return 'webrtc-unsupported';
    default:
      return errType ? errType : 'connection-error';
  }
}

function getDataConnPeerConnection(conn: DataConnection): RTCPeerConnection | null {
  const pc = (conn as unknown as { peerConnection?: RTCPeerConnection | null })
    .peerConnection;
  return pc && typeof pc.addEventListener === 'function' ? pc : null;
}

interface IceMonitorHandle {
  stop: () => void;
}

function monitorIceConnection(
  conn: DataConnection,
  onStuckOrFailed: (refCode: string) => void
): IceMonitorHandle {
  let stopped = false;
  let checkingTimer: number | null = null;
  let failedTimer: number | null = null;
  let attachRetryTimer: number | null = null;
  let attachedPc: RTCPeerConnection | null = null;
  let attemptedRestart = false;

  const clearTimers = () => {
    if (checkingTimer !== null) {
      window.clearTimeout(checkingTimer);
      checkingTimer = null;
    }
    if (failedTimer !== null) {
      window.clearTimeout(failedTimer);
      failedTimer = null;
    }
    if (attachRetryTimer !== null) {
      window.clearTimeout(attachRetryTimer);
      attachRetryTimer = null;
    }
  };

  const handleStateChange = () => {
    if (stopped || !attachedPc) return;
    const state = attachedPc.iceConnectionState;

    if (state === 'connected' || state === 'completed') {
      if (checkingTimer !== null) {
        window.clearTimeout(checkingTimer);
        checkingTimer = null;
      }
      if (failedTimer !== null) {
        window.clearTimeout(failedTimer);
        failedTimer = null;
      }
      return;
    }

    if (state === 'checking') {
      if (checkingTimer === null) {
        checkingTimer = window.setTimeout(() => {
          checkingTimer = null;
          if (stopped || !attachedPc) return;
          if (attachedPc.iceConnectionState === 'checking' && !conn.open) {
            onStuckOrFailed('ice-failed');
          }
        }, ICE_CHECKING_TIMEOUT_MS);
      }
      return;
    }

    if (state === 'failed') {
      if (checkingTimer !== null) {
        window.clearTimeout(checkingTimer);
        checkingTimer = null;
      }
      if (!attemptedRestart && typeof attachedPc.restartIce === 'function') {
        attemptedRestart = true;
        try {
          attachedPc.restartIce();
        } catch {
          // Ignore and fall through to retry timer
        }
      }
      if (failedTimer === null) {
        failedTimer = window.setTimeout(() => {
          failedTimer = null;
          if (stopped || !attachedPc) return;
          if (attachedPc.iceConnectionState === 'failed') {
            onStuckOrFailed('ice-failed');
          }
        }, ICE_FAILED_GRACE_MS);
      }
    }
  };

  const tryAttach = (attempt = 0) => {
    if (stopped) return;
    const pc = getDataConnPeerConnection(conn);
    if (pc) {
      attachedPc = pc;
      pc.addEventListener('iceconnectionstatechange', handleStateChange);
      handleStateChange();
      return;
    }
    if (attempt < 6) {
      attachRetryTimer = window.setTimeout(() => tryAttach(attempt + 1), 250);
    }
  };

  tryAttach();

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      clearTimers();
      if (attachedPc) {
        attachedPc.removeEventListener('iceconnectionstatechange', handleStateChange);
        attachedPc = null;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Host Session Manager (Star Topology Authority)
// ---------------------------------------------------------------------------

export interface HostCallbacks {
  onReady: (roomCode: string) => void;
  onError: (friendlyMessage: string, retryable?: boolean, refCode?: string) => void;
  onMessage: (playerId: string | null, msg: ClientToHostMessage, conn: DataConnection) => void;
  onConnectionClosed: (playerId: string | null, connId: string) => void;
}

export class AimHostSession {
  private peer: Peer | null = null;
  private connections = new Map<string, DataConnection>(); // conn.connectionId -> conn
  private iceMonitors = new Map<string, IceMonitorHandle>(); // conn.connectionId -> monitor
  private connToPlayer = new Map<string, string>(); // conn.connectionId -> playerId
  private playerToConn = new Map<string, DataConnection>(); // playerId -> active conn
  private roomCode: string;
  private callbacks: HostCallbacks;
  private destroyed = false;
  private hasOpenedOnce = false;
  private reconnectTimer: number | null = null;
  private reconnectAttempt = 0;
  private openTimeoutTimer: number | null = null;

  constructor(roomCode: string, callbacks: HostCallbacks) {
    this.roomCode = sanitizeRoomCode(roomCode);
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed) return;
    window.addEventListener('online', this.handleOnlineOrVisible);
    document.addEventListener('visibilitychange', this.handleOnlineOrVisible);
    void this.initPeer();
  }

  private async initPeer(): Promise<void> {
    if (this.destroyed) return;
    const fetchedIce = await fetchIceServers();
    if (this.destroyed) return;

    const peerId = toHostPeerId(this.roomCode);

    try {
      this.peer = new Peer(peerId, buildPeerOptions(undefined, fetchedIce));
    } catch {
      this.callbacks.onError(
        'Could not open the room right now. Please try again in a moment.',
        true,
        'peer-init-failed'
      );
      return;
    }

    this.clearOpenTimeout();
    this.openTimeoutTimer = window.setTimeout(() => {
      if (this.destroyed || this.hasOpenedOnce) return;
      this.callbacks.onError(
        'Room setup took too long. Check your internet and try again.',
        true,
        'signaling-timeout'
      );
    }, SIGNALING_OPEN_TIMEOUT_MS);

    this.peer.on('open', () => {
      if (this.destroyed) return;
      this.clearOpenTimeout();
      this.reconnectAttempt = 0;
      if (this.reconnectTimer !== null) {
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (!this.hasOpenedOnce) {
        this.hasOpenedOnce = true;
        this.callbacks.onReady(this.roomCode);
      }
    });

    this.peer.on('connection', (conn) => {
      if (this.destroyed) {
        conn.close();
        return;
      }
      this.attachConnection(conn);
    });

    this.peer.on('disconnected', () => {
      if (this.destroyed || !this.peer || this.peer.destroyed) return;
      this.scheduleHostReconnect();
    });

    this.peer.on('error', (err: { type?: string }) => {
      if (this.destroyed) return;
      const refCode = mapPeerErrorToRef(err.type);
      if (err.type === 'unavailable-id') {
        this.clearOpenTimeout();
        this.callbacks.onError(
          'That room code is already in use. Creating a fresh one...',
          true,
          refCode
        );
      } else if (err.type === 'network' || err.type === 'server-error') {
        this.callbacks.onError(
          'Network hiccup while keeping the room open. Check your internet connection.',
          true,
          refCode
        );
      } else if (err.type === 'socket-error' || err.type === 'socket-closed') {
        this.scheduleHostReconnect();
      } else {
        this.callbacks.onError(
          'Could not connect the room. Try switching Wi-Fi or mobile hotspot.',
          true,
          refCode
        );
      }
    });
  }

  private handleOnlineOrVisible = (): void => {
    if (this.destroyed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    this.reconnectNowIfDisconnected();
  };

  private reconnectNowIfDisconnected(): void {
    if (this.destroyed || !this.peer || this.peer.destroyed) return;
    if (!this.peer.disconnected) return;

    this.reconnectAttempt = 0;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.peer.reconnect();
    } catch {
      this.scheduleHostReconnect();
    }
  }

  private scheduleHostReconnect(): void {
    if (this.destroyed || !this.peer || this.peer.destroyed) return;
    if (this.reconnectTimer !== null) return;

    const delayIdx = Math.min(
      this.reconnectAttempt,
      HOST_RECONNECT_DELAYS_MS.length - 1
    );
    const delay = HOST_RECONNECT_DELAYS_MS[delayIdx];
    this.reconnectAttempt += 1;

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (
        this.destroyed ||
        !this.peer ||
        this.peer.destroyed ||
        !this.peer.disconnected
      ) {
        return;
      }
      try {
        this.peer.reconnect();
      } catch {
        // Re-schedule if reconnect throws while radio is waking up
        this.scheduleHostReconnect();
      }
    }, delay);
  }

  private attachConnection(conn: DataConnection): void {
    this.connections.set(conn.connectionId, conn);

    const monitor = monitorIceConnection(conn, () => {
      if (this.destroyed) return;
      try {
        conn.close();
      } catch {
        // Ignore
      }
    });
    this.iceMonitors.set(conn.connectionId, monitor);

    conn.on('data', (raw) => {
      if (this.destroyed) return;
      const msg = raw as ClientToHostMessage;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'PING') {
        this.sendToConn(conn, {
          type: 'PONG',
          sentAt: msg.sentAt,
          serverTime: Date.now(),
        });
      }

      const knownPlayerId = this.connToPlayer.get(conn.connectionId) ?? null;
      this.callbacks.onMessage(knownPlayerId, msg, conn);
    });

    const handleClose = () => {
      const existingMonitor = this.iceMonitors.get(conn.connectionId);
      if (existingMonitor) {
        existingMonitor.stop();
        this.iceMonitors.delete(conn.connectionId);
      }
      const pid = this.connToPlayer.get(conn.connectionId) ?? null;
      this.connections.delete(conn.connectionId);
      this.connToPlayer.delete(conn.connectionId);
      if (pid && this.playerToConn.get(pid)?.connectionId === conn.connectionId) {
        this.playerToConn.delete(pid);
      }
      if (!this.destroyed) {
        this.callbacks.onConnectionClosed(pid, conn.connectionId);
      }
    };

    conn.on('close', handleClose);
    conn.on('error', handleClose);
  }

  bindPlayer(playerId: string, conn: DataConnection): void {
    // If an older connection exists for the same playerId (e.g. after signal drop), replace it cleanly
    const prev = this.playerToConn.get(playerId);
    if (prev && prev.connectionId !== conn.connectionId) {
      const oldMonitor = this.iceMonitors.get(prev.connectionId);
      if (oldMonitor) {
        oldMonitor.stop();
        this.iceMonitors.delete(prev.connectionId);
      }
      this.connToPlayer.delete(prev.connectionId);
      this.connections.delete(prev.connectionId);
      try {
        prev.close();
      } catch {
        // Ignore
      }
    }
    this.connToPlayer.set(conn.connectionId, playerId);
    this.playerToConn.set(playerId, conn);
  }

  sendToConn(conn: DataConnection, message: HostToClientMessage): void {
    try {
      if (conn.open) {
        conn.send(message);
      }
    } catch {
      // Ignore closed channel write errors
    }
  }

  sendToPlayer(playerId: string, message: HostToClientMessage): void {
    const conn = this.playerToConn.get(playerId);
    if (conn) this.sendToConn(conn, message);
  }

  broadcast(message: HostToClientMessage, excludePlayerId?: string): void {
    for (const [playerId, conn] of this.playerToConn.entries()) {
      if (excludePlayerId && playerId === excludePlayerId) continue;
      this.sendToConn(conn, message);
    }
  }

  private clearOpenTimeout(): void {
    if (this.openTimeoutTimer !== null) {
      window.clearTimeout(this.openTimeoutTimer);
      this.openTimeoutTimer = null;
    }
  }

  destroy(notifyClients = true): void {
    if (this.destroyed) return;
    if (notifyClients) {
      this.broadcast({
        type: 'HOST_CLOSING',
        message: 'The host ended the room.',
      });
    }
    this.destroyed = true;
    window.removeEventListener('online', this.handleOnlineOrVisible);
    document.removeEventListener('visibilitychange', this.handleOnlineOrVisible);
    this.clearOpenTimeout();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    for (const monitor of this.iceMonitors.values()) {
      monitor.stop();
    }
    this.iceMonitors.clear();
    for (const conn of this.connections.values()) {
      try {
        conn.close();
      } catch {
        // Ignore
      }
    }
    this.connections.clear();
    this.connToPlayer.clear();
    this.playerToConn.clear();
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
      this.peer = null;
    }
  }
}

// ---------------------------------------------------------------------------
// Client Session Manager (with Retry Backoff, Heartbeat & Auto-Rejoin)
// ---------------------------------------------------------------------------

const RETRY_DELAYS_MS = [1000, 1500, 2500, 3500];
const CLIENT_RECONNECT_DELAYS_MS = [1000, 2000, 3500, 5000];
const HEARTBEAT_INTERVAL_MS = 3000;
const CONNECTION_TIMEOUT_MS = 11000;

export interface ClientCallbacks {
  onStatus: (status: string, attempt?: number, maxAttempts?: number) => void;
  onQuality: (quality: ConnectionQuality) => void;
  onConnected: (isRejoin: boolean) => void;
  onMessage: (msg: HostToClientMessage) => void;
  onFailed: (friendlyMessage: string, refCode?: string) => void;
}

export class AimClientSession {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private iceMonitor: IceMonitorHandle | null = null;
  private roomCode: string;
  private callbacks: ClientCallbacks;
  private destroyed = false;
  private hasJoinedOnce = false;
  private retryCount = 0;
  private peerReconnectAttempt = 0;
  private retryTimer: number | null = null;
  private peerReconnectTimer: number | null = null;
  private signalingTimeoutTimer: number | null = null;
  private openTimeoutTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private lastPongAt = 0;
  private awaitingPong = false;
  private playerId: string;
  private isConnectingAttempt = false;
  private lastErrorRef = 'connection-timeout';

  constructor(roomCode: string, playerId: string, callbacks: ClientCallbacks) {
    this.roomCode = sanitizeRoomCode(roomCode);
    this.playerId = playerId;
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed) return;
    window.addEventListener('online', this.handleOnlineOrVisible);
    document.addEventListener('visibilitychange', this.handleOnlineOrVisible);
    void this.initPeerAndConnect(false);
  }

  private handleOnlineOrVisible = (): void => {
    if (this.destroyed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }

    if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
      this.peerReconnectAttempt = 0;
      if (this.peerReconnectTimer !== null) {
        window.clearTimeout(this.peerReconnectTimer);
        this.peerReconnectTimer = null;
      }
      try {
        this.peer.reconnect();
      } catch {
        // Ignore
      }
    }

    if (!this.hasJoinedOnce) return;

    if (this.conn && this.conn.open) {
      // Send an immediate heartbeat check when returning from background
      this.send({ type: 'PING', playerId: this.playerId, sentAt: Date.now() });
      return;
    }

    this.callbacks.onQuality('reconnecting');
    this.callbacks.onStatus('Reconnecting to room...');
    this.retryCount = 0;
    this.isConnectingAttempt = false;
    this.connectToHost(true);
  };

  private async initPeerAndConnect(isRejoin: boolean): Promise<void> {
    if (this.destroyed) return;
    this.cleanupPeer();

    const fetchedIce = await fetchIceServers();
    if (this.destroyed) return;

    try {
      this.peer = new Peer(buildPeerOptions(undefined, fetchedIce));
    } catch {
      this.lastErrorRef = 'peer-init-failed';
      this.scheduleRetry(
        isRejoin,
        'Could not start connection. Check your internet and try again.'
      );
      return;
    }

    this.clearSignalingTimeout();
    this.signalingTimeoutTimer = window.setTimeout(() => {
      if (this.destroyed || !this.peer || this.peer.open) return;
      this.lastErrorRef = 'signaling-timeout';
      this.isConnectingAttempt = false;
      this.cleanupPeer();
      this.scheduleRetry(
        isRejoin,
        'Room server took too long to respond. Check your internet and try again.'
      );
    }, SIGNALING_OPEN_TIMEOUT_MS);

    this.peer.on('open', () => {
      if (this.destroyed) return;
      this.clearSignalingTimeout();
      this.peerReconnectAttempt = 0;
      this.connectToHost(isRejoin);
    });

    this.peer.on('disconnected', () => {
      if (this.destroyed || !this.peer || this.peer.destroyed) return;
      this.schedulePeerReconnect();
    });

    this.peer.on('error', (err: { type?: string }) => {
      if (this.destroyed) return;
      const refCode = mapPeerErrorToRef(err.type);
      if (
        err.type === 'peer-unavailable' ||
        err.type === 'network' ||
        err.type === 'server-error' ||
        err.type === 'socket-error' ||
        err.type === 'socket-closed' ||
        err.type === 'disconnected' ||
        err.type === 'unavailable-id'
      ) {
        this.lastErrorRef = refCode;
        this.isConnectingAttempt = false;
        this.clearOpenTimeout();
        this.clearSignalingTimeout();
        this.scheduleRetry(isRejoin);
      }
    });
  }

  private schedulePeerReconnect(): void {
    if (this.destroyed || !this.peer || this.peer.destroyed) return;
    if (this.peerReconnectTimer !== null) return;

    const delayIdx = Math.min(
      this.peerReconnectAttempt,
      CLIENT_RECONNECT_DELAYS_MS.length - 1
    );
    const delay = CLIENT_RECONNECT_DELAYS_MS[delayIdx];
    this.peerReconnectAttempt += 1;

    this.peerReconnectTimer = window.setTimeout(() => {
      this.peerReconnectTimer = null;
      if (
        this.destroyed ||
        !this.peer ||
        this.peer.destroyed ||
        !this.peer.disconnected
      ) {
        return;
      }
      try {
        this.peer.reconnect();
      } catch {
        this.schedulePeerReconnect();
      }
    }, delay);
  }

  private connectToHost(isRejoin: boolean): void {
    if (this.destroyed || this.isConnectingAttempt) return;
    if (!this.peer || this.peer.destroyed) {
      void this.initPeerAndConnect(isRejoin);
      return;
    }
    if (this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {
        this.schedulePeerReconnect();
      }
    }

    this.isConnectingAttempt = true;
    const hostId = toHostPeerId(this.roomCode);

    if (this.retryCount > 0) {
      this.callbacks.onStatus(
        `${isRejoin ? 'Reconnecting' : 'Connecting to room'}... Try ${Math.min(
          this.retryCount + 1,
          RETRY_DELAYS_MS.length
        )} of ${RETRY_DELAYS_MS.length}`,
        this.retryCount + 1,
        RETRY_DELAYS_MS.length
      );
    } else {
      this.callbacks.onStatus(
        isRejoin ? 'Reconnecting to room...' : 'Connecting to room...',
        1,
        RETRY_DELAYS_MS.length
      );
    }

    let conn: DataConnection;
    try {
      conn = this.peer.connect(hostId, {
        reliable: true,
        serialization: 'json',
      });
    } catch {
      this.lastErrorRef = 'peer-init-failed';
      this.isConnectingAttempt = false;
      this.scheduleRetry(isRejoin);
      return;
    }

    this.closeCurrentConn();
    this.conn = conn;

    this.iceMonitor = monitorIceConnection(conn, (refCode) => {
      if (this.destroyed || this.conn !== conn) return;
      this.lastErrorRef = refCode;
      this.clearOpenTimeout();
      this.stopHeartbeat();
      this.isConnectingAttempt = false;
      this.closeCurrentConn();
      if (this.hasJoinedOnce) {
        this.callbacks.onQuality('reconnecting');
        this.callbacks.onStatus('Reconnecting to room...');
        this.scheduleRetry(true);
      } else {
        this.scheduleRetry(isRejoin);
      }
    });

    this.clearOpenTimeout();
    this.openTimeoutTimer = window.setTimeout(() => {
      if (this.destroyed || conn.open) return;
      if (this.lastErrorRef === 'connection-timeout') {
        this.lastErrorRef = 'ice-failed';
      }
      this.isConnectingAttempt = false;
      this.closeCurrentConn();
      this.scheduleRetry(isRejoin);
    }, CONNECTION_TIMEOUT_MS);

    conn.on('open', () => {
      if (this.destroyed || this.conn !== conn) return;
      this.clearOpenTimeout();
      this.isConnectingAttempt = false;
      this.retryCount = 0;
      this.lastErrorRef = 'connection-timeout';
      this.lastPongAt = Date.now();
      this.awaitingPong = false;
      this.callbacks.onQuality('good');
      this.startHeartbeat();
      this.callbacks.onConnected(isRejoin || this.hasJoinedOnce);
      this.hasJoinedOnce = true;
    });

    conn.on('data', (raw) => {
      if (this.destroyed || this.conn !== conn) return;
      const msg = raw as HostToClientMessage;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'PONG') {
        const rtt = Date.now() - msg.sentAt;
        this.lastPongAt = Date.now();
        this.awaitingPong = false;
        this.callbacks.onQuality(rtt > 700 ? 'weak' : 'good');
        return;
      }

      this.callbacks.onMessage(msg);
    });

    const handleClose = () => {
      if (this.destroyed || this.conn !== conn) return;
      this.clearOpenTimeout();
      this.stopHeartbeat();
      if (this.iceMonitor) {
        this.iceMonitor.stop();
        this.iceMonitor = null;
      }
      this.isConnectingAttempt = false;
      this.conn = null;

      if (this.hasJoinedOnce) {
        this.callbacks.onQuality('reconnecting');
        this.callbacks.onStatus('Reconnecting to room...');
        this.scheduleRetry(true);
      } else {
        this.scheduleRetry(false);
      }
    };

    conn.on('close', handleClose);
    conn.on('error', handleClose);
  }

  private scheduleRetry(isRejoin: boolean, customError?: string): void {
    if (this.destroyed) return;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);

    const maxAttempts = RETRY_DELAYS_MS.length;
    if (this.retryCount >= maxAttempts) {
      if (isRejoin) {
        // Keep gently retrying on rejoin every 4s instead of killing a live match
        this.callbacks.onQuality('reconnecting');
        this.retryTimer = window.setTimeout(() => {
          this.retryTimer = null;
          if (!this.destroyed) {
            this.connectToHost(true);
          }
        }, 4000);
        return;
      }

      const defaultMessage =
        this.lastErrorRef === 'peer-unavailable'
          ? "Couldn't find that room. Check the code and make sure your friend's screen is still open."
          : this.lastErrorRef === 'network-blocked'
            ? 'Network blocked the connection. Try switching Wi-Fi or mobile hotspot.'
            : this.lastErrorRef === 'signaling-timeout'
              ? 'Room server took too long to respond. Check your internet and try again.'
              : "Could not join the room. Check the code, keep the host's screen open, or try the same Wi-Fi / hotspot.";

      this.callbacks.onFailed(customError ?? defaultMessage, this.lastErrorRef);
      return;
    }

    const delay = RETRY_DELAYS_MS[this.retryCount];
    this.retryCount += 1;

    this.callbacks.onStatus(
      `${isRejoin ? 'Reconnecting' : 'Connecting to room'}... Try ${this.retryCount} of ${maxAttempts}`,
      this.retryCount,
      maxAttempts
    );

    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (!this.destroyed) {
        this.connectToHost(isRejoin);
      }
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.destroyed || !this.conn || !this.conn.open) return;
      const sincePong = Date.now() - this.lastPongAt;
      if (this.awaitingPong && sincePong > 6500) {
        this.callbacks.onQuality('weak');
      }
      this.awaitingPong = true;
      this.send({ type: 'PING', playerId: this.playerId, sentAt: Date.now() });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearSignalingTimeout(): void {
    if (this.signalingTimeoutTimer !== null) {
      window.clearTimeout(this.signalingTimeoutTimer);
      this.signalingTimeoutTimer = null;
    }
  }

  private clearOpenTimeout(): void {
    if (this.openTimeoutTimer !== null) {
      window.clearTimeout(this.openTimeoutTimer);
      this.openTimeoutTimer = null;
    }
  }

  private closeCurrentConn(): void {
    if (this.iceMonitor) {
      this.iceMonitor.stop();
      this.iceMonitor = null;
    }
    if (this.conn) {
      const oldConn = this.conn;
      this.conn = null;
      try {
        oldConn.close();
      } catch {
        // Ignore
      }
    }
  }

  private cleanupPeer(): void {
    this.stopHeartbeat();
    this.clearSignalingTimeout();
    this.clearOpenTimeout();
    if (this.peerReconnectTimer !== null) {
      window.clearTimeout(this.peerReconnectTimer);
      this.peerReconnectTimer = null;
    }
    this.closeCurrentConn();
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
      this.peer = null;
    }
  }

  send(msg: ClientToHostMessage): boolean {
    try {
      if (this.conn && this.conn.open) {
        this.conn.send(msg);
        return true;
      }
    } catch {
      // Ignore
    }
    return false;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('online', this.handleOnlineOrVisible);
    document.removeEventListener('visibilitychange', this.handleOnlineOrVisible);
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.cleanupPeer();
  }
}
