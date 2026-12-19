import mqtt, { type MqttClient } from 'mqtt';
import {
  ClientToHostMessage,
  ConnectionQuality,
  DeltaPacket,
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

// Free public MQTT-over-WSS brokers with deterministic room-code routing
const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
] as const;

// First character of the 4-char room code selects the exact broker for Host & all Friends
// Excludes confusing characters: O, 0, I, 1
const BROKER_PREFIX_GROUPS = [
  'ABCDEFGH', // 0: emqx
  'JKLMNPQR', // 1: hivemq
  'STUVWXYZ', // 2: mosquitto
] as const;

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const HOST_BROKER_CONNECT_TIMEOUT_MS = 5000;
const CLIENT_CONNECT_TIMEOUT_MS = 6000;
const JOIN_RESEND_DELAY_MS = 1500;
const JOIN_REPLY_TIMEOUT_MS = 7000;
const HEARTBEAT_INTERVAL_MS = 5000;
const MQTT_RECONNECT_PERIOD_MS = 2000;
const MQTT_KEEPALIVE_SEC = 30;

const PUBLISH_OPTS = { qos: 0 as const, retain: false };

export function clampHitSnapshot(snapshotDataUrl?: string): string | undefined {
  if (!snapshotDataUrl) return undefined;
  return snapshotDataUrl.length <= MAX_HIT_SNAPSHOT_BYTES
    ? snapshotDataUrl
    : undefined;
}

// ---------------------------------------------------------------------------
// Deterministic Room Code & Broker Routing Helpers
// ---------------------------------------------------------------------------

export function normalizeCode(code: string): string {
  return code.replace(/[^a-z0-9]/gi, '').toUpperCase();
}

export function sanitizeRoomCode(input: string): string {
  return normalizeCode(input).slice(0, 4);
}

export function toPeerId(code: string): string {
  return 'frenemy-v3-' + normalizeCode(code).toLowerCase();
}

function brokerIndexForCode(code: string): number {
  const first = normalizeCode(code).charAt(0);
  if (BROKER_PREFIX_GROUPS[0].includes(first)) return 0;
  if (BROKER_PREFIX_GROUPS[1].includes(first)) return 1;
  if (BROKER_PREFIX_GROUPS[2].includes(first)) return 2;
  return 0;
}

function randomChars(alphabet: string, length: number): string {
  let out = '';
  const values =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? crypto.getRandomValues(new Uint8Array(length))
      : null;

  for (let i = 0; i < length; i++) {
    const idx = values
      ? values[i] % alphabet.length
      : Math.floor(Math.random() * alphabet.length);
    out += alphabet[idx];
  }
  return out;
}

export function generateRoomCode(): string {
  return generateRoomCodeForBroker(0);
}

function generateRoomCodeForBroker(brokerIndex: number): string {
  const prefixGroup =
    BROKER_PREFIX_GROUPS[brokerIndex] ?? BROKER_PREFIX_GROUPS[0];
  return randomChars(prefixGroup, 1) + randomChars(ROOM_ALPHABET, 3);
}

function buildTopics(code: string): { hostTopic: string; allTopic: string } {
  const codeLower = normalizeCode(code).toLowerCase();
  return {
    hostTopic: `frenemy-v3/${codeLower}/host`,
    allTopic: `frenemy-v3/${codeLower}/all`,
  };
}

function buildClientId(playerId: string): string {
  const safePlayer = playerId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'p';
  const rand = Math.random().toString(36).slice(2, 7);
  return `frenemy_${safePlayer}_${rand}`;
}

function bytesToString(payload: Uint8Array | string): string {
  if (typeof payload === 'string') return payload;
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder().decode(payload);
  }
  let out = '';
  for (let i = 0; i < payload.length; i++) {
    out += String.fromCharCode(payload[i]);
  }
  return out;
}

function safeEndClient(client: MqttClient | null | undefined): void {
  if (!client) return;
  try {
    client.removeAllListeners();
    client.end(true);
  } catch {
    // Ignore cleanup errors
  }
}

// ---------------------------------------------------------------------------
// Packet Sanitizers (Keep MQTT Packets Tiny < 400 Bytes & Private)
// ---------------------------------------------------------------------------

type OutgoingClientEnvelope = ClientToHostMessage & {
  senderId: string;
};

type OutgoingHostEnvelope = HostToClientMessage & {
  senderId: string;
  toPlayerId?: string;
};

function stripSnapshotFromClientMsg(msg: ClientToHostMessage): ClientToHostMessage {
  if (msg.type === 'HIT_CLAIM' && msg.snapshotDataUrl !== undefined) {
    return { ...msg, snapshotDataUrl: undefined };
  }
  return msg;
}

function stripSnapshotFromHostMsg(msg: HostToClientMessage): HostToClientMessage {
  if (msg.type === 'HIT_CONFIRMED') {
    return {
      ...msg,
      hit: { ...msg.hit, snapshotDataUrl: undefined },
      state: {
        ...msg.state,
        lastHit: msg.state.lastHit
          ? { ...msg.state.lastHit, snapshotDataUrl: undefined }
          : null,
      },
    };
  }
  if (msg.type === 'STATE_SYNC' && msg.state.lastHit?.snapshotDataUrl !== undefined) {
    return {
      ...msg,
      state: {
        ...msg.state,
        lastHit: { ...msg.state.lastHit, snapshotDataUrl: undefined },
      },
    };
  }
  if (
    (msg.type === 'JOIN_ACCEPTED' ||
      msg.type === 'MATCH_START' ||
      msg.type === 'MATCH_END' ||
      msg.type === 'HIT_UNDONE') &&
    msg.state.lastHit?.snapshotDataUrl !== undefined
  ) {
    return {
      ...msg,
      state: {
        ...msg.state,
        lastHit: { ...msg.state.lastHit, snapshotDataUrl: undefined },
      },
    };
  }
  return msg;
}

// ---------------------------------------------------------------------------
// Module-Level Relay State (Authoritative Host Survives Re-renders)
// ---------------------------------------------------------------------------

let activeHostMqtt: MqttClient | null = null;
const hostHandles = new Map<string, HostPeerHandle>(); // playerId -> handle
let activeClientMqtt: MqttClient | null = null;

// ---------------------------------------------------------------------------
// Connection Mode Helpers
// ---------------------------------------------------------------------------

const modeListeners = new Set<(mode: ConnectionMode) => void>();

export function getConnectionMode(): ConnectionMode {
  return 'relay';
}

export function subscribeConnectionMode(
  listener: (mode: ConnectionMode) => void
): () => void {
  modeListeners.add(listener);
  listener('relay');
  return () => {
    modeListeners.delete(listener);
  };
}

export async function prewarmNetwork(_playerId: string): Promise<ConnectionMode> {
  return 'relay';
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
// Host Session Manager (MQTT-over-WSS Star Authority — Up to 12 Players)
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
  private requestedCode: string;
  private roomCode: string;
  private hostId: string;
  private callbacks: HostCallbacks;

  private destroyed = false;
  private hasOpened = false;
  private client: MqttClient | null = null;
  private hostTopic = '';
  private allTopic = '';
  private probeTimer: number | null = null;
  private boundPlayers = new Set<string>();

  constructor(
    roomCode: string,
    callbacks: HostCallbacks,
    hostId = 'host',
    _hostName = 'Host'
  ) {
    this.requestedCode = sanitizeRoomCode(roomCode);
    this.roomCode = this.requestedCode || generateRoomCodeForBroker(0);
    this.hostId = hostId;
    this.callbacks = callbacks;
  }

  private handleVisibilityOrOnline = (): void => {
    if (this.destroyed || !this.client || !this.hasOpened) return;
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      return;
    }
    try {
      if (!this.client.connected) {
        this.client.reconnect();
      } else if (this.hostTopic) {
        this.client.subscribe(this.hostTopic, { qos: 0 });
      }
    } catch {
      // Ignore transient reconnect error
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

  private clearProbeTimer(): void {
    if (this.probeTimer !== null) {
      window.clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
  }

  start(): void {
    if (this.destroyed) return;
    this.bindResilienceListeners();

    if (activeHostMqtt) {
      safeEndClient(activeHostMqtt);
      activeHostMqtt = null;
    }
    hostHandles.clear();

    this.tryBroker(0);
  }

  private tryBroker(brokerIndex: number): void {
    if (this.destroyed || this.hasOpened) return;

    if (brokerIndex >= MQTT_BROKERS.length) {
      this.clearProbeTimer();
      this.callbacks.onError(
        'Could not connect to room relay — Wi-Fi may be blocking WebSocket ports.',
        true,
        'relay-blocked'
      );
      return;
    }

    this.clearProbeTimer();
    if (this.client) {
      safeEndClient(this.client);
      this.client = null;
    }

    const brokerUrl = MQTT_BROKERS[brokerIndex];
    const client = mqtt.connect(brokerUrl, {
      clientId: buildClientId(this.hostId),
      clean: true,
      reconnectPeriod: MQTT_RECONNECT_PERIOD_MS,
      keepalive: MQTT_KEEPALIVE_SEC,
      connectTimeout: HOST_BROKER_CONNECT_TIMEOUT_MS,
    });

    this.client = client;
    activeHostMqtt = client;
    let settled = false;

    const failAndFallback = () => {
      if (settled || this.destroyed || this.hasOpened || this.client !== client) {
        return;
      }
      settled = true;
      this.clearProbeTimer();
      safeEndClient(client);
      if (this.client === client) this.client = null;
      if (activeHostMqtt === client) activeHostMqtt = null;
      this.tryBroker(brokerIndex + 1);
    };

    this.probeTimer = window.setTimeout(
      failAndFallback,
      HOST_BROKER_CONNECT_TIMEOUT_MS
    );

    client.on('connect', () => {
      if (this.destroyed || this.client !== client) return;

      if (!this.hasOpened) {
        settled = true;
        this.clearProbeTimer();
        this.hasOpened = true;

        // Route deterministically: ensure room code's first char maps to THIS broker
        const code =
          this.requestedCode.length === 4 &&
          brokerIndexForCode(this.requestedCode) === brokerIndex
            ? this.requestedCode
            : generateRoomCodeForBroker(brokerIndex);

        this.roomCode = code;
        const topics = buildTopics(code);
        this.hostTopic = topics.hostTopic;
        this.allTopic = topics.allTopic;

        client.subscribe(this.hostTopic, { qos: 0 }, (err) => {
          if (this.destroyed || this.client !== client) return;
          if (err) {
            // Even if subscribe callback flags an error, attempt ready only if clean
            this.callbacks.onError(
              'Could not connect to room relay — Wi-Fi may be blocking WebSocket ports.',
              true,
              'relay-blocked'
            );
            return;
          }
          this.callbacks.onReady(this.roomCode, 'relay');
        });
        return;
      }

      // Reconnected after brief backgrounding / WhatsApp share — re-subscribe cleanly
      if (this.hostTopic) {
        client.subscribe(this.hostTopic, { qos: 0 });
      }
    });

    client.on('message', (topic, payload) => {
      if (this.destroyed || this.client !== client) return;
      if (topic !== this.hostTopic) return;

      let parsed: Partial<ClientToHostMessage> & { senderId?: string };
      try {
        parsed = JSON.parse(bytesToString(payload)) as Partial<ClientToHostMessage> & {
          senderId?: string;
        };
      } catch {
        return;
      }

      if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
        return;
      }

      // Zero self-echo
      if (parsed.senderId === this.hostId) return;

      const msg = parsed as ClientToHostMessage & { senderId?: string };
      const knownId =
        (typeof msg.senderId === 'string' && msg.senderId) ||
        ('playerId' in msg && typeof msg.playerId === 'string' ? msg.playerId : null);

      const handle = this.getOrCreateHandle(knownId ?? 'unknown');

      if (msg.type === 'PING' && knownId) {
        this.publishToAll(
          {
            type: 'PONG',
            sentAt: msg.sentAt,
            serverTime: Date.now(),
          },
          knownId
        );
      }

      const boundId = knownId && this.boundPlayers.has(knownId) ? knownId : null;
      this.callbacks.onMessage(boundId, msg, handle);
    });

    client.on('error', () => {
      if (!this.hasOpened) {
        failAndFallback();
      }
    });
  }

  private getOrCreateHandle(playerId: string): HostPeerHandle {
    const existing = hostHandles.get(playerId);
    if (existing) return existing;

    const handle: HostPeerHandle = {
      id: playerId,
      send: (msg) => {
        this.publishToAll(msg, playerId);
      },
      close: () => {
        this.boundPlayers.delete(playerId);
        hostHandles.delete(playerId);
        if (!this.destroyed) {
          this.callbacks.onConnectionClosed(playerId, playerId);
        }
      },
    };
    hostHandles.set(playerId, handle);
    return handle;
  }

  private publishToAll(message: HostToClientMessage, toPlayerId?: string): void {
    if (this.destroyed || !this.client || !this.allTopic) return;
    const safeMsg = stripSnapshotFromHostMsg(message);
    const envelope: OutgoingHostEnvelope = {
      ...safeMsg,
      senderId: this.hostId,
      ...(toPlayerId ? { toPlayerId } : {}),
    };

    try {
      this.client.publish(this.allTopic, JSON.stringify(envelope), PUBLISH_OPTS);
    } catch {
      // Ignore transient publish errors
    }
  }

  bindPlayer(playerId: string, handle: HostPeerHandle): void {
    this.boundPlayers.add(playerId);
    hostHandles.set(playerId, handle);
  }

  sendToConn(handle: HostPeerHandle, message: HostToClientMessage): void {
    handle.send(message);
  }

  sendToPlayer(playerId: string, message: HostToClientMessage): void {
    this.publishToAll(message, playerId);
  }

  broadcast(message: HostToClientMessage, _excludePlayerId?: string): void {
    this.publishToAll(message);
  }

  /**
   * Publishes an ultra-compact single-pass JSON delta packet (<= ~120 bytes)
   * with qos: 0, retain: false — zero full state overhead during active combat.
   */
  broadcastDelta(packet: DeltaPacket): void {
    if (this.destroyed || !this.client || !this.allTopic) return;
    try {
      this.client.publish(this.allTopic, JSON.stringify(packet), PUBLISH_OPTS);
    } catch {
      // Ignore transient publish errors
    }
  }

  getActivePeerCount(): number {
    return this.boundPlayers.size;
  }

  getRoomCode(): string {
    return this.roomCode;
  }

  getMaxPlayers(): number {
    return MAX_PLAYERS;
  }

  destroy(notifyClients = true): void {
    if (this.destroyed) return;
    if (notifyClients && this.client && this.allTopic) {
      this.publishToAll({
        type: 'HOST_CLOSING',
        message: 'The host ended the room.',
      });
    }
    this.destroyed = true;
    this.clearProbeTimer();
    this.unbindResilienceListeners();
    this.boundPlayers.clear();
    hostHandles.clear();

    if (this.client) {
      const c = this.client;
      this.client = null;
      if (activeHostMqtt === c) activeHostMqtt = null;
      safeEndClient(c);
    }
  }
}

// ---------------------------------------------------------------------------
// Friend Client Session Manager (MQTT-over-WSS Deterministic Join)
// ---------------------------------------------------------------------------

export interface ClientCallbacks {
  onStatus: (status: string) => void;
  onQuality: (quality: ConnectionQuality) => void;
  onConnected: (isRejoin: boolean) => void;
  onMessage: (msg: HostToClientMessage) => void;
  onDelta?: (packet: DeltaPacket) => void;
  onFailed: (friendlyMessage: string, refCode?: string) => void;
}

export class AimClientSession {
  private roomCode: string;
  private playerId: string;
  private callbacks: ClientCallbacks;
  private isRejoinMode: boolean;

  private destroyed = false;
  private failedOnce = false;
  private hasOpened = false;
  private hasJoinedOnce = false;
  private receivedJoinReply = false;

  private client: MqttClient | null = null;
  private hostTopic = '';
  private allTopic = '';
  private connectTimer: number | null = null;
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
    if (this.destroyed || !this.client || !this.hasOpened) return;
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'hidden'
    ) {
      return;
    }
    try {
      if (!this.client.connected) {
        this.client.reconnect();
      } else if (this.allTopic) {
        this.client.subscribe(this.allTopic, { qos: 0 });
      }
    } catch {
      // Ignore transient reconnect error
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

    if (activeClientMqtt) {
      safeEndClient(activeClientMqtt);
      activeClientMqtt = null;
    }

    const brokerIndex = brokerIndexForCode(this.roomCode);
    const brokerUrl = MQTT_BROKERS[brokerIndex];
    const topics = buildTopics(this.roomCode);
    this.hostTopic = topics.hostTopic;
    this.allTopic = topics.allTopic;

    const client = mqtt.connect(brokerUrl, {
      clientId: buildClientId(this.playerId),
      clean: true,
      reconnectPeriod: MQTT_RECONNECT_PERIOD_MS,
      keepalive: MQTT_KEEPALIVE_SEC,
      connectTimeout: CLIENT_CONNECT_TIMEOUT_MS,
    });

    this.client = client;
    activeClientMqtt = client;

    this.connectTimer = window.setTimeout(() => {
      this.connectTimer = null;
      if (this.destroyed || this.failedOnce || this.hasOpened) return;
      this.fail(
        'Could not connect to room relay — Wi-Fi may be blocking WebSocket ports.',
        'relay-blocked'
      );
    }, CLIENT_CONNECT_TIMEOUT_MS);

    client.on('connect', () => {
      if (this.destroyed || this.client !== client || this.failedOnce) return;

      const isInitial = !this.hasOpened;
      this.clearConnectTimer();
      this.hasOpened = true;

      client.subscribe(this.allTopic, { qos: 0 }, (err) => {
        if (this.destroyed || this.client !== client || this.failedOnce) return;
        if (err && isInitial) {
          this.fail(
            'Could not connect to room relay — Wi-Fi may be blocking WebSocket ports.',
            'relay-blocked'
          );
          return;
        }

        if (isInitial) {
          this.lastPongAt = Date.now();
          this.awaitingPong = false;
          this.receivedJoinReply = false;
          this.callbacks.onQuality('good');
          this.startHeartbeat();
          this.callbacks.onConnected(this.hasJoinedOnce || this.isRejoinMode);
          this.startJoinHandshakeTimers();
        } else {
          this.callbacks.onQuality('good');
        }
      });
    });

    client.on('message', (topic, payload) => {
      if (this.destroyed || this.client !== client) return;
      if (topic !== this.allTopic) return;

      let parsed: (Partial<HostToClientMessage> & {
        senderId?: string;
        toPlayerId?: string;
        t?: string;
      }) | null;
      try {
        parsed = JSON.parse(bytesToString(payload)) as Partial<HostToClientMessage> & {
          senderId?: string;
          toPlayerId?: string;
          t?: string;
        };
      } catch {
        return;
      }

      if (!parsed || typeof parsed !== 'object') {
        return;
      }

      // Fast path for ultra-compact combat delta packets (t:'h' | t:'tm')
      if (parsed.t === 'h' || parsed.t === 'tm') {
        this.callbacks.onDelta?.(parsed as unknown as DeltaPacket);
        return;
      }

      if (typeof parsed.type !== 'string') {
        return;
      }

      // Zero self-echo
      if (parsed.senderId === this.playerId) return;

      // Filter targeted Host messages strictly to this player
      if (
        typeof parsed.toPlayerId === 'string' &&
        parsed.toPlayerId !== this.playerId
      ) {
        return;
      }

      const msg = parsed as HostToClientMessage;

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

    client.on('offline', () => {
      if (this.destroyed || this.client !== client) return;
      if (this.hasJoinedOnce) {
        this.callbacks.onQuality('reconnecting');
      }
    });

    client.on('error', () => {
      if (this.destroyed || this.client !== client || this.failedOnce) return;
      if (!this.hasOpened) {
        this.fail(
          'Could not connect to room relay — Wi-Fi may be blocking WebSocket ports.',
          'relay-blocked'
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
      this.publishToHost(this.lastJoinMsg);
    }, JOIN_RESEND_DELAY_MS);

    this.joinReplyTimer = window.setTimeout(() => {
      this.joinReplyTimer = null;
      if (this.destroyed || this.failedOnce || this.receivedJoinReply) return;
      this.fail(
        'Room not found — check the code and keep host screen open.',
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

  private publishToHost(msg: ClientToHostMessage): boolean {
    if (this.destroyed || !this.client || !this.hostTopic) return false;
    const safeMsg = stripSnapshotFromClientMsg(msg);
    const envelope: OutgoingClientEnvelope = {
      ...safeMsg,
      senderId: this.playerId,
    };

    try {
      this.client.publish(this.hostTopic, JSON.stringify(envelope), PUBLISH_OPTS);
      return true;
    } catch {
      return false;
    }
  }

  send(msg: ClientToHostMessage): boolean {
    const safeMsg = stripSnapshotFromClientMsg(msg);
    if (safeMsg.type === 'JOIN' || safeMsg.type === 'REJOIN') {
      this.lastJoinMsg = safeMsg;
    }
    return this.publishToHost(safeMsg);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      if (this.destroyed || !this.client || !this.client.connected) return;
      const sincePong = Date.now() - this.lastPongAt;
      if (this.awaitingPong && sincePong > 12_000) {
        this.callbacks.onQuality('weak');
      }
      this.awaitingPong = true;
      this.publishToHost({
        type: 'PING',
        playerId: this.playerId,
        sentAt: Date.now(),
      });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private fail(message: string, refCode: string): void {
    if (this.destroyed || this.failedOnce) return;
    this.failedOnce = true;
    this.clearConnectTimer();
    this.clearJoinHandshakeTimers();
    this.stopHeartbeat();
    this.unbindResilienceListeners();

    if (this.client) {
      const c = this.client;
      this.client = null;
      if (activeClientMqtt === c) activeClientMqtt = null;
      safeEndClient(c);
    }

    this.callbacks.onFailed(message, refCode);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.clearConnectTimer();
    this.clearJoinHandshakeTimers();
    this.stopHeartbeat();
    this.unbindResilienceListeners();

    if (this.client) {
      const c = this.client;
      this.client = null;
      if (activeClientMqtt === c) activeClientMqtt = null;
      safeEndClient(c);
    }
  }
}
