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
  readonly diag?: string;
  constructor(message: string, refCode: string, diag?: string) {
    super(message);
    this.name = 'LanPairingError';
    this.refCode = refCode;
    this.diag = diag;
  }
}

export const MAX_HIT_SNAPSHOT_BYTES = 18 * 1024;
export const LAN_CONNECT_ERROR_MESSAGE =
  "Couldn't connect on Wi-Fi — make sure all phones are on the exact same Wi-Fi and router allows device-to-device connections.";

// Zero-key public STUN servers alongside local Wi-Fi host candidates.
// WebRTC prioritizes direct LAN `typ host` candidates first and still works offline.
const ICE_SERVERS: RTCIceServer[] = [
  {
    urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'],
  },
];

const LAN_CHANNEL_LABEL = 'frenemy-lan';
const CAMERA_PERM_TIMEOUT_MS = 400;
const CAMERA_PROBE_TIMEOUT_MS = 1500;
const ICE_AFTER_HOST_IPV4_MS = 1200;
const ICE_GATHER_HARD_CAP_MS = 3500;
const FRIEND_QR_WAIT_TIMEOUT_MS = 90_000;
const HOST_CONNECT_TIMEOUT_MS = 20_000;
const PENDING_OFFER_TTL_MS = 5 * 60 * 1000;
const HEARTBEAT_INTERVAL_MS = 3000;
const JOIN_RETRY_INTERVAL_MS = 700;
const JOIN_MAX_ATTEMPTS = 8;

export function clampHitSnapshot(snapshotDataUrl?: string): string | undefined {
  if (!snapshotDataUrl) return undefined;
  return snapshotDataUrl.length <= MAX_HIT_SNAPSHOT_BYTES
    ? snapshotDataUrl
    : undefined;
}

// ---------------------------------------------------------------------------
// Module-Level Peer Map (Survives React Re-renders, StrictMode & View Switches)
// ---------------------------------------------------------------------------

interface ManagedHostOffer {
  pc: RTCPeerConnection;
  dc: RTCDataChannel;
  createdAt: number;
  offerSdp: string;
  answerSdp: string;
  paired: boolean;
}

const pendingHostOffers = new Map<string, ManagedHostOffer>();

function safeCloseManaged(entry: ManagedHostOffer): void {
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
    entry.pc.oniceconnectionstatechange = null;
    entry.pc.onconnectionstatechange = null;
    entry.pc.close();
  } catch {
    // Ignore
  }
}

function pruneStalePendingOffers(): void {
  const now = Date.now();
  for (const [pairId, entry] of pendingHostOffers.entries()) {
    if (!entry.paired && now - entry.createdAt > PENDING_OFFER_TTL_MS) {
      pendingHostOffers.delete(pairId);
      safeCloseManaged(entry);
    }
  }
}

// ---------------------------------------------------------------------------
// Room Code & Pair ID Helpers
// ---------------------------------------------------------------------------

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomShortCode(length: number): string {
  let code = '';
  const values =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? crypto.getRandomValues(new Uint8Array(length))
      : null;

  for (let i = 0; i < length; i++) {
    const idx = values
      ? values[i] % ROOM_ALPHABET.length
      : Math.floor(Math.random() * ROOM_ALPHABET.length);
    code += ROOM_ALPHABET[idx];
  }
  return code;
}

export function generateRoomCode(): string {
  return randomShortCode(4);
}

function generatePairId(): string {
  for (let attempt = 0; attempt < 16; attempt++) {
    const candidate = randomShortCode(4);
    if (!pendingHostOffers.has(candidate)) {
      return candidate;
    }
  }
  return randomShortCode(4);
}

export function sanitizeRoomCode(input: string): string {
  return input
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase()
    .slice(0, 4);
}

// ---------------------------------------------------------------------------
// Truthful `typ host` vs `typ srflx` SDP Diagnostics Helpers
// ---------------------------------------------------------------------------

function isNonLoopbackIpv4(addr: string): boolean {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(addr)) return false;
  return !addr.startsWith('127.') && addr !== '0.0.0.0';
}

function countCandidateLines(sdp: string): number {
  if (!sdp) return 0;
  let count = 0;
  const lines = sdp.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('a=candidate:')) {
      count += 1;
    }
  }
  return count;
}

function isHostIpv4CandidateLine(candidateLine: string): boolean {
  const normalized = candidateLine.trim().replace(/^candidate:/, '');
  const parts = normalized.replace(/^a=candidate:/, '').split(/\s+/);
  const addr = parts[4];
  const typIdx = parts.indexOf('typ');
  const typ = typIdx >= 0 ? parts[typIdx + 1] : '';
  return typ === 'host' && Boolean(addr) && isNonLoopbackIpv4(addr);
}

function hasHostIpv4InSdp(sdp: string): boolean {
  if (!sdp) return false;
  const lines = sdp.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('a=candidate:') && isHostIpv4CandidateLine(line)) {
      return true;
    }
  }
  return false;
}

export function describeSdpCandidates(sdp: string): string {
  if (!sdp) return 'host:none';
  let hostIpv4: string | null = null;
  let hasHostMdns = false;
  let hasHostIpv6 = false;
  let hasSrflx = false;

  const lines = sdp.split(/\r?\n/);
  for (const line of lines) {
    if (!line.startsWith('a=candidate:')) continue;
    const parts = line.trim().split(/\s+/);
    const addr = parts[4];
    const typIdx = parts.indexOf('typ');
    const typ = typIdx >= 0 ? parts[typIdx + 1] : '';

    if (typ === 'srflx') {
      hasSrflx = true;
      continue;
    }

    if (typ === 'host' && addr) {
      if (isNonLoopbackIpv4(addr)) {
        if (!hostIpv4) hostIpv4 = addr;
      } else if (addr.toLowerCase().endsWith('.local')) {
        hasHostMdns = true;
      } else if (addr.includes(':') && addr !== '::1' && addr !== '::') {
        hasHostIpv6 = true;
      }
    }
  }

  let base = 'host:none';
  if (hostIpv4) {
    base = `host:${hostIpv4}`;
  } else if (hasHostMdns) {
    base = 'host:mdns';
  } else if (hasHostIpv6) {
    base = 'host:ipv6';
  }

  return hasSrflx ? `${base}+srflx` : base;
}

export interface LanDiagParams {
  role: 'host' | 'friend';
  localSdp?: string;
  remoteSdp?: string;
  pc?: RTCPeerConnection | null;
  dc?: RTCDataChannel | null;
  err?: string;
}

export function formatLanDiag(params: LanDiagParams): string {
  const localDesc = describeSdpCandidates(params.localSdp ?? '');
  const remoteDesc = describeSdpCandidates(params.remoteSdp ?? '');
  const ice = params.pc?.iceConnectionState ?? 'none';
  const sig = params.pc?.signalingState ?? 'none';
  const dcState = params.dc?.readyState ?? 'none';
  const parts = [
    params.role,
    `L:${localDesc}`,
    `R:${remoteDesc}`,
    `ice:${ice}`,
    `sig:${sig}`,
    `dc:${dcState}`,
  ];
  if (params.err) {
    parts.push(params.err);
  }
  return `Diag: ${parts.join(' | ')}`;
}

export function withLanDiag(message: string, diag: string): string {
  return `${message}\n${diag}`;
}

export function splitLanErrorAndDiag(raw: string | null | undefined): {
  message: string;
  diag: string | null;
} {
  if (!raw) {
    return { message: LAN_CONNECT_ERROR_MESSAGE, diag: null };
  }
  const idx = raw.indexOf('\nDiag: ');
  if (idx === -1) {
    return { message: raw, diag: null };
  }
  return {
    message: raw.slice(0, idx).trim(),
    diag: raw.slice(idx + 1).trim(),
  };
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
// Camera Permission Unlock & Non-Trickle ICE Gathering
// ---------------------------------------------------------------------------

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

export async function queryCameraPermissionState(): Promise<
  'granted' | 'denied' | 'prompt' | 'unknown'
> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.permissions ||
    typeof navigator.permissions.query !== 'function'
  ) {
    return 'unknown';
  }

  let timer: number | undefined;
  try {
    const state = await Promise.race([
      navigator.permissions
        .query({ name: 'camera' as PermissionName })
        .then((status) => status.state)
        .catch(() => 'unknown' as const),
      new Promise<'unknown'>((resolve) => {
        timer = window.setTimeout(() => resolve('unknown'), CAMERA_PERM_TIMEOUT_MS);
      }),
    ]);
    return state;
  } catch {
    return 'unknown';
  } finally {
    if (timer !== undefined) window.clearTimeout(timer);
  }
}

/**
 * Explicit user-gesture camera unlock: requests camera access briefly and
 * immediately releases all tracks so Chrome exposes private IPv4 host candidates.
 */
export async function requestCameraUnlock(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return false;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
      audio: false,
    });
    stopStreamTracks(stream);
    return true;
  } catch {
    return false;
  }
}

export async function unlockLocalIpForLan(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return;
  }

  const state = await queryCameraPermissionState();
  if (state === 'granted' || state === 'denied') {
    return;
  }

  let timeoutId: number | undefined;
  try {
    const probePromise = navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      })
      .then((stream) => {
        stopStreamTracks(stream);
      })
      .catch(() => {
        // Ignore denied/busy camera probe and continue creating offer/answer
      });

    await Promise.race([
      probePromise,
      new Promise<void>((resolve) => {
        timeoutId = window.setTimeout(resolve, CAMERA_PROBE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    // Continue straight to WebRTC even if probe throws
  } finally {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId);
  }
}

function createLanPeerConnection(): RTCPeerConnection {
  return new RTCPeerConnection({
    iceServers: ICE_SERVERS,
    iceCandidatePoolSize: 0,
  });
}

function waitForIceGatheringComplete(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let settled = false;
    let afterHostIpv4Timer: number | undefined;

    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(hardCapTimer);
      if (afterHostIpv4Timer !== undefined) {
        window.clearTimeout(afterHostIpv4Timer);
      }
      pc.removeEventListener('icegatheringstatechange', onStateChange);
      pc.removeEventListener('icecandidate', onCandidate);
      resolve();
    };

    const scheduleAfterHostIpv4 = () => {
      if (afterHostIpv4Timer !== undefined || settled) return;
      afterHostIpv4Timer = window.setTimeout(finish, ICE_AFTER_HOST_IPV4_MS);
    };

    const onStateChange = () => {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };

    const onCandidate = (event: RTCPeerConnectionIceEvent) => {
      if (event.candidate === null) {
        finish();
        return;
      }
      if (
        event.candidate.candidate &&
        isHostIpv4CandidateLine(event.candidate.candidate)
      ) {
        scheduleAfterHostIpv4();
      }
    };

    const hardCapTimer = window.setTimeout(finish, ICE_GATHER_HARD_CAP_MS);
    pc.addEventListener('icegatheringstatechange', onStateChange);
    pc.addEventListener('icecandidate', onCandidate);

    if (hasHostIpv4InSdp(pc.localDescription?.sdp ?? '')) {
      scheduleAfterHostIpv4();
    }
  });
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
  managed: ManagedHostOffer;
  handle: HostPeerHandle;
  connectTimer: number | null;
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

  private peers = new Map<string, HostLanEntry>(); // pairId -> entry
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
    pruneStalePendingOffers();
    this.callbacks.onReady(this.roomCode, 'direct');
  }

  getActivePeerCount(): number {
    let count = 0;
    for (const entry of this.peers.values()) {
      if (entry.managed.dc.readyState === 'open') count += 1;
    }
    return count;
  }

  async createLanOffer(): Promise<{ pairId: string; code: string }> {
    pruneStalePendingOffers();

    if (this.destroyed) {
      throw new LanPairingError('Room closed.', 'room-closed');
    }

    if (this.playerToPair.size >= MAX_PLAYERS - 1) {
      throw new LanPairingError(
        `Room is full (max ${MAX_PLAYERS} players).`,
        'room-full'
      );
    }

    const pairId = generatePairId();
    const pc = createLanPeerConnection();
    // Host MUST create DataChannel (negotiated: false) BEFORE createOffer()
    const dc = pc.createDataChannel(LAN_CHANNEL_LABEL, { ordered: true });

    const managed: ManagedHostOffer = {
      pc,
      dc,
      createdAt: Date.now(),
      offerSdp: '',
      answerSdp: '',
      paired: false,
    };

    const handle: HostPeerHandle = {
      id: pairId,
      send: (msg) => this.sendViaEntry(entry, msg),
      close: () => this.closeEntry(pairId, true),
    };

    const entry: HostLanEntry = {
      pairId,
      managed,
      handle,
      connectTimer: null,
    };

    this.peers.set(pairId, entry);
    pendingHostOffers.set(pairId, managed);
    this.attachHostListeners(entry);

    let offer: RTCSessionDescriptionInit;
    try {
      offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGatheringComplete(pc);
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'offer-failed';
      const diag = formatLanDiag({
        role: 'host',
        localSdp: pc.localDescription?.sdp ?? '',
        pc,
        dc,
        err: errName,
      });
      this.closeEntry(pairId, false);
      throw new LanPairingError(
        withLanDiag('Could not prepare Wi-Fi connection. Tap Retry QR.', diag),
        'offer-timeout',
        diag
      );
    }

    if (this.destroyed || !pendingHostOffers.has(pairId)) {
      const diag = formatLanDiag({
        role: 'host',
        localSdp: pc.localDescription?.sdp ?? '',
        pc,
        dc,
        err: 'cancelled',
      });
      throw new LanPairingError('Pairing cancelled.', 'offer-timeout', diag);
    }

    const localSdp = pc.localDescription?.sdp ?? '';
    managed.offerSdp = localSdp;

    if (countCandidateLines(localSdp) === 0) {
      const diag = formatLanDiag({
        role: 'host',
        localSdp,
        pc,
        dc,
        err: 'no-host-ip',
      });
      this.closeEntry(pairId, false);
      throw new LanPairingError(
        withLanDiag(
          'No local Wi-Fi address found. Check Wi-Fi and camera permission, then tap Retry QR.',
          diag
        ),
        'no-host-ip',
        diag
      );
    }

    let code = '';
    try {
      code = await encodeLanCode('offer', pairId, localSdp);
    } catch {
      const diag = formatLanDiag({
        role: 'host',
        localSdp,
        pc,
        dc,
        err: 'encode-fail',
      });
      this.closeEntry(pairId, false);
      throw new LanPairingError(
        withLanDiag('Could not encode Wi-Fi pairing code. Tap Retry QR.', diag),
        'encode-fail',
        diag
      );
    }

    if (!code || code.trim().length < 20) {
      const diag = formatLanDiag({
        role: 'host',
        localSdp,
        pc,
        dc,
        err: 'encode-fail',
      });
      this.closeEntry(pairId, false);
      throw new LanPairingError(
        withLanDiag('Could not encode Wi-Fi pairing code. Tap Retry QR.', diag),
        'encode-fail',
        diag
      );
    }

    return { pairId, code };
  }

  async acceptLanAnswer(
    _requestedPairId: string,
    answerCode: string
  ): Promise<{ ok: true; pairId: string } | { ok: false; error: string }> {
    pruneStalePendingOffers();

    if (this.destroyed) {
      const diag = formatLanDiag({
        role: 'host',
        err: 'room-closed',
      });
      return { ok: false, error: withLanDiag('Room closed.', diag) };
    }

    const decoded = await decodeLanCode(answerCode);
    if (!decoded || decoded.type !== 'answer') {
      const diag = formatLanDiag({
        role: 'host',
        err: 'invalid-answer-qr',
      });
      return {
        ok: false,
        error: withLanDiag(
          "That doesn't look like a valid Friend reply QR (FA1:).",
          diag
        ),
      };
    }

    // Strict lookup in the module-level Map by the exact decoded 4-char pairId
    const managed = pendingHostOffers.get(decoded.pairId);
    const entry = this.peers.get(decoded.pairId);
    if (!managed || !entry) {
      const diag = formatLanDiag({
        role: 'host',
        remoteSdp: decoded.sdp,
        err: 'pair-mismatch',
      });
      return {
        ok: false,
        error: withLanDiag(
          'Old QR scanned — generate a fresh QR and try again.',
          diag
        ),
      };
    }

    // Duplicate-scan guard: never throw InvalidStateError if Answer was already applied
    if (managed.pc.signalingState !== 'have-local-offer') {
      if (managed.dc.readyState === 'open') {
        this.markEntryPaired(entry);
      }
      return { ok: true, pairId: decoded.pairId };
    }

    managed.answerSdp = decoded.sdp;

    try {
      await managed.pc.setRemoteDescription({
        type: 'answer',
        sdp: decoded.sdp,
      });
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'set-remote-answer-fail';
      const diag = formatLanDiag({
        role: 'host',
        localSdp: managed.offerSdp,
        remoteSdp: decoded.sdp,
        pc: managed.pc,
        dc: managed.dc,
        err: errName,
      });
      return {
        ok: false,
        error: withLanDiag(LAN_CONNECT_ERROR_MESSAGE, diag),
      };
    }

    // If DataChannel opened immediately, finish without starting a failure timer
    if (managed.dc.readyState === 'open') {
      this.markEntryPaired(entry);
      return { ok: true, pairId: decoded.pairId };
    }

    // Start 20s watchdog ONLY inside acceptLanAnswer AFTER setRemoteDescription succeeds
    this.clearEntryTimer(entry);
    const matchedPairId = decoded.pairId;
    entry.connectTimer = window.setTimeout(() => {
      entry.connectTimer = null;
      if (this.destroyed) return;
      if (managed.dc.readyState !== 'open') {
        const diag = formatLanDiag({
          role: 'host',
          localSdp: managed.offerSdp,
          remoteSdp: managed.answerSdp,
          pc: managed.pc,
          dc: managed.dc,
          err: 'host-20s',
        });
        this.callbacks.onPairFailed?.(
          matchedPairId,
          withLanDiag(LAN_CONNECT_ERROR_MESSAGE, diag)
        );
        this.closeEntry(matchedPairId, false);
      }
    }, HOST_CONNECT_TIMEOUT_MS);

    return { ok: true, pairId: matchedPairId };
  }

  cancelPendingOffer(pairId?: string): void {
    if (pairId) {
      const entry = this.peers.get(pairId);
      if (entry && !entry.managed.paired) {
        this.closeEntry(pairId, false);
      } else {
        const managed = pendingHostOffers.get(pairId);
        if (managed && !managed.paired && managed.dc.readyState !== 'open') {
          pendingHostOffers.delete(pairId);
          safeCloseManaged(managed);
        }
      }
      return;
    }

    for (const [id, entry] of this.peers.entries()) {
      if (!entry.managed.paired) {
        this.closeEntry(id, false);
      }
    }
    for (const [id, managed] of pendingHostOffers.entries()) {
      if (!managed.paired && managed.dc.readyState !== 'open') {
        pendingHostOffers.delete(id);
        safeCloseManaged(managed);
      }
    }
  }

  private markEntryPaired(entry: HostLanEntry): void {
    if (entry.managed.paired) return;
    this.clearEntryTimer(entry);
    entry.managed.paired = true;
    this.callbacks.onPeerPaired?.(entry.pairId);
  }

  private attachHostListeners(entry: HostLanEntry): void {
    const { pairId, managed, handle } = entry;
    const { pc, dc } = managed;

    const handleOpen = () => {
      if (this.destroyed) return;
      this.markEntryPaired(entry);
    };

    dc.onopen = handleOpen;

    dc.onmessage = (event) => {
      if (this.destroyed) return;
      if (!managed.paired && dc.readyState === 'open') {
        this.markEntryPaired(entry);
      }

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
      if (!managed.paired && managed.answerSdp) {
        const diag = formatLanDiag({
          role: 'host',
          localSdp: managed.offerSdp,
          remoteSdp: managed.answerSdp,
          pc,
          dc,
          err: 'dc-closed',
        });
        this.callbacks.onPairFailed?.(
          pairId,
          withLanDiag(LAN_CONNECT_ERROR_MESSAGE, diag)
        );
      }
      this.closeEntry(pairId, managed.paired);
    };

    dc.onclose = handleDisconnect;
    dc.onerror = handleDisconnect;

    pc.oniceconnectionstatechange = () => {
      if (this.destroyed) return;
      if (dc.readyState === 'open' && !managed.paired) {
        this.markEntryPaired(entry);
        return;
      }
      const state = pc.iceConnectionState;
      if (state === 'failed' || state === 'closed') {
        this.clearEntryTimer(entry);
        if (!managed.paired && managed.answerSdp) {
          const diag = formatLanDiag({
            role: 'host',
            localSdp: managed.offerSdp,
            remoteSdp: managed.answerSdp,
            pc,
            dc,
            err: state === 'failed' ? 'ice-failed' : 'ice-closed',
          });
          this.callbacks.onPairFailed?.(
            pairId,
            withLanDiag(LAN_CONNECT_ERROR_MESSAGE, diag)
          );
        }
        this.closeEntry(pairId, managed.paired);
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed) return;
      const state = pc.connectionState;
      if (state === 'failed') {
        this.clearEntryTimer(entry);
        if (!managed.paired && managed.answerSdp) {
          const diag = formatLanDiag({
            role: 'host',
            localSdp: managed.offerSdp,
            remoteSdp: managed.answerSdp,
            pc,
            dc,
            err: 'pc-failed',
          });
          this.callbacks.onPairFailed?.(
            pairId,
            withLanDiag(LAN_CONNECT_ERROR_MESSAGE, diag)
          );
        }
        this.closeEntry(pairId, managed.paired);
        return;
      }
      if (state === 'closed') {
        this.closeEntry(pairId, managed.paired);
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
    const managed = pendingHostOffers.get(pairId);
    pendingHostOffers.delete(pairId);

    if (!entry) {
      if (managed) safeCloseManaged(managed);
      return;
    }

    this.peers.delete(pairId);
    this.clearEntryTimer(entry);

    const pid = this.pairToPlayer.get(pairId) ?? null;
    this.pairToPlayer.delete(pairId);
    if (pid && this.playerToPair.get(pid) === pairId) {
      this.playerToPair.delete(pid);
    }

    safeCloseManaged(entry.managed);

    if (notifyApp && !this.destroyed) {
      this.callbacks.onConnectionClosed(pid, pairId);
    }
  }

  private sendViaEntry(entry: HostLanEntry, message: HostToClientMessage): void {
    try {
      if (entry.managed.dc.readyState === 'open') {
        entry.managed.dc.send(JSON.stringify(message));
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
      if (entry && entry.managed.dc.readyState === 'open') {
        try {
          entry.managed.dc.send(serialized);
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
    for (const [id, managed] of pendingHostOffers.entries()) {
      pendingHostOffers.delete(id);
      safeCloseManaged(managed);
    }
    this.peers.clear();
    this.pairToPlayer.clear();
    this.playerToPair.clear();
  }
}

// ---------------------------------------------------------------------------
// Friend Client Session Manager (Patient 90s Reply QR + 700ms JOIN Retry)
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
  private localSdp = '';
  private remoteSdp = '';
  private qrWaitTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private joinRetryTimer: number | null = null;
  private joinAttempts = 0;
  private pendingJoinMsg: ClientToHostMessage | null = null;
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
      const diag = formatLanDiag({
        role: 'friend',
        err: 'invalid-offer-qr',
      });
      return {
        ok: false,
        error: withLanDiag(
          "That doesn't look like a valid Host room QR (FL1:).",
          diag
        ),
      };
    }

    this.cleanupConnection();
    this.failedOnce = false;
    this.remoteSdp = decoded.sdp;
    this.localSdp = '';

    // Camera permission is usually already granted by the QR scanner; keep bounded
    await unlockLocalIpForLan();
    if (this.destroyed) {
      return { ok: false, error: 'Session closed.' };
    }

    const pc = createLanPeerConnection();
    this.pc = pc;

    // Friend MUST attach ondatachannel immediately after creating PC & BEFORE setRemoteDescription
    pc.ondatachannel = (event) => {
      if (this.destroyed || this.pc !== pc) return;
      this.attachDataChannel(event.channel);
    };

    // IMPORTANT: On Friend, iceConnectionState enters 'checking' immediately after
    // setLocalDescription(answer) — BEFORE Host scans the Reply QR.
    // Do NOT start any short kill timer on 'checking'!
    // Fail early ONLY on explicit 'failed' or 'closed' (or after the full 90s QR wait).
    pc.oniceconnectionstatechange = () => {
      if (this.destroyed || this.pc !== pc || this.failedOnce) return;
      if (this.dc && this.dc.readyState === 'open') return;
      const state = pc.iceConnectionState;
      if (state === 'failed') {
        this.failWithDiag('ice-failed');
      } else if (state === 'closed') {
        if (this.hasJoinedOnce) {
          this.callbacks.onQuality('reconnecting');
        } else {
          this.failWithDiag('ice-closed');
        }
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.destroyed || this.pc !== pc || this.failedOnce) return;
      if (this.dc && this.dc.readyState === 'open') return;
      const state = pc.connectionState;
      if (state === 'closed' && this.hasJoinedOnce) {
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
      await waitForIceGatheringComplete(pc);

      if (this.destroyed || this.pc !== pc) {
        return { ok: false, error: 'Session closed.' };
      }

      const localSdp = pc.localDescription?.sdp ?? '';
      this.localSdp = localSdp;

      if (countCandidateLines(localSdp) === 0) {
        const diag = formatLanDiag({
          role: 'friend',
          localSdp,
          remoteSdp: decoded.sdp,
          pc,
          dc: this.dc,
          err: 'no-host-ip',
        });
        this.cleanupConnection();
        return {
          ok: false,
          error: withLanDiag(
            'No local Wi-Fi address found. Check Wi-Fi and try again.',
            diag
          ),
        };
      }

      const answerCode = await encodeLanCode('answer', decoded.pairId, localSdp);

      // Keep the Reply QR alive patiently for the full 90 seconds.
      this.clearQrWaitTimer();
      this.qrWaitTimer = window.setTimeout(() => {
        this.qrWaitTimer = null;
        if (this.destroyed || this.failedOnce || this.hasJoinedOnce) return;
        if (!this.dc || this.dc.readyState !== 'open') {
          this.failWithDiag('timer-90s');
        }
      }, FRIEND_QR_WAIT_TIMEOUT_MS);

      return { ok: true, answerCode };
    } catch (err) {
      const errName = err instanceof Error ? err.name : 'answer-create-fail';
      const diag = formatLanDiag({
        role: 'friend',
        localSdp: pc.localDescription?.sdp ?? '',
        remoteSdp: decoded.sdp,
        pc,
        dc: this.dc,
        err: errName,
      });
      this.cleanupConnection();
      return {
        ok: false,
        error: withLanDiag(LAN_CONNECT_ERROR_MESSAGE, diag),
      };
    }
  }

  private attachDataChannel(dc: RTCDataChannel): void {
    this.dc = dc;

    let opened = false;
    const handleOpen = () => {
      if (opened || this.destroyed || this.dc !== dc) return;
      opened = true;
      this.clearQrWaitTimer();
      this.lastPongAt = Date.now();
      this.awaitingPong = false;
      this.callbacks.onQuality('good');
      this.startHeartbeat();
      this.callbacks.onConnected(this.hasJoinedOnce);
      this.hasJoinedOnce = true;
    };

    dc.onopen = handleOpen;

    dc.onmessage = (event) => {
      if (this.destroyed || this.dc !== dc) return;
      let msg: HostToClientMessage;
      try {
        msg = JSON.parse(String(event.data)) as HostToClientMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'JOIN_ACCEPTED' || msg.type === 'JOIN_REJECTED') {
        this.stopJoinRetry();
      }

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
      this.stopJoinRetry();
      this.clearQrWaitTimer();
      if (this.hasJoinedOnce) {
        this.callbacks.onQuality('reconnecting');
      } else if (!this.failedOnce) {
        this.failWithDiag('dc-closed');
      }
    };

    dc.onerror = () => {
      if (this.destroyed || this.dc !== dc) return;
      if (!this.hasJoinedOnce && !this.failedOnce) {
        this.failWithDiag('dc-error');
      }
    };

    // Never miss an already-open DataChannel
    if (dc.readyState === 'open') {
      handleOpen();
    }
  }

  private failWithDiag(errCode: string): void {
    if (this.destroyed || this.failedOnce) return;
    const diag = formatLanDiag({
      role: 'friend',
      localSdp: this.localSdp,
      remoteSdp: this.remoteSdp,
      pc: this.pc,
      dc: this.dc,
      err: errCode,
    });
    this.failedOnce = true;
    this.clearQrWaitTimer();
    this.stopHeartbeat();
    this.stopJoinRetry();
    this.callbacks.onFailed(withLanDiag(LAN_CONNECT_ERROR_MESSAGE, diag), errCode);
  }

  private sendRaw(outgoing: ClientToHostMessage): boolean {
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

  send(msg: ClientToHostMessage): boolean {
    let outgoing = msg;
    if (msg.type === 'HIT_CLAIM' && msg.snapshotDataUrl) {
      const clamped = clampHitSnapshot(msg.snapshotDataUrl);
      outgoing =
        clamped === msg.snapshotDataUrl
          ? msg
          : { ...msg, snapshotDataUrl: clamped };
    }

    const sent = this.sendRaw(outgoing);

    // Resend JOIN / REJOIN every 700ms (max 8 tries total) until JOIN_ACCEPTED
    if (outgoing.type === 'JOIN' || outgoing.type === 'REJOIN') {
      this.pendingJoinMsg = outgoing;
      this.joinAttempts = 1;
      this.startJoinRetry();
    }

    return sent;
  }

  private startJoinRetry(): void {
    this.stopJoinRetry();
    this.joinRetryTimer = window.setInterval(() => {
      if (
        this.destroyed ||
        !this.pendingJoinMsg ||
        !this.dc ||
        this.dc.readyState !== 'open'
      ) {
        this.stopJoinRetry();
        return;
      }
      if (this.joinAttempts >= JOIN_MAX_ATTEMPTS) {
        this.stopJoinRetry();
        return;
      }
      this.joinAttempts += 1;
      this.sendRaw(this.pendingJoinMsg);
    }, JOIN_RETRY_INTERVAL_MS);
  }

  private stopJoinRetry(): void {
    if (this.joinRetryTimer !== null) {
      window.clearInterval(this.joinRetryTimer);
      this.joinRetryTimer = null;
    }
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
      this.sendRaw({ type: 'PING', playerId: this.playerId, sentAt: Date.now() });
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearQrWaitTimer(): void {
    if (this.qrWaitTimer !== null) {
      window.clearTimeout(this.qrWaitTimer);
      this.qrWaitTimer = null;
    }
  }

  private cleanupConnection(): void {
    this.stopHeartbeat();
    this.stopJoinRetry();
    this.clearQrWaitTimer();
    this.pendingJoinMsg = null;
    this.joinAttempts = 0;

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
