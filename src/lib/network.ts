import Peer, { DataConnection, PeerOptions } from 'peerjs';
import {
  AdvancedNetworkConfig,
  ClientToHostMessage,
  ConnectionQuality,
  HostToClientMessage,
} from '../types';
import { loadNetworkConfig } from './storage';

// ---------------------------------------------------------------------------
// Connection Mode & Public Types (preserved for compatibility)
// ---------------------------------------------------------------------------

export type ConnectionMode = 'relay' | 'direct' | 'offline';

export interface HostPeerHandle {
  id: string;
  conn?: DataConnection;
  send: (msg: HostToClientMessage) => void;
}

export const MAX_HIT_SNAPSHOT_BYTES = 18 * 1024;

export function clampHitSnapshot(snapshotDataUrl?: string): string | undefined {
  if (!snapshotDataUrl) return undefined;
  return snapshotDataUrl.length <= MAX_HIT_SNAPSHOT_BYTES
    ? snapshotDataUrl
    : undefined;
}

// ---------------------------------------------------------------------------
// Room Code Normalization Helpers
// ---------------------------------------------------------------------------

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
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase()
    .slice(0, 4);
}

export function toHostPeerId(roomCode: string): string {
  return `frenemy-game-${roomCode.replace(/[^a-z0-9]/gi, '').toLowerCase()}`;
}

export function toRelayChannelName(roomCode: string): string {
  return `frenemy:${roomCode.replace(/[^a-z0-9]/gi, '').toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// Connection Mode Helpers (Pure PeerJS Direct Mode)
// ---------------------------------------------------------------------------

const modeListeners = new Set<(mode: ConnectionMode) => void>();

function resolveDirectMode(): ConnectionMode {
  return typeof navigator !== 'undefined' && navigator.onLine === false
    ? 'offline'
    : 'direct';
}

let currentMode: ConnectionMode = resolveDirectMode();

function notifyMode(mode: ConnectionMode): void {
  currentMode = mode;
  modeListeners.forEach((listener) => listener(mode));
}

export function getConnectionMode(): ConnectionMode {
  return resolveDirectMode();
}

export function subscribeConnectionMode(
  listener: (mode: ConnectionMode) => void
): () => void {
  modeListeners.add(listener);
  currentMode = resolveDirectMode();
  listener(currentMode);
  return () => {
    modeListeners.delete(listener);
  };
}

export async function prewarmNetwork(_playerId: string): Promise<ConnectionMode> {
  const mode = resolveDirectMode();
  notifyMode(mode);
  return mode;
}

// ---------------------------------------------------------------------------
// PeerJS ICE Configuration (Standard Google STUN Only)
// ---------------------------------------------------------------------------

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export async function fetchIceServers(): Promise<RTCIceServer[]> {
  return [...DEFAULT_ICE_SERVERS];
}

export function buildPeerOptions(
  overrideConfig?: AdvancedNetworkConfig,
  _unusedIceServers?: RTCIceServer[]
): PeerOptions {
  const cfg = overrideConfig ?? loadNetworkConfig();
  const iceServers: RTCIceServer[] = [...DEFAULT_ICE_SERVERS];

  if (cfg.relayUrl.trim().length > 0) {
    const parsedUrls = cfg.relayUrl
      .trim()
      .split(',')
      .map((u) => u.trim())
      .filter((u) => u.length > 0);
    if (parsedUrls.length > 0) {
      const turnServer: RTCIceServer = {
        urls: parsedUrls.length === 1 ? parsedUrls[0] : parsedUrls,
      };
      if (cfg.relayUsername.trim().length > 0) {
        turnServer.username = cfg.relayUsername.trim();
      }
      if (cfg.relayPassword.length > 0) {
        turnServer.credential = cfg.relayPassword;
      }
      iceServers.push(turnServer);
    }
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

// ---------------------------------------------------------------------------
// Wake Lock Helper (Safe on all browsers)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Shared Timing Constants
// ---------------------------------------------------------------------------

const CLIENT_PEER_OPEN_TIMEOUT_MS = 12000;
const CLIENT_CONN_OPEN_TIMEOUT_MS = 15000;
const CLIENT_JOIN_RESEND_MS = 1500;
const CLIENT_JOIN_ACCEPT_TIMEOUT_MS = 8000;
const HOST_OPEN_TIMEOUT_MS = 12000;
const HEARTBEAT_INTERVAL_MS = 3500;

function getPeerConnection(conn: DataConnection): RTCPeerConnection | null {
  const pc = (conn as unknown as { peerConnection?: RTCPeerConnection | null })
    .peerConnection;
  return pc && typeof pc.addEventListener === 'function' ? pc : null;
}

// ---------------------------------------------------------------------------
// Host Session Manager (Pure PeerJS, Authoritative State)
// ---------------------------------------------------------------------------

export interface HostCallbacks {
  onReady: (roomCode: string, mode: ConnectionMode) => void;
  onError: (friendlyMessage: string, retryable?: boolean, refCode?: string) => void;
  onMessage: (
    playerId: string | null,
    msg: ClientToHostMessage,
    handle: HostPeerHandle
  ) => void;
  onConnectionClosed: (playerId: string | null, handleId: string) => void;
}

export class AimHostSession {
  private roomCode: string;
  private callbacks: HostCallbacks;
  private destroyed = false;
  private hasOpenedOnce = false;
  private openTimeoutTimer: number | null = null;
  private peer: Peer | null = null;
  private connections = new Map<string, DataConnection>();
  private connToPlayer = new Map<string, string>();
  private playerToHandle = new Map<string, HostPeerHandle>();

  constructor(
    roomCode: string,
    callbacks: HostCallbacks,
    _hostId = 'host',
    _hostName = 'Host'
  ) {
    this.roomCode = sanitizeRoomCode(roomCode);
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed) return;
    window.addEventListener('online', this.handleOnlineOrVisible);
    document.addEventListener('visibilitychange', this.handleOnlineOrVisible);
    this.initHostPeer();
  }

  private initHostPeer(): void {
    if (this.destroyed) return;
    const peerId = toHostPeerId(this.roomCode);

    try {
      this.peer = new Peer(peerId, buildPeerOptions());
    } catch {
      this.callbacks.onError(
        'Could not open the room right now. Please try again.',
        true,
        'signaling-fail'
      );
      return;
    }

    this.clearOpenTimeout();
    this.openTimeoutTimer = window.setTimeout(() => {
      if (this.destroyed || this.hasOpenedOnce) return;
      this.callbacks.onError(
        'Could not reach the room server. Check your internet and try again.',
        true,
        'signaling-fail'
      );
    }, HOST_OPEN_TIMEOUT_MS);

    this.peer.on('open', () => {
      if (this.destroyed) return;
      this.clearOpenTimeout();
      if (!this.hasOpenedOnce) {
        this.hasOpenedOnce = true;
        const mode = resolveDirectMode();
        notifyMode(mode);
        this.callbacks.onReady(this.roomCode, mode);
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
      try {
        this.peer.reconnect();
      } catch {
        // Ignore transient wakeup errors
      }
    });

    this.peer.on('error', (err: { type?: string }) => {
      if (this.destroyed) return;
      if (err.type === 'unavailable-id') {
        this.clearOpenTimeout();
        this.callbacks.onError(
          'That room code is already in use. Creating a fresh one...',
          true,
          'unavailable-id'
        );
        return;
      }

      if (
        err.type === 'network' ||
        err.type === 'server-error' ||
        err.type === 'socket-error' ||
        err.type === 'socket-closed'
      ) {
        if (!this.hasOpenedOnce) {
          this.clearOpenTimeout();
          this.callbacks.onError(
            'Could not reach the room server. Check your internet and try again.',
            true,
            'signaling-fail'
          );
        } else if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
          try {
            this.peer.reconnect();
          } catch {
            // Ignore
          }
        }
        return;
      }

      this.clearOpenTimeout();
      this.callbacks.onError(
        'Could not open the room. Try switching Wi-Fi or mobile hotspot.',
        true,
        err.type || 'signaling-fail'
      );
    });
  }

  private handleOnlineOrVisible = (): void => {
    if (this.destroyed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    notifyMode(resolveDirectMode());
    if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {
        // Ignore
      }
    }
  };

  private attachConnection(conn: DataConnection): void {
    this.connections.set(conn.connectionId, conn);

    const handle: HostPeerHandle = {
      id: conn.connectionId,
      conn,
      send: (reply) => {
        try {
          if (conn.open) {
            conn.send(reply);
          }
        } catch {
          // Ignore closed channel write errors
        }
      },
    };

    conn.on('data', (raw) => {
      if (this.destroyed) return;
      const msg = raw as ClientToHostMessage;
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'PING') {
        handle.send({
          type: 'PONG',
          sentAt: msg.sentAt,
          serverTime: Date.now(),
        });
      }

      const knownPlayerId = this.connToPlayer.get(conn.connectionId) ?? null;
      this.callbacks.onMessage(knownPlayerId, msg, handle);
    });

    const handleClose = () => {
      const pid = this.connToPlayer.get(conn.connectionId) ?? null;
      this.connections.delete(conn.connectionId);
      this.connToPlayer.delete(conn.connectionId);
      if (pid && this.playerToHandle.get(pid)?.id === conn.connectionId) {
        this.playerToHandle.delete(pid);
      }
      if (!this.destroyed) {
        this.callbacks.onConnectionClosed(pid, conn.connectionId);
      }
    };

    conn.on('close', handleClose);
    conn.on('error', handleClose);
  }

  bindPlayer(playerId: string, handle: HostPeerHandle): void {
    const prev = this.playerToHandle.get(playerId);
    if (prev && prev.id !== handle.id && prev.conn) {
      this.connToPlayer.delete(prev.id);
      this.connections.delete(prev.id);
      try {
        prev.conn.close();
      } catch {
        // Ignore
      }
    }
    if (handle.conn) {
      this.connToPlayer.set(handle.id, playerId);
    }
    this.playerToHandle.set(playerId, handle);
  }

  sendToConn(handle: HostPeerHandle, message: HostToClientMessage): void {
    handle.send(message);
  }

  sendToPlayer(playerId: string, message: HostToClientMessage): void {
    const handle = this.playerToHandle.get(playerId);
    if (handle) handle.send(message);
  }

  broadcast(message: HostToClientMessage, excludePlayerId?: string): void {
    for (const [playerId, handle] of this.playerToHandle.entries()) {
      if (excludePlayerId && playerId === excludePlayerId) continue;
      handle.send(message);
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

    for (const conn of this.connections.values()) {
      try {
        conn.close();
      } catch {
        // Ignore
      }
    }
    this.connections.clear();
    this.connToPlayer.clear();
    this.playerToHandle.clear();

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
// Client Session Manager (3-Step Sequential PeerJS Flow with Exact Stage Refs)
// ---------------------------------------------------------------------------

export interface ClientCallbacks {
  onStatus: (status: string) => void;
  onQuality: (quality: ConnectionQuality) => void;
  onConnected: (isRejoin: boolean) => void;
  onMessage: (msg: HostToClientMessage) => void;
  onFailed: (friendlyMessage: string, refCode?: string) => void;
}

export class AimClientSession {
  private roomCode: string;
  private playerId: string;
  private callbacks: ClientCallbacks;
  private destroyed = false;
  private hasJoinedOnce = false;
  private joinResolved = false;
  private failedOnce = false;
  private lastJoinPayload: ClientToHostMessage | null = null;

  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private iceStateHandler: (() => void) | null = null;
  private monitoredPc: RTCPeerConnection | null = null;

  private peerOpenTimer: number | null = null;
  private connOpenTimer: number | null = null;
  private joinResendTimer: number | null = null;
  private joinAcceptTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private iceAttachTimer: number | null = null;
  private lastPongAt = 0;
  private awaitingPong = false;

  constructor(roomCode: string, playerId: string, callbacks: ClientCallbacks) {
    this.roomCode = sanitizeRoomCode(roomCode);
    this.playerId = playerId;
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed) return;
    window.addEventListener('online', this.handleOnlineOrVisible);
    document.addEventListener('visibilitychange', this.handleOnlineOrVisible);
    this.beginConnectFlow(false);
  }

  // Step 1: Create Client Peer and wait for peer.on('open') (12s timeout)
  private beginConnectFlow(isRejoin: boolean): void {
    if (this.destroyed) return;
    this.cleanupConnectionOnly();
    this.cleanupPeerOnly();
    this.joinResolved = false;
    this.failedOnce = false;

    this.callbacks.onStatus(isRejoin ? 'Reconnecting...' : 'Joining room...');

    try {
      this.peer = new Peer(buildPeerOptions());
    } catch {
      this.fail('Could not reach the room server. Check your internet and try again.', 'signaling-fail');
      return;
    }

    this.peerOpenTimer = window.setTimeout(() => {
      if (this.destroyed || this.failedOnce) return;
      if (!this.peer || !this.peer.open) {
        this.fail(
          'Could not reach the room server. Check your internet and try again.',
          'signaling-fail'
        );
      }
    }, CLIENT_PEER_OPEN_TIMEOUT_MS);

    this.peer.on('open', () => {
      if (this.destroyed || this.failedOnce) return;
      this.clearTimer('peerOpen');
      // Step 2: Connect to Host ONLY after client PeerJS open has fired
      this.connectToHost(isRejoin);
    });

    this.peer.on('disconnected', () => {
      if (this.destroyed || !this.peer || this.peer.destroyed) return;
      try {
        this.peer.reconnect();
      } catch {
        // Ignore
      }
    });

    this.peer.on('error', (err: { type?: string }) => {
      if (this.destroyed || this.failedOnce) return;
      if (err.type === 'peer-unavailable') {
        this.fail(
          'Room not found — check the code, make sure the host lobby is open, and both phones are on the same version.',
          'room-not-found'
        );
        return;
      }

      if (!this.peer || !this.peer.open) {
        this.fail(
          'Could not reach the room server. Check your internet and try again.',
          'signaling-fail'
        );
        return;
      }

      if (err.type === 'network' || err.type === 'server-error') {
        this.fail(
          'Could not reach the room server. Check your internet and try again.',
          'signaling-fail'
        );
      }
    });
  }

  // Step 2: Connect to Host and wait for conn.on('open') (15s timeout)
  private connectToHost(isRejoin: boolean): void {
    if (this.destroyed || this.failedOnce || !this.peer || !this.peer.open) return;

    this.cleanupConnectionOnly();
    const hostId = toHostPeerId(this.roomCode);

    let conn: DataConnection;
    try {
      conn = this.peer.connect(hostId, {
        reliable: true,
        serialization: 'json',
      });
    } catch {
      this.fail(
        'Router or network blocked the phone-to-phone link. Try using a phone hotspot.',
        'wifi-blocked'
      );
      return;
    }

    this.conn = conn;
    this.attachIceWatcher(conn);

    this.connOpenTimer = window.setTimeout(() => {
      if (this.destroyed || this.failedOnce || this.conn !== conn || conn.open) return;
      this.fail(
        'Router or network blocked the phone-to-phone link. Try connecting both phones to the same mobile hotspot.',
        'wifi-blocked'
      );
    }, CLIENT_CONN_OPEN_TIMEOUT_MS);

    conn.on('open', () => {
      if (this.destroyed || this.failedOnce || this.conn !== conn) return;
      this.clearTimer('connOpen');
      this.clearIceWatcher();

      // Step 3: Immediately send JOIN (or REJOIN), resend once after 1.5s, 8s timeout
      this.joinResolved = false;
      this.callbacks.onConnected(isRejoin || this.hasJoinedOnce);

      this.clearTimer('joinResend');
      this.joinResendTimer = window.setTimeout(() => {
        this.joinResendTimer = null;
        if (
          this.destroyed ||
          this.failedOnce ||
          this.joinResolved ||
          this.conn !== conn ||
          !conn.open ||
          !this.lastJoinPayload
        ) {
          return;
        }
        this.send(this.lastJoinPayload);
      }, CLIENT_JOIN_RESEND_MS);

      this.clearTimer('joinAccept');
      this.joinAcceptTimer = window.setTimeout(() => {
        this.joinAcceptTimer = null;
        if (this.destroyed || this.failedOnce || this.joinResolved) return;
        this.fail(
          "Connected to the host, but no reply came back. Ask your friend to keep frenemy open on screen.",
          'host-no-reply'
        );
      }, CLIENT_JOIN_ACCEPT_TIMEOUT_MS);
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

      if (msg.type === 'JOIN_ACCEPTED' || msg.type === 'JOIN_REJECTED') {
        this.joinResolved = true;
        this.clearTimer('joinResend');
        this.clearTimer('joinAccept');

        if (msg.type === 'JOIN_ACCEPTED') {
          this.hasJoinedOnce = true;
          this.lastPongAt = Date.now();
          this.awaitingPong = false;
          this.callbacks.onQuality('good');
          this.startHeartbeat();
        }
      }

      this.callbacks.onMessage(msg);
    });

    conn.on('close', () => {
      if (this.destroyed || this.conn !== conn) return;
      this.stopHeartbeat();
      this.clearTimer('joinResend');
      this.clearTimer('joinAccept');
      this.clearTimer('connOpen');
      this.clearIceWatcher();
      this.conn = null;

      if (this.hasJoinedOnce) {
        this.callbacks.onQuality('reconnecting');
        this.callbacks.onStatus('Reconnecting...');
      } else if (!this.failedOnce) {
        this.fail(
          'Router or network blocked the phone-to-phone link. Try using a mobile hotspot.',
          'wifi-blocked'
        );
      }
    });

    conn.on('error', () => {
      if (this.destroyed || this.conn !== conn) return;
      if (!conn.open && !this.failedOnce) {
        this.fail(
          'Router or network blocked the phone-to-phone link. Try using a mobile hotspot.',
          'wifi-blocked'
        );
      }
    });
  }

  private attachIceWatcher(conn: DataConnection, attempt = 0): void {
    if (this.destroyed || this.conn !== conn || conn.open) return;
    const pc = getPeerConnection(conn);
    if (pc) {
      this.monitoredPc = pc;
      const handler = () => {
        if (this.destroyed || this.conn !== conn || this.failedOnce || conn.open) return;
        if (pc.iceConnectionState === 'failed') {
          this.fail(
            'Router or network blocked the phone-to-phone link. Try connecting both phones to the same mobile hotspot.',
            'wifi-blocked'
          );
        }
      };
      this.iceStateHandler = handler;
      pc.addEventListener('iceconnectionstatechange', handler);
      handler();
      return;
    }

    if (attempt < 10) {
      this.iceAttachTimer = window.setTimeout(() => {
        this.iceAttachTimer = null;
        this.attachIceWatcher(conn, attempt + 1);
      }, 250);
    }
  }

  private clearIceWatcher(): void {
    if (this.iceAttachTimer !== null) {
      window.clearTimeout(this.iceAttachTimer);
      this.iceAttachTimer = null;
    }
    if (this.monitoredPc && this.iceStateHandler) {
      this.monitoredPc.removeEventListener(
        'iceconnectionstatechange',
        this.iceStateHandler
      );
    }
    this.monitoredPc = null;
    this.iceStateHandler = null;
  }

  private handleOnlineOrVisible = (): void => {
    if (this.destroyed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    notifyMode(resolveDirectMode());

    if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {
        // Ignore
      }
    }

    if (!this.hasJoinedOnce) return;

    if (this.conn && this.conn.open) {
      this.send({ type: 'PING', playerId: this.playerId, sentAt: Date.now() });
      return;
    }

    if (this.peer && !this.peer.destroyed && this.peer.open) {
      this.callbacks.onQuality('reconnecting');
      this.callbacks.onStatus('Reconnecting...');
      this.connectToHost(true);
    } else {
      this.beginConnectFlow(true);
    }
  };

  private fail(message: string, refCode: string): void {
    if (this.destroyed || this.failedOnce) return;
    this.failedOnce = true;
    this.clearAllTimers();
    this.clearIceWatcher();
    this.callbacks.onFailed(message, refCode);
  }

  send(msg: ClientToHostMessage): boolean {
    let outgoing = msg;
    if (msg.type === 'HIT_CLAIM' && msg.snapshotDataUrl) {
      const clamped = clampHitSnapshot(msg.snapshotDataUrl);
      outgoing =
        clamped === msg.snapshotDataUrl
          ? msg
          : { ...msg, snapshotDataUrl: clamped };
    }

    if (outgoing.type === 'JOIN' || outgoing.type === 'REJOIN') {
      this.lastJoinPayload = outgoing;
    }

    try {
      if (this.conn && this.conn.open) {
        this.conn.send(outgoing);
        return true;
      }
    } catch {
      // Ignore closed channel write errors
    }
    return false;
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.destroyed || !this.conn || !this.conn.open) return;
      const sincePong = Date.now() - this.lastPongAt;
      if (this.awaitingPong && sincePong > 7500) {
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

  private clearTimer(kind: 'peerOpen' | 'connOpen' | 'joinResend' | 'joinAccept'): void {
    if (kind === 'peerOpen' && this.peerOpenTimer !== null) {
      window.clearTimeout(this.peerOpenTimer);
      this.peerOpenTimer = null;
    } else if (kind === 'connOpen' && this.connOpenTimer !== null) {
      window.clearTimeout(this.connOpenTimer);
      this.connOpenTimer = null;
    } else if (kind === 'joinResend' && this.joinResendTimer !== null) {
      window.clearTimeout(this.joinResendTimer);
      this.joinResendTimer = null;
    } else if (kind === 'joinAccept' && this.joinAcceptTimer !== null) {
      window.clearTimeout(this.joinAcceptTimer);
      this.joinAcceptTimer = null;
    }
  }

  private clearAllTimers(): void {
    this.clearTimer('peerOpen');
    this.clearTimer('connOpen');
    this.clearTimer('joinResend');
    this.clearTimer('joinAccept');
    this.stopHeartbeat();
  }

  private cleanupConnectionOnly(): void {
    this.clearTimer('connOpen');
    this.clearTimer('joinResend');
    this.clearTimer('joinAccept');
    this.stopHeartbeat();
    this.clearIceWatcher();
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

  private cleanupPeerOnly(): void {
    this.clearTimer('peerOpen');
    if (this.peer) {
      const oldPeer = this.peer;
      this.peer = null;
      try {
        oldPeer.destroy();
      } catch {
        // Ignore
      }
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('online', this.handleOnlineOrVisible);
    document.removeEventListener('visibilitychange', this.handleOnlineOrVisible);
    this.clearAllTimers();
    this.cleanupConnectionOnly();
    this.cleanupPeerOnly();
  }
}
