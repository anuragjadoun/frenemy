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
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
}

export function toHostPeerId(roomCode: string): string {
  return `frenemy-game-${roomCode.trim().toLowerCase()}`;
}

/**
 * ICE & Signaling Server Configuration
 * ------------------------------------
 * Defaults to Google's public STUN servers so phones on the same Wi-Fi,
 * hotspot, or permissive mobile networks can connect directly peer-to-peer.
 *
 * When strict carrier NAT blocks direct phone-to-phone traffic, players can
 * optionally enter a custom TURN relay server (and/or custom signaling server)
 * inside Settings -> "Advanced Network". Those values are merged below:
 *   iceServers: [
 *     { urls: 'stun:stun.l.google.com:19302' },
 *     { urls: 'stun:stun1.l.google.com:19302' },
 *     { urls: '<relayUrl>', username: '<user>', credential: '<pass>' } // optional
 *   ]
 */
export function buildPeerOptions(overrideConfig?: AdvancedNetworkConfig): PeerOptions {
  const cfg = overrideConfig ?? loadNetworkConfig();

  const iceServers: RTCIceServer[] = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ];

  if (cfg.relayUrl.trim().length > 0) {
    const turnServer: RTCIceServer = {
      urls: cfg.relayUrl.trim(),
    };
    if (cfg.relayUsername.trim().length > 0) {
      turnServer.username = cfg.relayUsername.trim();
    }
    if (cfg.relayPassword.length > 0) {
      turnServer.credential = cfg.relayPassword;
    }
    iceServers.push(turnServer);
  }

  const options: PeerOptions = {
    debug: 0,
    config: {
      iceServers,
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
// Host Session Manager (Star Topology Authority)
// ---------------------------------------------------------------------------

export interface HostCallbacks {
  onReady: (roomCode: string) => void;
  onError: (friendlyMessage: string, retryable?: boolean) => void;
  onMessage: (playerId: string | null, msg: ClientToHostMessage, conn: DataConnection) => void;
  onConnectionClosed: (playerId: string | null, connId: string) => void;
}

export class AimHostSession {
  private peer: Peer | null = null;
  private connections = new Map<string, DataConnection>(); // conn.connectionId -> conn
  private connToPlayer = new Map<string, string>(); // conn.connectionId -> playerId
  private playerToConn = new Map<string, DataConnection>(); // playerId -> active conn
  private roomCode: string;
  private callbacks: HostCallbacks;
  private destroyed = false;
  private reconnectTimer: number | null = null;

  constructor(roomCode: string, callbacks: HostCallbacks) {
    this.roomCode = roomCode.toUpperCase();
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed) return;
    const peerId = toHostPeerId(this.roomCode);

    try {
      this.peer = new Peer(peerId, buildPeerOptions());
    } catch {
      this.callbacks.onError(
        'Could not open the room right now. Please try again in a moment.',
        true
      );
      return;
    }

    this.peer.on('open', () => {
      if (this.destroyed) return;
      this.callbacks.onReady(this.roomCode);
    });

    this.peer.on('connection', (conn) => {
      if (this.destroyed) {
        conn.close();
        return;
      }
      this.attachConnection(conn);
    });

    this.peer.on('disconnected', () => {
      if (this.destroyed || !this.peer) return;
      // Gently try to re-link to the room directory without dropping open player links
      if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = window.setTimeout(() => {
        if (!this.destroyed && this.peer && !this.peer.destroyed && this.peer.disconnected) {
          try {
            this.peer.reconnect();
          } catch {
            // Ignore
          }
        }
      }, 1500);
    });

    this.peer.on('error', (err: { type?: string }) => {
      if (this.destroyed) return;
      if (err.type === 'unavailable-id') {
        this.callbacks.onError(
          'That room code is already in use. Creating a fresh one...',
          true
        );
      } else if (err.type === 'network' || err.type === 'server-error') {
        this.callbacks.onError(
          'Network hiccup while keeping the room open. Check your internet connection.',
          true
        );
      } else {
        this.callbacks.onError(
          'Could not connect the room. Try switching Wi-Fi or mobile hotspot.',
          true
        );
      }
    });
  }

  private attachConnection(conn: DataConnection): void {
    this.connections.set(conn.connectionId, conn);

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

  destroy(notifyClients = true): void {
    if (this.destroyed) return;
    if (notifyClients) {
      this.broadcast({
        type: 'HOST_CLOSING',
        message: 'The host ended the room.',
      });
    }
    this.destroyed = true;
    if (this.reconnectTimer) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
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
const HEARTBEAT_INTERVAL_MS = 3000;
const CONNECTION_TIMEOUT_MS = 8500;

export interface ClientCallbacks {
  onStatus: (status: string, attempt?: number, maxAttempts?: number) => void;
  onQuality: (quality: ConnectionQuality) => void;
  onConnected: (isRejoin: boolean) => void;
  onMessage: (msg: HostToClientMessage) => void;
  onFailed: (friendlyMessage: string) => void;
}

export class AimClientSession {
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private roomCode: string;
  private callbacks: ClientCallbacks;
  private destroyed = false;
  private hasJoinedOnce = false;
  private retryCount = 0;
  private retryTimer: number | null = null;
  private openTimeoutTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private lastPongAt = 0;
  private awaitingPong = false;
  private playerId: string;
  private isConnectingAttempt = false;

  constructor(roomCode: string, playerId: string, callbacks: ClientCallbacks) {
    this.roomCode = roomCode.toUpperCase();
    this.playerId = playerId;
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed) return;
    window.addEventListener('online', this.handleOnlineOrVisible);
    document.addEventListener('visibilitychange', this.handleOnlineOrVisible);
    this.initPeerAndConnect(false);
  }

  private handleOnlineOrVisible = (): void => {
    if (this.destroyed) return;
    if (document.visibilityState === 'hidden') return;
    if (!this.hasJoinedOnce) return;
    if (this.conn && this.conn.open) {
      // Send an immediate heartbeat check when returning from background
      this.send({ type: 'PING', playerId: this.playerId, sentAt: Date.now() });
      return;
    }
    this.callbacks.onQuality('reconnecting');
    this.callbacks.onStatus('Reconnecting to room...');
    this.retryCount = 0;
    this.connectToHost(true);
  };

  private initPeerAndConnect(isRejoin: boolean): void {
    if (this.destroyed) return;
    this.cleanupPeer();

    try {
      this.peer = new Peer(buildPeerOptions());
    } catch {
      this.scheduleRetry(
        isRejoin,
        'Could not start connection. Check your internet and try again.'
      );
      return;
    }

    this.peer.on('open', () => {
      if (this.destroyed) return;
      this.connectToHost(isRejoin);
    });

    this.peer.on('disconnected', () => {
      if (this.destroyed || !this.peer) return;
      try {
        this.peer.reconnect();
      } catch {
        // Ignore
      }
    });

    this.peer.on('error', (err: { type?: string }) => {
      if (this.destroyed) return;
      if (
        err.type === 'peer-unavailable' ||
        err.type === 'network' ||
        err.type === 'server-error' ||
        err.type === 'disconnected' ||
        err.type === 'unavailable-id'
      ) {
        this.isConnectingAttempt = false;
        this.clearOpenTimeout();
        this.scheduleRetry(isRejoin);
      }
    });
  }

  private connectToHost(isRejoin: boolean): void {
    if (this.destroyed || this.isConnectingAttempt) return;
    if (!this.peer || this.peer.destroyed) {
      this.initPeerAndConnect(isRejoin);
      return;
    }
    if (this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {
        // Ignore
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
      this.isConnectingAttempt = false;
      this.scheduleRetry(isRejoin);
      return;
    }

    this.closeCurrentConn();
    this.conn = conn;

    this.clearOpenTimeout();
    this.openTimeoutTimer = window.setTimeout(() => {
      if (this.destroyed || conn.open) return;
      this.isConnectingAttempt = false;
      try {
        conn.close();
      } catch {
        // Ignore
      }
      this.scheduleRetry(isRejoin);
    }, CONNECTION_TIMEOUT_MS);

    conn.on('open', () => {
      if (this.destroyed || this.conn !== conn) return;
      this.clearOpenTimeout();
      this.isConnectingAttempt = false;
      this.retryCount = 0;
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
    if (this.retryTimer) window.clearTimeout(this.retryTimer);

    const maxAttempts = RETRY_DELAYS_MS.length;
    if (this.retryCount >= maxAttempts) {
      if (isRejoin) {
        // Keep gently retrying on rejoin every 4s instead of killing a live match
        this.callbacks.onQuality('reconnecting');
        this.retryTimer = window.setTimeout(() => {
          if (!this.destroyed) {
            this.connectToHost(true);
          }
        }, 4000);
        return;
      }
      this.callbacks.onFailed(
        customError ??
          "Check the code, make sure your friend's screen is still open, or try connecting over the same Wi-Fi / hotspot."
      );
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
    if (this.heartbeatTimer) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearOpenTimeout(): void {
    if (this.openTimeoutTimer) {
      window.clearTimeout(this.openTimeoutTimer);
      this.openTimeoutTimer = null;
    }
  }

  private closeCurrentConn(): void {
    if (this.conn) {
      try {
        this.conn.close();
      } catch {
        // Ignore
      }
      this.conn = null;
    }
  }

  private cleanupPeer(): void {
    this.stopHeartbeat();
    this.clearOpenTimeout();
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
    if (this.retryTimer) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.cleanupPeer();
  }
}
