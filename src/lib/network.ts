import Ably from 'ably';
import Peer, { DataConnection, PeerOptions } from 'peerjs';
import {
  AdvancedNetworkConfig,
  ClientToHostMessage,
  ConnectionQuality,
  HostToClientMessage,
} from '../types';
import { loadNetworkConfig } from './storage';

// ---------------------------------------------------------------------------
// Connection Mode & Public Types
// ---------------------------------------------------------------------------

export type ConnectionMode = 'relay' | 'direct' | 'offline';

export interface HostPeerHandle {
  id: string;
  conn?: DataConnection;
  send: (msg: HostToClientMessage) => void;
}

interface RelayEnvelope<T> {
  senderId: string;
  targetId?: string;
  excludeId?: string;
  payload: T;
}

export const MAX_HIT_SNAPSHOT_BYTES = 18 * 1024;

export function clampHitSnapshot(snapshotDataUrl?: string): string | undefined {
  if (!snapshotDataUrl) return undefined;
  return snapshotDataUrl.length <= MAX_HIT_SNAPSHOT_BYTES
    ? snapshotDataUrl
    : undefined;
}

// ---------------------------------------------------------------------------
// Room Code & Channel Naming Helpers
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
    .replace(/[\s-]+/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 4);
}

export function toHostPeerId(roomCode: string): string {
  return `frenemy-game-${sanitizeRoomCode(roomCode).toLowerCase()}`;
}

export function toRelayChannelName(roomCode: string): string {
  return `frenemy:${sanitizeRoomCode(roomCode).toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// Singleton Ably WSS Relay Pre-Warm Engine (Zero-DB, Port 443)
// ---------------------------------------------------------------------------

const TOKEN_FETCH_TIMEOUT_MS = 2500;
const RELAY_JOIN_TIMEOUT_MS = 6000;
const RELAY_JOIN_RESEND_MS = 1200;
const DIRECT_TIMEOUT_MS = 7000;
const HEARTBEAT_INTERVAL_MS = 3500;

let ablyClient: Ably.Realtime | null = null;
let ablyClientId: string | null = null;
let initialTokenRequest: Ably.TokenRequest | null = null;
let prewarmPromise: Promise<ConnectionMode> | null = null;
let currentMode: ConnectionMode = 'offline';
let modeProbed = false;
const modeListeners = new Set<(mode: ConnectionMode) => void>();

function setConnectionMode(next: ConnectionMode): void {
  if (currentMode === next && modeProbed) return;
  currentMode = next;
  modeProbed = true;
  modeListeners.forEach((listener) => listener(next));
}

export function getConnectionMode(): ConnectionMode {
  return currentMode;
}

export function subscribeConnectionMode(
  listener: (mode: ConnectionMode) => void
): () => void {
  modeListeners.add(listener);
  if (modeProbed) listener(currentMode);
  return () => {
    modeListeners.delete(listener);
  };
}

function isValidTokenRequest(value: unknown): value is Ably.TokenRequest {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.keyName === 'string' &&
    candidate.keyName.length > 0 &&
    typeof candidate.mac === 'string' &&
    candidate.mac.length > 0
  );
}

async function fetchAblyTokenRequest(
  clientId: string,
  timeoutMs = TOKEN_FETCH_TIMEOUT_MS
): Promise<Ably.TokenRequest | null> {
  if (typeof fetch !== 'function') return null;
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(
      `/api/ably-token?clientId=${encodeURIComponent(clientId)}`,
      {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      }
    );
    if (!res.ok) return null;

    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('application/json')) return null;

    const data = (await res.json()) as unknown;
    if (
      data &&
      typeof data === 'object' &&
      (data as { configured?: unknown }).configured === false
    ) {
      return null;
    }

    return isValidTokenRequest(data) ? data : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

function ensureAblyConnected(client: Ably.Realtime): void {
  const state = client.connection.state;
  if (
    state === 'disconnected' ||
    state === 'suspended' ||
    state === 'closed' ||
    state === 'failed'
  ) {
    try {
      client.connection.connect();
    } catch {
      // Ignore transient wakeup errors
    }
  }
}

export async function prewarmNetwork(playerId: string): Promise<ConnectionMode> {
  if (
    ablyClient &&
    ablyClientId === playerId &&
    currentMode === 'relay'
  ) {
    ensureAblyConnected(ablyClient);
    return 'relay';
  }

  if (prewarmPromise) return prewarmPromise;

  prewarmPromise = (async () => {
    const tokenReq = await fetchAblyTokenRequest(playerId);

    if (tokenReq) {
      initialTokenRequest = tokenReq;
      ablyClientId = playerId;

      if (ablyClient) {
        try {
          ablyClient.close();
        } catch {
          // Ignore
        }
      }

      ablyClient = new Ably.Realtime({
        clientId: playerId,
        echoMessages: false,
        authCallback: (_tokenParams, callback) => {
          if (initialTokenRequest) {
            const cached = initialTokenRequest;
            initialTokenRequest = null;
            callback(null, cached);
            return;
          }
          void fetchAblyTokenRequest(playerId).then((fresh) => {
            if (fresh) {
              callback(null, fresh);
            } else {
              callback('Relay token unavailable', null);
            }
          });
        },
      });

      setConnectionMode('relay');
      return 'relay';
    }

    const fallbackMode: ConnectionMode =
      typeof navigator !== 'undefined' && navigator.onLine === false
        ? 'offline'
        : 'direct';
    setConnectionMode(fallbackMode);
    return fallbackMode;
  })();

  try {
    return await prewarmPromise;
  } finally {
    prewarmPromise = null;
  }
}

function getWarmAblyClient(playerId: string): Ably.Realtime | null {
  if (ablyClient && ablyClientId === playerId && currentMode === 'relay') {
    ensureAblyConnected(ablyClient);
    return ablyClient;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Direct Fallback ICE & PeerJS Configuration (Preview / Same-Wi-Fi Only)
// ---------------------------------------------------------------------------

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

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

export async function fetchIceServers(timeoutMs = 2000): Promise<RTCIceServer[]> {
  if (typeof fetch !== 'function') return [...DEFAULT_ICE_SERVERS];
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
    if (!Array.isArray(data?.iceServers)) return [...DEFAULT_ICE_SERVERS];
    const valid = data.iceServers.filter(isValidIceServerEntry);
    return valid.length > 0 ? valid : [...DEFAULT_ICE_SERVERS];
  } catch {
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
    iceServers = [...DEFAULT_ICE_SERVERS];
    const parsedUrls = manualRelayRaw
      .split(',')
      .map((u) => u.trim())
      .filter((u) => u.length > 0);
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
  } else if (fetchedIceServers && fetchedIceServers.length > 0) {
    iceServers = fetchedIceServers.map((s) => ({ ...s }));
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
// Host Session Manager (Relay Primary + Fast Direct Fallback)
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
  private hostId: string;
  private hostName: string;
  private callbacks: HostCallbacks;
  private destroyed = false;
  private hasOpenedOnce = false;
  private transportMode: ConnectionMode = 'offline';
  private openTimeoutTimer: number | null = null;

  // Relay (Ably) state
  private relayClient: Ably.Realtime | null = null;
  private relayChannel: Ably.RealtimeChannel | null = null;
  private relayMsgHandler: ((msg: Ably.Message) => void) | null = null;
  private relayLeaveHandler: ((msg: Ably.PresenceMessage) => void) | null = null;
  private relayConnectedHandler: (() => void) | null = null;

  // Direct fallback (PeerJS) state
  private peer: Peer | null = null;
  private connections = new Map<string, DataConnection>();
  private connToPlayer = new Map<string, string>();
  private playerToHandle = new Map<string, HostPeerHandle>();

  constructor(
    roomCode: string,
    callbacks: HostCallbacks,
    hostId = 'host',
    hostName = 'Host'
  ) {
    this.roomCode = sanitizeRoomCode(roomCode);
    this.callbacks = callbacks;
    this.hostId = hostId;
    this.hostName = hostName.trim() || 'Host';
  }

  start(): void {
    if (this.destroyed) return;
    window.addEventListener('online', this.handleOnlineOrVisible);
    document.addEventListener('visibilitychange', this.handleOnlineOrVisible);
    void this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    if (this.destroyed) return;
    const mode = await prewarmNetwork(this.hostId);
    if (this.destroyed) return;

    this.transportMode = mode;
    if (mode === 'relay') {
      await this.startRelayHost();
    } else {
      await this.startDirectHost();
    }
  }

  private async startRelayHost(): Promise<void> {
    const client = getWarmAblyClient(this.hostId);
    if (!client) {
      this.transportMode = 'direct';
      await this.startDirectHost();
      return;
    }

    this.relayClient = client;
    const channel = client.channels.get(toRelayChannelName(this.roomCode));
    this.relayChannel = channel;

    this.clearOpenTimeout();
    this.openTimeoutTimer = window.setTimeout(() => {
      if (this.destroyed || this.hasOpenedOnce) return;
      this.callbacks.onError(
        'Could not open the room right now. Check your internet and try again.',
        true,
        'host-timeout'
      );
    }, RELAY_JOIN_TIMEOUT_MS);

    const onMessage = (ablyMsg: Ably.Message) => {
      if (this.destroyed) return;
      const env = ablyMsg.data as RelayEnvelope<ClientToHostMessage> | undefined;
      if (!env || typeof env !== 'object' || !env.payload) return;
      // Strict self-echo guard
      if (env.senderId === this.hostId) return;

      const msg = env.payload;
      if (typeof msg !== 'object' || typeof msg.type !== 'string') return;

      const handle: HostPeerHandle = {
        id: env.senderId,
        send: (reply) => this.publishHostMessage(reply, env.senderId),
      };

      const rawType = msg.type as string;
      if (msg.type === 'PING' || rawType === 'HOST_PING') {
        const sentAt =
          'sentAt' in msg && typeof msg.sentAt === 'number'
            ? msg.sentAt
            : Date.now();
        handle.send({
          type: 'PONG',
          sentAt,
          serverTime: Date.now(),
        });
      }

      if (msg.type === 'PING') {
        this.callbacks.onMessage(env.senderId, msg, handle);
      } else if (rawType !== 'HOST_PING') {
        this.callbacks.onMessage(env.senderId, msg, handle);
      }
    };

    const onPresenceLeave = (member: Ably.PresenceMessage) => {
      if (this.destroyed) return;
      const leftId = member.clientId;
      if (!leftId || leftId === this.hostId) return;
      this.playerToHandle.delete(leftId);
      this.callbacks.onConnectionClosed(leftId, leftId);
    };

    const onReconnected = () => {
      if (this.destroyed || !this.relayChannel) return;
      void this.enterHostPresence();
    };

    this.relayMsgHandler = onMessage;
    this.relayLeaveHandler = onPresenceLeave;
    this.relayConnectedHandler = onReconnected;

    client.connection.on('connected', onReconnected);

    try {
      await channel.subscribe('c2h', onMessage);
      await channel.presence.subscribe('leave', onPresenceLeave);
      await this.enterHostPresence();
      if (this.destroyed) return;

      this.clearOpenTimeout();
      if (!this.hasOpenedOnce) {
        this.hasOpenedOnce = true;
        this.callbacks.onReady(this.roomCode, 'relay');
      }
    } catch {
      this.clearOpenTimeout();
      if (!this.destroyed) {
        this.callbacks.onError(
          'Could not open the room right now. Check your internet and try again.',
          true,
          'relay-error'
        );
      }
    }
  }

  private async enterHostPresence(): Promise<void> {
    if (!this.relayChannel || this.destroyed) return;
    try {
      await this.relayChannel.presence.enter({
        role: 'host',
        name: this.hostName,
        playerId: this.hostId,
      });
    } catch {
      // Retry quietly on next reconnect/visibility wakeup
    }
  }

  private publishHostMessage(
    payload: HostToClientMessage,
    targetId?: string,
    excludeId?: string
  ): void {
    if (this.destroyed || !this.relayChannel) return;
    const envelope: RelayEnvelope<HostToClientMessage> = {
      senderId: this.hostId,
      targetId,
      excludeId,
      payload,
    };
    void this.relayChannel.publish('h2c', envelope).catch(() => {
      // Ignore transient publish errors
    });
  }

  private async startDirectHost(): Promise<void> {
    if (this.destroyed) return;
    const fetchedIce = await fetchIceServers();
    if (this.destroyed) return;

    const peerId = toHostPeerId(this.roomCode);

    try {
      this.peer = new Peer(peerId, buildPeerOptions(undefined, fetchedIce));
    } catch {
      this.callbacks.onError(
        'Could not open the room right now. Please try again.',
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
    }, DIRECT_TIMEOUT_MS);

    this.peer.on('open', () => {
      if (this.destroyed) return;
      this.clearOpenTimeout();
      if (!this.hasOpenedOnce) {
        this.hasOpenedOnce = true;
        this.callbacks.onReady(this.roomCode, 'direct');
      }
    });

    this.peer.on('connection', (conn) => {
      if (this.destroyed) {
        conn.close();
        return;
      }
      this.attachDirectConnection(conn);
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
      if (this.destroyed) return;
      if (err.type === 'unavailable-id') {
        this.clearOpenTimeout();
        this.callbacks.onError(
          'That room code is already in use. Creating a fresh one...',
          true,
          'unavailable-id'
        );
      } else {
        this.clearOpenTimeout();
        this.callbacks.onError(
          'Could not connect the room. Try the same Wi-Fi or mobile hotspot.',
          true,
          err.type === 'network' ? 'network-blocked' : err.type || 'direct-error'
        );
      }
    });
  }

  private attachDirectConnection(conn: DataConnection): void {
    this.connections.set(conn.connectionId, conn);

    const handle: HostPeerHandle = {
      id: conn.connectionId,
      conn,
      send: (reply) => {
        try {
          if (conn.open) conn.send(reply);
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

  private handleOnlineOrVisible = (): void => {
    if (this.destroyed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }

    if (this.transportMode === 'relay' && this.relayClient) {
      ensureAblyConnected(this.relayClient);
      void this.enterHostPresence();
      return;
    }

    if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {
        // Ignore
      }
    }
  };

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
    if (this.transportMode === 'relay') {
      this.publishHostMessage(message, playerId);
      return;
    }
    const handle = this.playerToHandle.get(playerId);
    if (handle) handle.send(message);
  }

  broadcast(message: HostToClientMessage, excludePlayerId?: string): void {
    if (this.transportMode === 'relay') {
      this.publishHostMessage(message, undefined, excludePlayerId);
      return;
    }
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

    if (this.relayChannel) {
      const ch = this.relayChannel;
      this.relayChannel = null;
      if (this.relayMsgHandler) {
        ch.unsubscribe('c2h', this.relayMsgHandler);
        this.relayMsgHandler = null;
      }
      if (this.relayLeaveHandler) {
        ch.presence.unsubscribe('leave', this.relayLeaveHandler);
        this.relayLeaveHandler = null;
      }
      void ch.presence.leave().catch(() => {}).finally(() => {
        void ch.detach().catch(() => {});
      });
    }

    if (this.relayClient && this.relayConnectedHandler) {
      this.relayClient.connection.off('connected', this.relayConnectedHandler);
      this.relayConnectedHandler = null;
    }
    this.relayClient = null;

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
// Client Session Manager (Instant Relay Join, Zero Counting + Fast Fallback)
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
  private transportMode: ConnectionMode = 'offline';
  private hasJoinedOnce = false;
  private joinResolved = false;
  private lastSentJoinPayload: ClientToHostMessage | null = null;

  // Timers
  private joinTimeoutTimer: number | null = null;
  private joinResendTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private lastPongAt = 0;
  private awaitingPong = false;

  // Relay (Ably) state
  private relayClient: Ably.Realtime | null = null;
  private relayChannel: Ably.RealtimeChannel | null = null;
  private relayMsgHandler: ((msg: Ably.Message) => void) | null = null;

  // Direct fallback (PeerJS) state
  private peer: Peer | null = null;
  private conn: DataConnection | null = null;
  private directTimeoutTimer: number | null = null;

  constructor(roomCode: string, playerId: string, callbacks: ClientCallbacks) {
    this.roomCode = sanitizeRoomCode(roomCode);
    this.playerId = playerId;
    this.callbacks = callbacks;
  }

  start(): void {
    if (this.destroyed) return;
    window.addEventListener('online', this.handleOnlineOrVisible);
    document.addEventListener('visibilitychange', this.handleOnlineOrVisible);
    this.callbacks.onStatus('Joining room...');
    void this.bootstrap();
  }

  private async bootstrap(): Promise<void> {
    if (this.destroyed) return;
    const mode = await prewarmNetwork(this.playerId);
    if (this.destroyed) return;

    this.transportMode = mode;
    if (mode === 'relay') {
      await this.startRelayClient();
    } else {
      await this.startDirectClient();
    }
  }

  private async startRelayClient(): Promise<void> {
    const client = getWarmAblyClient(this.playerId);
    if (!client) {
      this.transportMode = 'direct';
      await this.startDirectClient();
      return;
    }

    this.relayClient = client;
    const channel = client.channels.get(toRelayChannelName(this.roomCode));
    this.relayChannel = channel;

    const onMessage = (ablyMsg: Ably.Message) => {
      if (this.destroyed) return;
      const env = ablyMsg.data as RelayEnvelope<HostToClientMessage> | undefined;
      if (!env || typeof env !== 'object' || !env.payload) return;
      // Strict self-echo & targeting guards
      if (env.senderId === this.playerId) return;
      if (env.targetId && env.targetId !== this.playerId) return;
      if (env.excludeId && env.excludeId === this.playerId) return;

      const msg = env.payload;
      if (typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'PONG') {
        const rtt = Date.now() - msg.sentAt;
        this.lastPongAt = Date.now();
        this.awaitingPong = false;
        this.callbacks.onQuality(rtt > 700 ? 'weak' : 'good');
        return;
      }

      if (msg.type === 'JOIN_ACCEPTED' || msg.type === 'JOIN_REJECTED') {
        this.joinResolved = true;
        this.clearJoinTimers();
        if (msg.type === 'JOIN_ACCEPTED') {
          this.hasJoinedOnce = true;
          this.lastPongAt = Date.now();
          this.awaitingPong = false;
          this.callbacks.onQuality('good');
          this.startHeartbeat();
        }
      }

      this.callbacks.onMessage(msg);
    };

    this.relayMsgHandler = onMessage;

    try {
      await channel.subscribe('h2c', onMessage);
      void channel.presence
        .enter({ role: 'player', playerId: this.playerId })
        .catch(() => {});

      if (this.destroyed) return;

      this.joinResolved = false;
      this.callbacks.onConnected(this.hasJoinedOnce);

      // At most ONE quiet resend at +1.2s in case the Host phone was waking from lock
      this.clearJoinTimers();
      this.joinResendTimer = window.setTimeout(() => {
        this.joinResendTimer = null;
        if (this.destroyed || this.joinResolved || !this.lastSentJoinPayload) return;
        this.send(this.lastSentJoinPayload);
      }, RELAY_JOIN_RESEND_MS);

      // Single crisp 6s timeout checking Presence for host presence
      this.joinTimeoutTimer = window.setTimeout(() => {
        this.joinTimeoutTimer = null;
        if (this.destroyed || this.joinResolved) return;
        void this.handleRelayJoinTimeout();
      }, RELAY_JOIN_TIMEOUT_MS);
    } catch {
      if (!this.destroyed) {
        this.callbacks.onFailed(
          'Could not join the room. Check your internet and try again.',
          'relay-error'
        );
      }
    }
  }

  private async handleRelayJoinTimeout(): Promise<void> {
    let hostPresent = false;
    try {
      if (this.relayChannel) {
        const members = await this.relayChannel.presence.get();
        hostPresent = members.some(
          (m) => (m.data as { role?: string } | undefined)?.role === 'host'
        );
      }
    } catch {
      hostPresent = false;
    }

    if (this.destroyed || this.joinResolved) return;

    if (!hostPresent) {
      this.callbacks.onFailed(
        'Room not found — check the code or ask your friend to open the lobby.',
        'room-not-found'
      );
    } else {
      this.callbacks.onFailed(
        "Host didn't respond — ask your friend to bring the app back on screen.",
        'host-timeout'
      );
    }
  }

  private async startDirectClient(): Promise<void> {
    if (this.destroyed) return;
    const fetchedIce = await fetchIceServers();
    if (this.destroyed) return;

    try {
      this.peer = new Peer(buildPeerOptions(undefined, fetchedIce));
    } catch {
      this.callbacks.onFailed(
        'Could not join the room right now. Check your internet and try again.',
        'peer-init-failed'
      );
      return;
    }

    const hostId = toHostPeerId(this.roomCode);

    const failOnce = (message: string, refCode: string) => {
      if (this.destroyed || this.joinResolved) return;
      this.clearDirectTimeout();
      this.callbacks.onFailed(message, refCode);
    };

    this.clearDirectTimeout();
    this.directTimeoutTimer = window.setTimeout(() => {
      failOnce(
        'Room not found — check the code or try the same Wi-Fi / hotspot.',
        'direct-timeout'
      );
    }, DIRECT_TIMEOUT_MS);

    this.peer.on('open', () => {
      if (this.destroyed || !this.peer) return;
      let conn: DataConnection;
      try {
        conn = this.peer.connect(hostId, {
          reliable: true,
          serialization: 'json',
        });
      } catch {
        failOnce(
          'Could not join the room. Try the same Wi-Fi / hotspot.',
          'peer-init-failed'
        );
        return;
      }

      this.conn = conn;

      conn.on('open', () => {
        if (this.destroyed || this.conn !== conn) return;
        this.clearDirectTimeout();
        this.lastPongAt = Date.now();
        this.awaitingPong = false;
        this.callbacks.onQuality('good');
        this.startHeartbeat();
        this.callbacks.onConnected(this.hasJoinedOnce);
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

        if (msg.type === 'JOIN_ACCEPTED' || msg.type === 'JOIN_REJECTED') {
          this.joinResolved = true;
        }

        this.callbacks.onMessage(msg);
      });

      conn.on('close', () => {
        if (this.destroyed || this.conn !== conn) return;
        this.stopHeartbeat();
        if (this.hasJoinedOnce) {
          this.callbacks.onQuality('reconnecting');
        } else {
          failOnce(
            'Could not connect directly. Try the same Wi-Fi / hotspot.',
            'direct-closed'
          );
        }
      });

      conn.on('error', () => {
        if (this.destroyed || this.conn !== conn) return;
        failOnce(
          'Could not connect directly. Try the same Wi-Fi / hotspot.',
          'direct-error'
        );
      });
    });

    this.peer.on('error', (err: { type?: string }) => {
      if (this.destroyed) return;
      if (err.type === 'peer-unavailable') {
        failOnce(
          'Room not found — check the code or ask your friend to open the lobby.',
          'room-not-found'
        );
      } else if (err.type === 'network' || err.type === 'server-error') {
        failOnce(
          'Network blocked direct connection. Try the same Wi-Fi / hotspot.',
          'network-blocked'
        );
      } else {
        failOnce(
          'Could not join the room. Try the same Wi-Fi / hotspot.',
          err.type || 'direct-error'
        );
      }
    });
  }

  private handleOnlineOrVisible = (): void => {
    if (this.destroyed) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }

    if (this.transportMode === 'relay' && this.relayClient && this.relayChannel) {
      ensureAblyConnected(this.relayClient);
      void this.relayChannel.presence
        .enter({ role: 'player', playerId: this.playerId })
        .catch(() => {});
      if (this.hasJoinedOnce) {
        this.send({ type: 'PING', playerId: this.playerId, sentAt: Date.now() });
      }
      return;
    }

    if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
      try {
        this.peer.reconnect();
      } catch {
        // Ignore
      }
    }
    if (this.conn && this.conn.open && this.hasJoinedOnce) {
      this.send({ type: 'PING', playerId: this.playerId, sentAt: Date.now() });
    }
  };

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
      this.lastSentJoinPayload = outgoing;
    }

    if (this.transportMode === 'relay') {
      if (!this.relayChannel || this.destroyed) return false;
      const envelope: RelayEnvelope<ClientToHostMessage> = {
        senderId: this.playerId,
        payload: outgoing,
      };
      void this.relayChannel.publish('c2h', envelope).catch(() => {
        // Ignore transient send failures
      });
      return true;
    }

    try {
      if (this.conn && this.conn.open) {
        this.conn.send(outgoing);
        return true;
      }
    } catch {
      // Ignore
    }
    return false;
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.destroyed) return;
      if (this.transportMode === 'relay') {
        if (!this.relayChannel) return;
      } else if (!this.conn || !this.conn.open) {
        return;
      }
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

  private clearJoinTimers(): void {
    if (this.joinResendTimer !== null) {
      window.clearTimeout(this.joinResendTimer);
      this.joinResendTimer = null;
    }
    if (this.joinTimeoutTimer !== null) {
      window.clearTimeout(this.joinTimeoutTimer);
      this.joinTimeoutTimer = null;
    }
  }

  private clearDirectTimeout(): void {
    if (this.directTimeoutTimer !== null) {
      window.clearTimeout(this.directTimeoutTimer);
      this.directTimeoutTimer = null;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('online', this.handleOnlineOrVisible);
    document.removeEventListener('visibilitychange', this.handleOnlineOrVisible);
    this.stopHeartbeat();
    this.clearJoinTimers();
    this.clearDirectTimeout();

    if (this.relayChannel) {
      const ch = this.relayChannel;
      this.relayChannel = null;
      if (this.relayMsgHandler) {
        ch.unsubscribe('h2c', this.relayMsgHandler);
        this.relayMsgHandler = null;
      }
      void ch.presence.leave().catch(() => {}).finally(() => {
        void ch.detach().catch(() => {});
      });
    }
    this.relayClient = null;

    if (this.conn) {
      try {
        this.conn.close();
      } catch {
        // Ignore
      }
      this.conn = null;
    }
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
