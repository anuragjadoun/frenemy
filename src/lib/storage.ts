import {
  AdvancedNetworkConfig,
  DEFAULT_LOCAL_SETTINGS,
  DEFAULT_NETWORK_CONFIG,
  HSV,
  LocalSettings,
} from '../types';

const KEYS = {
  nickname: 'aim_nickname_v1',
  playerId: 'aim_player_id_v1',
  localSettings: 'aim_settings_v1',
  networkConfig: 'aim_network_v1',
  lastColor: 'aim_last_shirt_color_v1',
  activeRoom: 'aim_active_room_v1',
} as const;

function safeGet(storage: Storage | null, key: string): string | null {
  try {
    return storage ? storage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSet(storage: Storage | null, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Ignore storage quota or private browsing restrictions
  }
}

function safeRemove(storage: Storage | null, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Ignore
  }
}

function getLocalStorage(): Storage | null {
  return typeof window !== 'undefined' ? window.localStorage : null;
}

function getSessionStorage(): Storage | null {
  return typeof window !== 'undefined' ? window.sessionStorage : null;
}

function generateId(prefix: string): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}-${randomPart}`;
}

export function getOrCreatePlayerId(): string {
  // Prefer sessionStorage so two browser tabs on one device act as distinct players,
  // while surviving page refreshes and brief app switches on mobile.
  const session = getSessionStorage();
  const existing = safeGet(session, KEYS.playerId);
  if (existing) return existing;

  const created = generateId('p');
  safeSet(session, KEYS.playerId, created);
  // Mirror to localStorage only as fallback record
  safeSet(getLocalStorage(), KEYS.playerId, created);
  return created;
}

export function loadNickname(): string {
  return safeGet(getLocalStorage(), KEYS.nickname) ?? '';
}

export function saveNickname(nickname: string): void {
  safeSet(getLocalStorage(), KEYS.nickname, nickname.trim().slice(0, 18));
}

export function loadLocalSettings(): LocalSettings {
  const storage = getLocalStorage();
  const migrated = safeGet(storage, 'frenemy_dmg_v2_migrated');
  const raw = safeGet(storage, KEYS.localSettings);
  if (!raw) {
    if (!migrated) safeSet(storage, 'frenemy_dmg_v2_migrated', '1');
    return { ...DEFAULT_LOCAL_SETTINGS };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<LocalSettings>;
    const defaultDamage =
      typeof parsed.defaultDamage === 'number' && parsed.defaultDamage >= 5
        ? parsed.defaultDamage
        : DEFAULT_LOCAL_SETTINGS.defaultDamage;
    const loaded: LocalSettings = {
      muted: Boolean(parsed.muted),
      leftHanded: Boolean(parsed.leftHanded),
      hitFxEnabled:
        typeof parsed.hitFxEnabled === 'boolean'
          ? parsed.hitFxEnabled
          : DEFAULT_LOCAL_SETTINGS.hitFxEnabled,
      defaultMaxHp:
        typeof parsed.defaultMaxHp === 'number' && parsed.defaultMaxHp >= 25
          ? parsed.defaultMaxHp
          : DEFAULT_LOCAL_SETTINGS.defaultMaxHp,
      defaultDamage,
      defaultDurationSec:
        parsed.defaultDurationSec === 0 ||
        parsed.defaultDurationSec === 60 ||
        parsed.defaultDurationSec === 180 ||
        parsed.defaultDurationSec === 300
          ? parsed.defaultDurationSec
          : DEFAULT_LOCAL_SETTINGS.defaultDurationSec,
    };
    if (!migrated) {
      loaded.defaultDamage = 5;
      safeSet(storage, KEYS.localSettings, JSON.stringify(loaded));
      safeSet(storage, 'frenemy_dmg_v2_migrated', '1');
    }
    return loaded;
  } catch {
    if (!migrated) safeSet(storage, 'frenemy_dmg_v2_migrated', '1');
    return { ...DEFAULT_LOCAL_SETTINGS };
  }
}

export function saveLocalSettings(settings: LocalSettings): void {
  safeSet(getLocalStorage(), KEYS.localSettings, JSON.stringify(settings));
}

export function loadNetworkConfig(): AdvancedNetworkConfig {
  const raw = safeGet(getLocalStorage(), KEYS.networkConfig);
  if (!raw) return { ...DEFAULT_NETWORK_CONFIG };
  try {
    const parsed = JSON.parse(raw) as Partial<AdvancedNetworkConfig>;
    return {
      relayUrl: typeof parsed.relayUrl === 'string' ? parsed.relayUrl.trim() : '',
      relayUsername:
        typeof parsed.relayUsername === 'string' ? parsed.relayUsername.trim() : '',
      relayPassword:
        typeof parsed.relayPassword === 'string' ? parsed.relayPassword : '',
      peerHost: typeof parsed.peerHost === 'string' ? parsed.peerHost.trim() : '',
      peerPort: typeof parsed.peerPort === 'string' ? parsed.peerPort.trim() : '',
      peerPath: typeof parsed.peerPath === 'string' ? parsed.peerPath.trim() : '',
      peerSecure: typeof parsed.peerSecure === 'boolean' ? parsed.peerSecure : true,
    };
  } catch {
    return { ...DEFAULT_NETWORK_CONFIG };
  }
}

export function saveNetworkConfig(config: AdvancedNetworkConfig): void {
  safeSet(getLocalStorage(), KEYS.networkConfig, JSON.stringify(config));
}

export function resetNetworkConfig(): AdvancedNetworkConfig {
  safeRemove(getLocalStorage(), KEYS.networkConfig);
  return { ...DEFAULT_NETWORK_CONFIG };
}

export function loadLastShirtColor(): { colorHex: string; hsv: HSV } | null {
  const raw = safeGet(getLocalStorage(), KEYS.lastColor);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { colorHex?: string; hsv?: HSV };
    if (
      typeof parsed.colorHex === 'string' &&
      parsed.hsv &&
      typeof parsed.hsv.h === 'number' &&
      typeof parsed.hsv.s === 'number' &&
      typeof parsed.hsv.v === 'number'
    ) {
      return { colorHex: parsed.colorHex, hsv: parsed.hsv };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveLastShirtColor(colorHex: string, hsv: HSV): void {
  safeSet(getLocalStorage(), KEYS.lastColor, JSON.stringify({ colorHex, hsv }));
}

export function saveActiveRoom(roomCode: string | null): void {
  if (roomCode) {
    safeSet(getSessionStorage(), KEYS.activeRoom, roomCode.toUpperCase());
  } else {
    safeRemove(getSessionStorage(), KEYS.activeRoom);
  }
}

export function loadActiveRoom(): string | null {
  return safeGet(getSessionStorage(), KEYS.activeRoom);
}
