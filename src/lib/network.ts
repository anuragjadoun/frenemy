import Peer, { DataConnection } from 'peerjs';
import {
  ClientToHostMessage,
  ConnectionQuality,
  HostToClientMessage,
  MAX_PLAYERS,
} from '../types';

// ---------------------------------------------------------------------------
// Public Types & Shared Constants
// ---------------------------------------------------------------------------

export type ConnectionMode = 'relay' | 'direct' | 'offline';

export interface HostPeerHandle {
  id: string;
  send: (msg: HostToClientMessage) => void;
  close?: () => void;
}

export const MAX_HIT_SNAPSHOT_BYTES = 16 * 1024;

const PEER_ICE_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
  iceTransportPolicy: 'all',
};

const SIGNALING_OPEN_TIMEOUT_MS = 12_000;
const CONN_OPEN_TIMEOUT_MS = 15_000;
const JOIN_RESEND_DELAY_MS = 1500;
const JOIN_REPLY_TIMEOUT_MS = 8000;
const HEARTBEAT_INTERVAL_MS = 4000;

export function clampHitSnapshot(snapshotDataUrl?: string): string | undefined {
  if (!snapshotDataUrl) return undefined;
  return snapshotDataUrl.length <= MAX_HIT_SNAPSHOT_BYTES
    ? snapshotDataUrl
    : undefined;
}

// ---------------------------------------------------------------------------
// Deterministic Room Code & Peer ID Helpers
// ---------------------------------------------------------------------------

// Excludes confusing characters: O, 0, I, 1
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeCode(code: string): string {
  return code.replace(/[^a-z0-9]/gi, '').toUpperCase();
}

export function sanitizeRoomCode(input: string): string {
  return normalizeCode(input).slice(0, 4);
}

export function toPeerId(code: string): string {
  return 'frenemy-room-' + normalizeCode(code).toLowerCase();
}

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

// ---------------------------------------------------------------------------
// Module-Level Peer State (Survives React Re-renders & StrictMode)
// ---------------------------------------------------------------------------

let activeHostPeer: Peer | null = null;
const hostConnections = new Map<string, DataConnection>(); // playerId (or temp connKey) -> DataConnection
let activeClientPeer: Peer | null = null;
let activeClientConn: DataConnection | null = null;

function safeCloseConn(conn: DataConnection | null | undefined): void {
  if (!conn) return;
  try {
    conn.removeAllListeners();
    conn.close();
  } catch {
    // Ignore
  }
}

function safeDestroyPeer(peer: Peer | null | undefined): void {
  if (!peer) return;
  try {
    peer.removeAllListeners();
    peer.destroy();
  } catch {
    // Ignore
  }
}

// ---------------------------------------------------------------------------
// Connection Mode Helpers (Zero-DB Pure PeerJS)
// ---------------------------------------------------------------------------

const modeListeners = new Set<(mode: ConnectionMode) => void>();

export function getConnectionMode(): ConnectionMode {
  return 'direct';
}

export function subscribeConnectionMode(
  listener: (mode: ConnectionMode) => void
): () => void {
  modeListeners.add(listener);
  listener('direct');
  return () => {
    modeListeners.delete(listener);
  };
}

export async function prewarmNetwork(_playerId: string): Promise<ConnectionMode> {
  return 'direct';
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
// Helper to strip Hit-Proof snapshot from STATE_SYNC broadcasts
// ---------------------------------------------------------------------------

function stripSnapshotFromMessage(msg: HostToClientMessage): HostToClientMessage {
  if (msg.type === 'STATE_SYNC' && msg.state.lastHit?.snapshotDataUrl) {
    return {
      type: 'STATE_SYNC',
      state: {
        ...msg.state,
        lastHit: { ...msg.state.lastHit, snapshotDataUrl: undefined },
      },
    };
  }
  return msg;
}

// ---------------------------------------------------------------------------
// Host Session Manager (Pure PeerJS Star Topology — Up to 12 Players)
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
  private hasOpened = false;
  private retriedUnavailableId = false;

  private peer: Peer | null = null;
  private openTimer: number | null = null;
  private connKeyToPlayer = new Map<string, string>(); // conn.connectionId -> playerId
  private playerToConnKey = new Map<string, string>(); // playerId -> conn.connectionId
  private keyToConn = new Map<string, DataConnection>(); // conn.connectionId -> DataConnection

  constructor(
    roomCode: string,
    callbacks: HostCallbacks,
    _hostId = 'host',
    _hostName = 'Host'
  ) {
    this.roomCode = sanitizeRoomCode(roomCode) || generateRoomCode();
    this.callbacks = callbacks;
  }

  private handleVisibilityOrOnline = (): void => {
    if (this.destroyed || !this.peer || this.peer.destroyed) return;
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      return;
    }
    if (this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {
        // Ignore transient reconnect error
      }
    }
  };

  private bindResilienceListeners(): void {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityOrOnline);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleVisibilityOrOnline);
    }
  }

  private unbindResilienceListeners(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityOrOnline);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleVisibilityOrOnline);
    }
  }

  start(): void {
    if (this.destroyed) return;
    this.bindResilienceListeners();
    this.openPeerWithCode(this.roomCode);
  }

  private clearOpenTimer(): void {
    if (this.openTimer !== null) {
      window.clearTimeout(this.openTimer);
      this.openTimer = null;
    }
  }

  private openPeerWithCode(code: string): void {
    this.clearOpenTimer();
    this.roomCode = sanitizeRoomCode(code) || generateRoomCode();

    // Clean up any previous module-level host peer before opening fresh
    if (activeHostPeer && activeHostPeer !== this.peer) {
      safeDestroyPeer(activeHostPeer);
      activeHostPeer = null;
    }
    hostConnections.clear();

    if (this.peer) {
      safeDestroyPeer(this.peer);
      this.peer = null;
    }

    const peerId = toPeerId(this.roomCode);
    const peer = new Peer(peerId, {
      config: PEER_ICE_CONFIG,
      debug: 0,
    });

    this.peer = peer;
    activeHostPeer = peer;

    this.openTimer = window.setTimeout(() => {
      this.openTimer = null;
      if (this.destroyed || this.hasOpened || this.peer !== peer) return;
      safeDestroyPeer(peer);
      this.peer = null;
      if (activeHostPeer === peer) activeHostPeer = null;
      this.callbacks.onError(
        'Could not reach signaling service — check your internet connection.',
        true,
        'signaling-fail'
      );
    }, SIGNALING_OPEN_TIMEOUT_MS);

    peer.on('open', () => {
      if (this.destroyed || this.peer !== peer) return;
      this.clearOpenTimer();
      this.hasOpened = true;
      this.callbacks.onReady(this.roomCode, 'direct');
    });

    peer.on('connection', (conn) => {
      if (this.destroyed || this.peer !== peer) {
        safeCloseConn(conn);
        return;
      }
      this.attachIncomingConnection(conn);
    });

    peer.on('disconnected', () => {
      if (this.destroyed || this.peer !== peer || peer.destroyed) return;
      // WhatsApp share / brief app switch resilience
      try {
        peer.reconnect();
      } catch {
        // Will retry on visibilitychange / online
      }
    });

    peer.on('error', (err) => {
      if (this.destroyed || this.peer !== peer) return;
      const errType = (err as { type?: string } | null)?.type ?? 'unknown';

      if (errType === 'unavailable-id' && !this.hasOpened && !this.retriedUnavailableId) {
        this.retriedUnavailableId = true;
        this.openPeerWithCode(generateRoomCode());
        return;
      }

      if (!this.hasOpened) {
        this.clearOpenTimer();
        safeDestroyPeer(peer);
        this.peer = null;
        if (activeHostPeer === peer) activeHostPeer = null;
        this.callbacks.onError(
          errType === 'unavailable-id'
            ? 'Room code already in use — please tap Create Room again.'
            : 'Could not reach signaling service — check your internet connection.',
          true,
          errType === 'unavailable-id' ? 'unavailable-id' : 'signaling-fail'
        );
      }
    });
  }

  private attachIncomingConnection(conn: DataConnection): void {
    const connKey =
      conn.connectionId ||
      `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

    this.keyToConn.set(connKey, conn);
    hostConnections.set(connKey, conn);

    const handle: HostPeerHandle = {
      id: connKey,
      send: (msg) => this.sendViaConn(conn, msg),
      close: () => this.closeConnByKey(connKey, true),
    };

    conn.on('data', (raw) => {
      if (this.destroyed) return;
      let msg: ClientToHostMessage;
      if (typeof raw === 'string') {
        try {
          msg = JSON.parse(raw) as ClientToHostMessage;
        } catch {
          return;
        }
      } else if (raw && typeof raw === 'object') {
        msg = raw as ClientToHostMessage;
      } else {
        return;
      }

      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'PING') {
        this.sendViaConn(conn, {
          type: 'PONG',
          sentAt: msg.sentAt,
          serverTime: Date.now(),
        });
      }

      const knownPlayerId = this.connKeyToPlayer.get(connKey) ?? null;
      this.callbacks.onMessage(knownPlayerId, msg, handle);
    });

    const handleClose = () => {
      this.closeConnByKey(connKey, true);
    };

    conn.on('close', handleClose);
    conn.on('error', handleClose);
  }

  private closeConnByKey(connKey: string, notifyApp: boolean): void {
    const conn = this.keyToConn.get(connKey);
    if (!conn) return;
    this.keyToConn.delete(connKey);

    const playerId = this.connKeyToPlayer.get(connKey) ?? null;
    this.connKeyToPlayer.delete(connKey);

    if (playerId && this.playerToConnKey.get(playerId) === connKey) {
      this.playerToConnKey.delete(playerId);
      hostConnections.delete(playerId);
    }
    hostConnections.delete(connKey);

    safeCloseConn(conn);

    if (notifyApp && !this.destroyed) {
      this.callbacks.onConnectionClosed(playerId, connKey);
    }
  }

  private sendViaConn(conn: DataConnection, message: HostToClientMessage): void {
    try {
      if (conn.open) {
        conn.send(stripSnapshotFromMessage(message));
      }
    } catch {
      // Ignore individual closed channel errors so other friends stay connected
    }
  }

  bindPlayer(playerId: string, handle: HostPeerHandle): void {
    const conn = this.keyToConn.get(handle.id);
    if (!conn) return;

    const prevKey = this.playerToConnKey.get(playerId);
    if (prevKey && prevKey !== handle.id) {
      this.closeConnByKey(prevKey, false);
    }

    this.connKeyToPlayer.set(handle.id, playerId);
    this.playerToConnKey.set(playerId, handle.id);
    hostConnections.delete(handle.id);
    hostConnections.set(playerId, conn);
  }

  sendToConn(handle: HostPeerHandle, message: HostToClientMessage): void {
    handle.send(message);
  }

  sendToPlayer(playerId: string, message: HostToClientMessage): void {
    const connKey = this.playerToConnKey.get(playerId);
    if (!connKey) return;
    const conn = this.keyToConn.get(connKey);
    if (conn) this.sendViaConn(conn, message);
  }

  broadcast(message: HostToClientMessage, excludePlayerId?: string): void {
    const safeMsg = stripSnapshotFromMessage(message);

    for (const [playerId, connKey] of this.playerToConnKey.entries()) {
      if (excludePlayerId && playerId === excludePlayerId) continue;
      const conn = this.keyToConn.get(connKey);
      if (conn && conn.open) {
        try {
          conn.send(safeMsg);
        } catch {
          // Ignore individual channel errors so other friends stay unaffected
        }
      }
    }
  }

  getActivePeerCount(): number {
    let count = 0;
    for (const conn of this.keyToConn.values()) {
      if (conn.open) count += 1;
    }
    return count;
  }

  getRoomCode(): string {
    return this.roomCode;
  }

  getMaxPlayers(): number {
    return MAX_PLAYERS;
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
    this.clearOpenTimer();
    this.unbindResilienceListeners();

    const allKeys = Array.from(this.keyToConn.keys());
    for (const key of allKeys) {
      this.closeConnByKey(key, false);
    }
    this.keyToConn.clear();
    this.connKeyToPlayer.clear();
    this.playerToConnKey.clear();
    hostConnections.clear();

    if (this.peer) {
      const peerToKill = this.peer;
      this.peer = null;
      if (activeHostPeer === peerToKill) activeHostPeer = null;
      safeDestroyPeer(peerToKill);
    }
  }
}

// ---------------------------------------------------------------------------
// Friend Client Session Manager (Pure PeerJS — Single Clean Join Flow)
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
  private isRejoinMode: boolean;

  private destroyed = false;
  private failedOnce = false;
  private hasJoinedOnce = false;
  private receivedJoinReply = false;

  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private openTimer: number | null = null;
  private connTimer: number | null = null;
  private joinResendTimer: number | null = null;
  private joinReplyTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private lastJoinMsg: ClientToHostMessage | null = null;
  private lastPongAt = 0;
  private awaitingPong = false;

  constructor(
    roomCode: string,
    playerId: string,
    callbacks: ClientCallbacks,
    isRejoin = false
  ) {
    this.roomCode = sanitizeRoomCode(roomCode);
    this.playerId = playerId;
    this.callbacks = callbacks;
    this.isRejoinMode = isRejoin;
  }

  private handleVisibilityOrOnline = (): void => {
    if (this.destroyed || !this.peer || this.peer.destroyed) return;
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      return;
    }
    if (this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {
        // Ignore transient reconnect error
      }
    }
  };

  private bindResilienceListeners(): void {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityOrOnline);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.handleVisibilityOrOnline);
    }
  }

  private unbindResilienceListeners(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityOrOnline);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.handleVisibilityOrOnline);
    }
  }

  start(): void {
    if (this.destroyed) return;
    if (this.roomCode.length !== 4) {
      this.fail('Enter a valid 4-character room code.', 'invalid-code');
      return;
    }

    this.bindResilienceListeners();
    this.callbacks.onStatus('Joining room...');

    if (activeClientConn) {
      safeCloseConn(activeClientConn);
      activeClientConn = null;
    }
    if (activeClientPeer) {
      safeDestroyPeer(activeClientPeer);
      activeClientPeer = null;
    }

    // Step 1: Wait for Client peer.on('open') (12s timeout)
    const peer = new Peer({
      config: PEER_ICE_CONFIG,
      debug: 0,
    });
    this.peer = peer;
    activeClientPeer = peer;

    this.openTimer = window.setTimeout(() => {
      this.openTimer = null;
      if (this.destroyed || this.failedOnce) return;
      this.fail(
        'Could not reach signaling service — check your internet connection.',
        'signaling-fail'
      );
    }, SIGNALING_OPEN_TIMEOUT_MS);

    peer.on('open', () => {
      if (this.destroyed || this.peer !== peer || this.failedOnce) return;
      this.clearOpenTimer();
      this.connectToHost(peer);
    });

    peer.on('disconnected', () => {
      if (this.destroyed || this.peer !== peer || peer.destroyed) return;
      try {
        peer.reconnect();
      } catch {
        // Retry on visibilitychange / online
      }
    });

    peer.on('error', (err) => {
      if (this.destroyed || this.peer !== peer || this.failedOnce) return;
      const errType = (err as { type?: string } | null)?.type ?? 'unknown';

      if (errType === 'peer-unavailable') {
        this.fail(
          'Room not found — check the code and keep host screen open.',
          'room-not-found'
        );
        return;
      }

      if (!this.conn || !this.conn.open) {
        if (!this.hasJoinedOnce) {
          this.fail(
            'Could not reach signaling service — check your internet connection.',
            'signaling-fail'
          );
        }
      }
    });
  }

  private connectToHost(peer: Peer): void {
    // Step 2: Connect to deterministic host peer ID (15s timeout)
    const targetPeerId = toPeerId(this.roomCode);
    const conn = peer.connect(targetPeerId, {
      reliable: true,
      serialization: 'json',
    });

    this.conn = conn;
    activeClientConn = conn;

    this.connTimer = window.setTimeout(() => {
      this.connTimer = null;
      if (this.destroyed || this.failedOnce || this.hasJoinedOnce) return;
      if (!conn.open) {
        this.fail(
          'Could not reach host — keep all phones on the same Wi-Fi/hotspot and turn off Mobile Data/VPN.',
          'network-blocked'
        );
      }
    }, CONN_OPEN_TIMEOUT_MS);

    const pc = conn.peerConnection;
    if (pc) {
      pc.addEventListener('iceconnectionstatechange', () => {
        if (this.destroyed || this.failedOnce || this.hasJoinedOnce) return;
        if (pc.iceConnectionState === 'failed' && !conn.open) {
          this.fail(
            'Could not reach host — keep all phones on the same Wi-Fi/hotspot and turn off Mobile Data/VPN.',
            'network-blocked'
          );
        }
      });
    }

    conn.on('open', () => {
      if (this.destroyed || this.conn !== conn || this.failedOnce) return;
      this.clearConnTimer();
      this.lastPongAt = Date.now();
      this.awaitingPong = false;
      this.receivedJoinReply = false;
      this.callbacks.onQuality('good');
      this.startHeartbeat();

      // Step 3: Send JOIN/REJOIN immediately, resend once at +1.5s, 8s timeout
      this.callbacks.onConnected(this.hasJoinedOnce || this.isRejoinMode);
      this.startJoinHandshakeTimers();
    });

    conn.on('data', (raw) => {
      if (this.destroyed || this.conn !== conn) return;
      let msg: HostToClientMessage;
      if (typeof raw === 'string') {
        try {
          msg = JSON.parse(raw) as HostToClientMessage;
        } catch {
          return;
        }
      } else if (raw && typeof raw === 'object') {
        msg = raw as HostToClientMessage;
      } else {
        return;
      }

      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'JOIN_ACCEPTED' || msg.type === 'JOIN_REJECTED') {
        this.receivedJoinReply = true;
        this.clearJoinHandshakeTimers();
        if (msg.type === 'JOIN_ACCEPTED') {
          this.hasJoinedOnce = true;
        }
      }

      if (msg.type === 'PONG') {
        const rtt = Date.now() - msg.sentAt;
        this.lastPongAt = Date.now();
        this.awaitingPong = false;
        this.callbacks.onQuality(rtt > 700 ? 'weak' : 'good');
        return;
      }

      this.callbacks.onMessage(msg);
    });

    conn.on('close', () => {
      if (this.destroyed || this.conn !== conn) return;
      this.stopHeartbeat();
      this.clearJoinHandshakeTimers();
      this.clearConnTimer();
      if (this.hasJoinedOnce) {
        this.callbacks.onQuality('reconnecting');
      } else if (!this.failedOnce) {
        this.fail(
          'Could not reach host — keep all phones on the same Wi-Fi/hotspot and turn off Mobile Data/VPN.',
          'network-blocked'
        );
      }
    });

    conn.on('error', () => {
      if (this.destroyed || this.conn !== conn || this.failedOnce) return;
      if (!this.hasJoinedOnce) {
        this.fail(
          'Could not reach host — keep all phones on the same Wi-Fi/hotspot and turn off Mobile Data/VPN.',
          'network-blocked'
        );
      }
    });
  }

  private startJoinHandshakeTimers(): void {
    this.clearJoinHandshakeTimers();

    this.joinResendTimer = window.setTimeout(() => {
      this.joinResendTimer = null;
      if (
        this.destroyed ||
        this.failedOnce ||
        this.receivedJoinReply ||
        !this.lastJoinMsg
      ) {
        return;
      }
      this.sendRaw(this.lastJoinMsg);
    }, JOIN_RESEND_DELAY_MS);

    this.joinReplyTimer = window.setTimeout(() => {
      this.joinReplyTimer = null;
      if (this.destroyed || this.failedOnce || this.receivedJoinReply) return;
      this.fail(
        'Host did not respond — ask them to keep the lobby screen open and try again.',
        'host-no-reply'
      );
    }, JOIN_REPLY_TIMEOUT_MS);
  }

  private clearJoinHandshakeTimers(): void {
    if (this.joinResendTimer !== null) {
      window.clearTimeout(this.joinResendTimer);
      this.joinResendTimer = null;
    }
    if (this.joinReplyTimer !== null) {
      window.clearTimeout(this.joinReplyTimer);
      this.joinReplyTimer = null;
    }
  }

  private sendRaw(outgoing: ClientToHostMessage): boolean {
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
      this.lastJoinMsg = outgoing;
    }

    return this.sendRaw(outgoing);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.destroyed || !this.conn || !this.conn.open) return;
      const sincePong = Date.now() - this.lastPongAt;
      if (this.awaitingPong && sincePong > 9000) {
        this.callbacks.onQuality('weak');
      }
      this.awaitingPong = true;
      this.sendRaw({ type: 'PING', playerId: this.playerId, sentAt: Date.now() });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearOpenTimer(): void {
    if (this.openTimer !== null) {
      window.clearTimeout(this.openTimer);
      this.openTimer = null;
    }
  }

  private clearConnTimer(): void {
    if (this.connTimer !== null) {
      window.clearTimeout(this.connTimer);
      this.connTimer = null;
    }
  }

  private fail(message: string, refCode: string): void {
    if (this.destroyed || this.failedOnce) return;
    this.failedOnce = true;
    this.clearOpenTimer();
    this.clearConnTimer();
    this.clearJoinHandshakeTimers();
    this.stopHeartbeat();
    this.unbindResilienceListeners();

    if (this.conn) {
      const c = this.conn;
      this.conn = null;
      if (activeClientConn === c) activeClientConn = null;
      safeCloseConn(c);
    }
    if (this.peer) {
      const p = this.peer;
      this.peer = null;
      if (activeClientPeer === p) activeClientPeer = null;
      safeDestroyPeer(p);
    }

    this.callbacks.onFailed(message, refCode);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearOpenTimer();
    this.clearConnTimer();
    this.clearJoinHandshakeTimers();
    this.stopHeartbeat();
    this.unbindResilienceListeners();

    if (this.conn) {
      const c = this.conn;
      this.conn = null;
      if (activeClientConn === c) activeClientConn = null;
      safeCloseConn(c);
    }
    if (this.peer) {
      const p = this.peer;
      this.peer = null;
      if (activeClientPeer === p) activeClientPeer = null;
      safeDestroyPeer(p);
    }
  }
}
