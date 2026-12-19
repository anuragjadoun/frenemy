export type ScreenId =
  | 'splash'
  | 'home'
  | 'lobby'
  | 'game'
  | 'practice'
  | 'results';

export type MatchPhase = 'lobby' | 'playing' | 'ended';

export type ConnectionQuality = 'good' | 'weak' | 'reconnecting';

export type DetectionStrictness = 'strict' | 'normal' | 'forgiving';

export type MatchDurationOption = 60 | 180 | 300 | 0; // 0 = Unlimited

export type GameMode = 'ffa' | 'teams' | 'juggernaut' | 'sniper';

export type TeamId = 'alpha' | 'beta';

export type WeaponId = 'pistol' | 'smg' | 'shotgun' | 'sniper';

export interface HSV {
  h: number; // 0..360
  s: number; // 0..1
  v: number; // 0..1
}

export interface RGB {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
}

export interface PlayerState {
  id: string;
  nickname: string;
  isHost: boolean;
  connected: boolean;
  quality: ConnectionQuality;
  ready: boolean;
  colorHex: string | null;
  hsv: HSV | null;
  hp: number;
  maxHp: number;
  alive: boolean;
  respawnAt: number | null; // epoch ms when respawning
  kills: number;
  deaths: number;
  shots: number;
  hits: number;
  lastSeenAt: number;
  team?: TeamId | null;
  isBoss?: boolean;
  weapon?: WeaponId;
  crits?: number;
  revengeKills?: number;
  lastAttackerId?: string | null;
}

export interface MatchSettings {
  maxHp: number;
  damagePerHit: number;
  durationSec: MatchDurationOption;
  respawnEnabled: boolean;
  respawnDelaySec: number;
  strictness: DetectionStrictness;
  mode?: GameMode;
  bossPlayerId?: string | null;
}

export interface HitProof {
  hitId: string;
  attackerId: string;
  attackerName: string;
  targetId: string;
  targetName: string;
  damage: number;
  newHp: number;
  timestamp: number;
  snapshotDataUrl?: string;
  disputed?: boolean;
  crit?: boolean;
  revenge?: boolean;
}

export interface RoomState {
  roomCode: string;
  phase: MatchPhase;
  settings: MatchSettings;
  players: PlayerState[];
  timeRemainingSec: number; // synced on state change + every 5s anchor
  matchStartedAt: number | null;
  lastSyncAt: number;
  lastHit: HitProof | null;
  winnerId: string | null;
  endReason?: 'time' | 'elimination' | 'host_ended';
  winningTeam?: TeamId | 'hunters' | 'boss' | null;
  alphaKills?: number;
  betaKills?: number;
}

export interface DisputeAlert {
  hitId: string;
  attackerId: string;
  attackerName: string;
  targetId: string;
  targetName: string;
  damage: number;
  snapshotDataUrl?: string;
  timestamp: number;
}

export interface LocalSettings {
  muted: boolean;
  leftHanded: boolean;
  hitFxEnabled: boolean;
  defaultMaxHp: number;
  defaultDamage: number;
  defaultDurationSec: MatchDurationOption;
}

export interface AdvancedNetworkConfig {
  relayUrl: string;
  relayUsername: string;
  relayPassword: string;
  peerHost: string;
  peerPort: string;
  peerPath: string;
  peerSecure: boolean;
}

export const DEFAULT_MATCH_SETTINGS: MatchSettings = {
  maxHp: 100,
  damagePerHit: 5,
  durationSec: 180,
  respawnEnabled: false,
  respawnDelaySec: 5,
  strictness: 'normal',
  mode: 'ffa',
  bossPlayerId: null,
};

export const DEFAULT_LOCAL_SETTINGS: LocalSettings = {
  muted: false,
  leftHanded: false,
  hitFxEnabled: true,
  defaultMaxHp: 100,
  defaultDamage: 5,
  defaultDurationSec: 180,
};

export const DEFAULT_NETWORK_CONFIG: AdvancedNetworkConfig = {
  relayUrl: '',
  relayUsername: '',
  relayPassword: '',
  peerHost: '',
  peerPort: '',
  peerPath: '',
  peerSecure: true,
};

export const MAX_PLAYERS = 12;
export const MAG_SIZE = 20;
export const RELOAD_DURATION_MS = 800;
export const FIRE_COOLDOWN_MS = 95;

// ---------------------------------------------------------------------------
// Strict Client -> Host Message Protocol
// ---------------------------------------------------------------------------

export interface MsgJoin {
  type: 'JOIN';
  playerId: string;
  nickname: string;
  colorHex: string | null;
  hsv: HSV | null;
}

export interface MsgRejoin {
  type: 'REJOIN';
  playerId: string;
  nickname: string;
}

export interface MsgUpdatePlayer {
  type: 'UPDATE_PLAYER';
  playerId: string;
  ready?: boolean;
  nickname?: string;
  colorHex?: string | null;
  hsv?: HSV | null;
  team?: TeamId | null;
  weapon?: WeaponId;
}

export interface MsgHitClaim {
  type: 'HIT_CLAIM';
  playerId: string;
  targetId: string;
  timestamp: number;
  shotId?: string;
  snapshotDataUrl?: string;
  weapon?: WeaponId;
  crit?: boolean;
}

export interface MsgShotFired {
  type: 'SHOT_FIRED';
  playerId: string;
}

export interface MsgDisputeHit {
  type: 'DISPUTE_HIT';
  playerId: string;
  hitId: string;
}

export interface MsgLeave {
  type: 'LEAVE';
  playerId: string;
}

export interface MsgPing {
  type: 'PING';
  playerId: string;
  sentAt: number;
}

export type ClientToHostMessage =
  | MsgJoin
  | MsgRejoin
  | MsgUpdatePlayer
  | MsgHitClaim
  | MsgShotFired
  | MsgDisputeHit
  | MsgLeave
  | MsgPing;

// ---------------------------------------------------------------------------
// Strict Host -> Client(s) Message Protocol
// ---------------------------------------------------------------------------

export interface MsgJoinAccepted {
  type: 'JOIN_ACCEPTED';
  playerId: string;
  state: RoomState;
  rejoined: boolean;
}

export interface MsgJoinRejected {
  type: 'JOIN_REJECTED';
  reason: 'room_full' | 'match_in_progress' | 'invalid_request';
  message: string;
}

export interface MsgStateSync {
  type: 'STATE_SYNC';
  state: RoomState;
}

export interface MsgHitConfirmed {
  type: 'HIT_CONFIRMED';
  hit: HitProof;
  state: RoomState;
}

export interface MsgHitUndone {
  type: 'HIT_UNDONE';
  hitId: string;
  state: RoomState;
}

export interface MsgMatchStart {
  type: 'MATCH_START';
  state: RoomState;
}

export interface MsgMatchEnd {
  type: 'MATCH_END';
  state: RoomState;
}

export interface MsgHostClosing {
  type: 'HOST_CLOSING';
  message: string;
}

export interface MsgPong {
  type: 'PONG';
  sentAt: number;
  serverTime: number;
}

export type HostToClientMessage =
  | MsgJoinAccepted
  | MsgJoinRejected
  | MsgStateSync
  | MsgHitConfirmed
  | MsgHitUndone
  | MsgMatchStart
  | MsgMatchEnd
  | MsgHostClosing
  | MsgPong;

// ---------------------------------------------------------------------------
// Ultra-Compact Active Combat Delta Packets (<= ~120 bytes over MQTT QoS 0)
// ---------------------------------------------------------------------------

export interface DeltaHitPacket {
  t: 'h';
  s: string; // shotId / hitId
  f: string; // attackerId
  v: string; // targetId
  d: number; // damage dealt
  c: 0 | 1; // crit / headshot
  rv: 0 | 1; // revenge bonus
  hp: number; // target newHp
  ko: 0 | 1; // knocked out
}

export interface DeltaTimerPacket {
  t: 'tm';
  rem: number; // seconds left
}

export type DeltaPacket = DeltaHitPacket | DeltaTimerPacket;
