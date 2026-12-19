import type { GameMode, WeaponId } from '../types';

export interface WeaponSpec {
  id: WeaponId;
  label: string;
  damage: number;
  magSize: number;
  reloadMs: number;
  cooldownMs: number;
  autoFire: boolean;
  reticlePortraitPx: number;
  reticleLandscapePx: number;
}

export const SELECTABLE_WEAPONS: WeaponId[] = ['pistol', 'smg', 'shotgun'];

export const WEAPONS: Record<WeaponId, WeaponSpec> = {
  pistol: {
    id: 'pistol',
    label: 'Pistol',
    damage: 5,
    magSize: 20,
    reloadMs: 800,
    cooldownMs: 95,
    autoFire: false,
    reticlePortraitPx: 88,
    reticleLandscapePx: 72,
  },
  smg: {
    id: 'smg',
    label: 'SMG',
    damage: 3,
    magSize: 30,
    reloadMs: 1000,
    cooldownMs: 80,
    autoFire: true,
    reticlePortraitPx: 96,
    reticleLandscapePx: 78,
  },
  shotgun: {
    id: 'shotgun',
    label: 'Shotgun',
    damage: 15,
    magSize: 6,
    reloadMs: 1300,
    cooldownMs: 420,
    autoFire: false,
    reticlePortraitPx: 116,
    reticleLandscapePx: 92,
  },
  sniper: {
    id: 'sniper',
    label: 'Sniper',
    damage: 100,
    magSize: 1,
    reloadMs: 1500,
    cooldownMs: 480,
    autoFire: false,
    reticlePortraitPx: 64,
    reticleLandscapePx: 56,
  },
};

export function getEffectiveWeapon(
  selected: WeaponId | undefined,
  mode: GameMode | undefined
): WeaponId {
  if (mode === 'sniper') return 'sniper';
  if (selected && selected in WEAPONS && selected !== 'sniper') return selected;
  return 'pistol';
}

export function getWeaponSpec(
  selected: WeaponId | undefined,
  mode: GameMode | undefined
): WeaponSpec {
  return WEAPONS[getEffectiveWeapon(selected, mode)];
}
