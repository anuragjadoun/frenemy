import {
  ClientToHostMessage,
  ConnectionQuality,
  HostToClientMessage,
  MAX_PLAYERS,
} from '../types';
import { decodeLanCode, encodeLanCode } from './lanCodec';

// ---------------------------------------------------------------------------
// Public Types & Shared Constants
// ---------------------------------------------------------------------------

export type ConnectionMode = 'relay' | 'direct' | 'offline';

export interface HostPeerHandle {
  id: string;
  send: (msg: HostToClientMessage) => void;
  close?: () => void;
}

export class LanPairingError extends Error {
  readonly refCode: string;
  constructor(message: string, refCode: string) {
    super(message);
    this.name = 'LanPairingError';
    this.refCode = refCode;
  }
}

export const MAX_HIT_SNAPSHOT_BYTES = 18 * 1024;
export const LAN_CONNECT_ERROR_MESSAGE =
  "Couldn't connect on Wi-Fi — make sure all phones are on the exact same Wi-Fi and router allows device-to-device connections.";

const LAN_CHANNEL_LABEL = 'frenemy-lan';
const CAMERA_PROBE_TIMEOUT_MS = 1500;
const ICE_GATHER_TIMEOUT_MS = 2000;
const LAN_CONNECT_TIMEOUT_MS = 8000;
const HEARTBEAT_INTERVAL_MS = 3000;

export function clampHitSnapshot(snapshotDataUrl?: string): string | undefined {
  if (!snapshotDataUrl) return undefined;
  return snapshotDataUrl.length <= MAX_HIT_SNAPSHOT_BYTES
    ? snapshotDataUrl
    : undefined;
}

// ---------------------------------------------------------------------------
// Room Code Helpers (Preserved for lobby labels & existing imports)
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

// ---------------------------------------------------------------------------
// Connection Mode Helpers (Pure Local LAN)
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
// Chrome Android Real Local IP Unlock & Non-Trickle ICE Gathering
// ---------------------------------------------------------------------------

/**
 * Prompts camera permission briefly (and immediately releases the stream)
 * when not yet granted, so Chrome Android exposes real 192.168.x.x LAN host
 * candidates instead of `.local` mDNS names that some Wi-Fi routers drop.
 */
function stopStreamTracks(stream: MediaStream | null): void {
  if (!stream) return;
  stream.getTracks().forEach((track) => {
    try {
      track.stop();
    } catch {
      // Ignore
    }
  });
}

export async function unlockLocalIpForLan(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return;
  }

  try {
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      let permTimer: number | undefined;
      const permState = await Promise.race([
        navigator.permissions
          .query({ name: 'camera' as PermissionName })
          .then((status) => status.state)
          .catch(() => 'prompt' as const),
        new Promise<'prompt'>((resolve) => {
          permTimer = window.setTimeout(() => resolve('prompt'), 400);
        }),
      ]);
      if (permTimer !== undefined) window.clearTimeout(permTimer);
      if (permState === 'granted' || permState === 'denied') {
        return;
      }
    }
  } catch {
    // Permissions API not supported for 'camera' on some browsers; fall through
  }

  let timeoutId: number | undefined;
  try {
    // Attach immediate track cleanup so even if timeout wins, camera is never leaked
    const probePromise = navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      })
      .then((stream) => {
        stopStreamTracks(stream);
      })
      .catch(() => {
        // Ignore denied/busy camera probe and continue creating offer
      });

    await Promise.race([
      probePromise,
      new Promise<void>((resolve) => {
        timeoutId = window.setTimeout(resolve, CAMERA_PROBE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    // Continue straight to WebRTC offer even if probe throws
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  }
}

function createLanPeerConnection(): RTCPeerConnection {
  // Strictly zero STUN/TURN servers — pure local Wi-Fi host candidates only
  return new RTCPeerConnection({ iceServers: [] });
}

function waitForIceGatheringComplete(
  pc: RTCPeerConnection,
  timeoutMs = ICE_GATHER_TIMEOUT_MS
): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onStateChange);
      pc.removeEventListener('icecandidate', onCandidate);
      resolve();
    };

    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };

    const onCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (event.candidate === null) {
        finish();
      }
    };

    const timer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onStateChange);
    pc.addEventListener('icecandidate', onCandidate);
  });
}

function generatePairId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `lan-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `lan-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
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
// Host Session Manager (Star Topology LAN Host — Up to 8 Friends)
// ---------------------------------------------------------------------------

interface HostLanEntry {
  pairId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  handle: HostPeerHandle;
  connectTimer: number | null;
  paired: boolean;
}

export interface HostCallbacks {
  onReady: (roomCode: string, mode: ConnectionMode) => void;
  onError: (friendlyMessage: string, retryable?: boolean, refCode?: string) => void;
  onMessage: (
    playerId: string | null,
    msg: ClientToHostMessage,
    handle: HostPeerHandle
  ) => void;
  onConnectionClosed: (playerId: string | null, handleId: string) => void;
  onPeerPaired?: (pairId: string) => void;
  onPairFailed?: (pairId: string, friendlyMessage: string) => void;
}

export class AimHostSession {
  private roomCode: string;
  private callbacks: HostCallbacks;
  private destroyed = false;

  private peers = new Map<string, HostLanEntry>(); // pairId -> { pc, dc }
  private pairToPlayer = new Map<string, string>(); // pairId -> playerId
  private playerToPair = new Map<string, string>(); // playerId -> pairId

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
    // Instant local LAN room — zero server lookup, zero timeout
    this.callbacks.onReady(this.roomCode, 'direct');
  }

  getActivePeerCount(): number {
    let count = 0;
    for (const entry of this.peers.values()) {
      if (entry.dc.readyState === 'open') count += 1;
    }
    return count;
  }

  async createLanOffer(): Promise<{ pairId: string; code: string }> {
    if (this.destroyed) {
      throw new Error('Room closed');
    }

    if (this.playerToPair.size >= MAX_PLAYERS - 1) {
      throw new Error(`Room is full (max ${MAX_PLAYERS} players).`);
    }

    // Unlock real 192.168.x.x local IP candidates on Android Chrome
    await unlockLocalIpForLan();
    if (this.destroyed) {
      throw new Error('Room closed');
    }

    const pairId = generatePairId();
    const pc = createLanPeerConnection();
    const dc = pc.createDataChannel(LAN_CHANNEL_LABEL, { ordered: true });

    const handle: HostPeerHandle = {
      id: pairId,
      send: (msg) => this.sendViaEntry(entry, msg),
      close: () => this.closeEntry(pairId, true),
    };

    const entry: HostLanEntry = {
      pairId,
      pc,
      dc,
      handle,
      connectTimer: null,
      paired: false,
    };

    this.peers.set(pairId, entry);
    this.attachHostListeners(entry);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGatheringComplete(pc, ICE_GATHER_TIMEOUT_MS);

    if (this.destroyed || !this.peers.has(pairId)) {
      throw new LanPairingError('Pairing cancelled.', 'offer-timeout');
    }

    const localSdp = pc.localDescription?.sdp ?? '';
    if (localSdp.trim().length < 20) {
      this.closeEntry(pairId, false);
      throw new LanPairingError(
        'Could not gather local Wi-Fi address. Tap Retry QR.',
        'ice-empty'
      );
    }

    let code = '';
    try {
      code = await encodeLanCode('offer', localSdp);
    } catch {
      this.closeEntry(pairId, false);
      throw new LanPairingError(
        'Could not encode Wi-Fi pairing code. Tap Retry QR.',
        'encode-fail'
      );
    }

    if (!code || code.trim().length < 20) {
      this.closeEntry(pairId, false);
      throw new LanPairingError(
        'Could not encode Wi-Fi pairing code. Tap Retry QR.',
        'encode-fail'
      );
    }

    return { pairId, code };
  }

  async acceptLanAnswer(
    pairId: string,
    answerCode: string
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const entry = this.peers.get(pairId);
    if (!entry || this.destroyed) {
      return {
        ok: false,
        error: 'Pairing code expired. Tap Add Friend (Wi-Fi) to make a new QR.',
      };
    }

    const decoded = await decodeLanCode(answerCode);
    if (!decoded || decoded.type !== 'answer') {
      return {
        ok: false,
        error: "That doesn't look like a valid Friend reply QR (FA1:).",
      };
    }

    try {
      await entry.pc.setRemoteDescription({
        type: 'answer',
        sdp: decoded.sdp,
      });
    } catch {
      return {
        ok: false,
        error: LAN_CONNECT_ERROR_MESSAGE,
      };
    }

    // Start 8s Wi-Fi connection watchdog after Answer is applied
    this.clearEntryTimer(entry);
    entry.connectTimer = window.setTimeout(() => {
      entry.connectTimer = null;
      if (this.destroyed) return;
      if (entry.dc.readyState !== 'open' && entry.pc.connectionState !== 'connected') {
        this.callbacks.onPairFailed?.(pairId, LAN_CONNECT_ERROR_MESSAGE);
        this.closeEntry(pairId, false);
      }
    }, LAN_CONNECT_TIMEOUT_MS);

    return { ok: true };
  }

  cancelPendingOffer(pairId?: string): void {
    if (pairId) {
      const entry = this.peers.get(pairId);
      if (entry && !entry.paired) {
        this.closeEntry(pairId, false);
      }
      return;
    }

    for (const [id, entry] of this.peers.entries()) {
      if (!entry.paired) {
        this.closeEntry(id, false);
      }
    }
  }

  private attachHostListeners(entry: HostLanEntry): void {
    const { pairId, pc, dc, handle } = entry;

    dc.onopen = () => {
      if (this.destroyed) return;
      this.clearEntryTimer(entry);
      entry.paired = true;
      this.callbacks.onPeerPaired?.(pairId);
    };

    dc.onmessage = (event) => {
      if (this.destroyed) return;
      let msg: ClientToHostMessage;
      try {
        msg = JSON.parse(String(event.data)) as ClientToHostMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'PING') {
        this.sendViaEntry(entry, {
          type: 'PONG',
          sentAt: msg.sentAt,
          serverTime: Date.now(),
        });
      }

      const knownPlayerId = this.pairToPlayer.get(pairId) ?? null;
      this.callbacks.onMessage(knownPlayerId, msg, handle);
    };

    const handleDisconnect = () => {
      this.closeEntry(pairId, true);
    };

    dc.onclose = handleDisconnect;
    dc.onerror = handleDisconnect;

    pc.onconnectionstatechange = () => {
      if (this.destroyed) return;
      const state = pc.connectionState;
      if (state === 'connected') {
        this.clearEntryTimer(entry);
        return;
      }
      if (state === 'failed') {
        this.clearEntryTimer(entry);
        if (!entry.paired) {
          this.callbacks.onPairFailed?.(pairId, LAN_CONNECT_ERROR_MESSAGE);
        }
        this.closeEntry(pairId, entry.paired);
        return;
      }
      if (state === 'closed') {
        this.closeEntry(pairId, entry.paired);
      }
    };
  }

  private clearEntryTimer(entry: HostLanEntry): void {
    if (entry.connectTimer !== null) {
      window.clearTimeout(entry.connectTimer);
      entry.connectTimer = null;
    }
  }

  private closeEntry(pairId: string, notifyApp: boolean): void {
    const entry = this.peers.get(pairId);
    if (!entry) return;
    this.peers.delete(pairId);
    this.clearEntryTimer(entry);

    const pid = this.pairToPlayer.get(pairId) ?? null;
    this.pairToPlayer.delete(pairId);
    if (pid && this.playerToPair.get(pid) === pairId) {
      this.playerToPair.delete(pid);
    }

    try {
      entry.dc.onopen = null;
      entry.dc.onmessage = null;
      entry.dc.onclose = null;
      entry.dc.onerror = null;
      entry.dc.close();
    } catch {
      // Ignore
    }
    try {
      entry.pc.onconnectionstatechange = null;
      entry.pc.close();
    } catch {
      // Ignore
    }

    if (notifyApp && !this.destroyed) {
      this.callbacks.onConnectionClosed(pid, pairId);
    }
  }

  private sendViaEntry(entry: HostLanEntry, message: HostToClientMessage): void {
    try {
      if (entry.dc.readyState === 'open') {
        entry.dc.send(JSON.stringify(message));
      }
    } catch {
      // Ignore closed channel write errors
    }
  }

  bindPlayer(playerId: string, handle: HostPeerHandle): void {
    const prevPairId = this.playerToPair.get(playerId);
    if (prevPairId && prevPairId !== handle.id) {
      this.closeEntry(prevPairId, false);
    }
    this.pairToPlayer.set(handle.id, playerId);
    this.playerToPair.set(playerId, handle.id);
  }

  sendToConn(handle: HostPeerHandle, message: HostToClientMessage): void {
    handle.send(message);
  }

  sendToPlayer(playerId: string, message: HostToClientMessage): void {
    const pairId = this.playerToPair.get(playerId);
    if (!pairId) return;
    const entry = this.peers.get(pairId);
    if (entry) this.sendViaEntry(entry, message);
  }

  broadcast(message: HostToClientMessage, excludePlayerId?: string): void {
    let serialized: string;
    try {
      serialized = JSON.stringify(message);
    } catch {
      return;
    }

    for (const [playerId, pairId] of this.playerToPair.entries()) {
      if (excludePlayerId && playerId === excludePlayerId) continue;
      const entry = this.peers.get(pairId);
      if (entry && entry.dc.readyState === 'open') {
        try {
          entry.dc.send(serialized);
        } catch {
          // Ignore individual channel errors so other friends stay unaffected
        }
      }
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

    const allIds = Array.from(this.peers.keys());
    for (const id of allIds) {
      this.closeEntry(id, false);
    }
    this.peers.clear();
    this.pairToPlayer.clear();
    this.playerToPair.clear();
  }
}

// ---------------------------------------------------------------------------
// Friend Client Session Manager (Native LAN Answer + Auto-Join)
// ---------------------------------------------------------------------------

export interface ClientCallbacks {
  onStatus: (status: string) => void;
  onQuality: (quality: ConnectionQuality) => void;
  onConnected: (isRejoin: boolean) => void;
  onMessage: (msg: HostToClientMessage) => void;
  onFailed: (friendlyMessage: string, refCode?: string) => void;
}

export class AimClientSession {
  private callbacks: ClientCallbacks;
  private playerId: string;
  private destroyed = false;
  private hasJoinedOnce = false;
  private failedOnce = false;

  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private connectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private lastPongAt = 0;
  private awaitingPong = false;

  constructor(_roomCode: string, playerId: string, callbacks: ClientCallbacks) {
    this.playerId = playerId;
    this.callbacks = callbacks;
  }

  start(): void {
    // Explicit pairing starts via acceptLanOfferAndCreateAnswer()
  }

  async acceptLanOfferAndCreateAnswer(
    offerCode: string
  ): Promise<{ ok: true; answerCode: string } | { ok: false; error: string }> {
    if (this.destroyed) {
      return { ok: false, error: 'Session closed.' };
    }

    const decoded = await decodeLanCode(offerCode);
    if (!decoded || decoded.type !== 'offer') {
      return {
        ok: false,
        error: "That doesn't look like a valid Host room QR (FL1:).",
      };
    }

    this.cleanupConnection();
    this.failedOnce = false;

    // Ensure camera permission is unlocked for real LAN IP candidates (usually already granted by QR scanner)
    await unlockLocalIpForLan();
    if (this.destroyed) {
      return { ok: false, error: 'Session closed.' };
    }

    const pc = createLanPeerConnection();
    this.pc = pc;

    pc.ondatachannel = (event) => {
      if (this.destroyed || this.pc !== pc) return;
      this.attachDataChannel(event.channel);
    };

    const startConnectWatchdog = () => {
      if (this.connectTimer !== null || this.hasJoinedOnce || this.failedOnce) return;
      this.connectTimer = window.setTimeout(() => {
        this.connectTimer = null;
        if (this.destroyed || this.failedOnce) return;
        if (!this.dc || this.dc.readyState !== 'open') {
          this.fail(LAN_CONNECT_ERROR_MESSAGE, 'lan-timeout');
        }
      }, LAN_CONNECT_TIMEOUT_MS);
    };

    pc.oniceconnectionstatechange = () => {
      if (this.destroyed || this.pc !== pc || this.failedOnce) return;
      const state = pc.iceConnectionState;
      if (state === 'checking') {
        startConnectWatchdog();
      } else if (state === 'failed') {
        this.fail(LAN_CONNECT_ERROR_MESSAGE, 'lan-failed');
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed || this.pc !== pc || this.failedOnce) return;
      const state = pc.connectionState;
      if (state === 'connecting') {
        startConnectWatchdog();
      } else if (state === 'connected') {
        this.clearConnectTimer();
      } else if (state === 'failed') {
        this.fail(LAN_CONNECT_ERROR_MESSAGE, 'lan-failed');
      } else if (state === 'closed' && this.hasJoinedOnce) {
        this.callbacks.onQuality('reconnecting');
      }
    };

    try {
      await pc.setRemoteDescription({
        type: 'offer',
        sdp: decoded.sdp,
      });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIceGatheringComplete(pc, ICE_GATHER_TIMEOUT_MS);

      const localSdp = pc.localDescription?.sdp;
      if (!localSdp) {
        this.cleanupConnection();
        return { ok: false, error: 'Could not generate reply QR code.' };
      }

      const answerCode = await encodeLanCode('answer', localSdp);
      return { ok: true, answerCode };
    } catch {
      this.cleanupConnection();
      return { ok: false, error: LAN_CONNECT_ERROR_MESSAGE };
    }
  }

  private attachDataChannel(dc: RTCDataChannel): void {
    this.dc = dc;

    dc.onopen = () => {
      if (this.destroyed || this.dc !== dc) return;
      this.clearConnectTimer();
      this.lastPongAt = Date.now();
      this.awaitingPong = false;
      this.callbacks.onQuality('good');
      this.startHeartbeat();
      this.callbacks.onConnected(this.hasJoinedOnce);
      this.hasJoinedOnce = true;
    };

    dc.onmessage = (event) => {
      if (this.destroyed || this.dc !== dc) return;
      let msg: HostToClientMessage;
      try {
        msg = JSON.parse(String(event.data)) as HostToClientMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'PONG') {
        const rtt = Date.now() - msg.sentAt;
        this.lastPongAt = Date.now();
        this.awaitingPong = false;
        this.callbacks.onQuality(rtt > 700 ? 'weak' : 'good');
        return;
      }

      this.callbacks.onMessage(msg);
    };

    dc.onclose = () => {
      if (this.destroyed || this.dc !== dc) return;
      this.stopHeartbeat();
      this.clearConnectTimer();
      if (this.hasJoinedOnce) {
        this.callbacks.onQuality('reconnecting');
      } else if (!this.failedOnce) {
        this.fail(LAN_CONNECT_ERROR_MESSAGE, 'lan-closed');
      }
    };

    dc.onerror = () => {
      if (this.destroyed || this.dc !== dc) return;
      if (!this.hasJoinedOnce && !this.failedOnce) {
        this.fail(LAN_CONNECT_ERROR_MESSAGE, 'lan-failed');
      }
    };
  }

  private fail(message: string, refCode: string): void {
    if (this.destroyed || this.failedOnce) return;
    this.failedOnce = true;
    this.clearConnectTimer();
    this.stopHeartbeat();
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

    try {
      if (this.dc && this.dc.readyState === 'open') {
        this.dc.send(JSON.stringify(outgoing));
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
      if (this.destroyed || !this.dc || this.dc.readyState !== 'open') return;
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

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private cleanupConnection(): void {
    this.stopHeartbeat();
    this.clearConnectTimer();
    if (this.dc) {
      try {
        this.dc.onopen = null;
        this.dc.onmessage = null;
        this.dc.onclose = null;
        this.dc.onerror = null;
        this.dc.close();
      } catch {
        // Ignore
      }
      this.dc = null;
    }
    if (this.pc) {
      try {
        this.pc.oniceconnectionstatechange = null;
        this.pc.onconnectionstatechange = null;
        this.pc.ondatachannel = null;
        this.pc.close();
      } catch {
        // Ignore
      }
      this.pc = null;
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cleanupConnection();
  }
}
