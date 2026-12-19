// Pre-baked OfflineAudioContext stereo Web Audio engine — <5ms trigger latency, peak-normalized loudness.

import type { WeaponId } from '../types';

const GUNSHOT_VARIANTS = 4;
const PEAK_TARGET = 0.96;

function normalizeBuffer(buffer: AudioBuffer, targetPeak = PEAK_TARGET): AudioBuffer {
  let maxAbs = 0;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const a = Math.abs(data[i]);
      if (a > maxAbs) maxAbs = a;
    }
  }
  if (maxAbs < 1e-6) return buffer;
  const gain = targetPeak / maxAbs;
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      const v = data[i] * gain;
      // Gentle final safety clamp to avoid DAC harshness
      data[i] = v > 0.985 ? 0.985 : v < -0.985 ? -0.985 : v;
    }
  }
  return buffer;
}

function makeAsymmetricDriveCurve(
  posDrive = 4.6,
  negDrive = 3.2,
  samples = 1024
): Float32Array<ArrayBuffer> {
  const ab = new ArrayBuffer(samples * Float32Array.BYTES_PER_ELEMENT);
  const curve = new Float32Array(ab);
  const posNorm = Math.tanh(posDrive);
  const negNorm = Math.tanh(negDrive);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = x >= 0 ? Math.tanh(x * posDrive) / posNorm : Math.tanh(x * negDrive) / negNorm;
  }
  return curve;
}

function fillWhiteNoise(ctx: BaseAudioContext, durationSec: number): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      d[i] = Math.random() * 2 - 1;
    }
  }
  return buf;
}

function fillPinkNoise(ctx: BaseAudioContext, durationSec: number): AudioBuffer {
  const len = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let b0 = 0,
      b1 = 0,
      b2 = 0,
      b3 = 0,
      b4 = 0,
      b5 = 0,
      b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.18;
      b6 = w * 0.115926;
    }
  }
  return buf;
}

function createDarkWarehouseIR(
  ctx: BaseAudioContext,
  durationSec = 0.84,
  variant = 0
): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.floor(sr * durationSec);
  const ir = ctx.createBuffer(2, len, sr);
  const earlyA = Math.floor(sr * (0.055 + variant * 0.008));
  const earlyB = Math.floor(sr * (0.118 + variant * 0.012));
  const earlyC = Math.floor(sr * (0.205 + variant * 0.015));

  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    const chOffset = ch === 0 ? 0 : Math.floor(sr * 0.014);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const env = Math.pow(1 - t, 2.35);
      let spike = 0;
      if (i >= earlyA + chOffset && i < earlyA + chOffset + Math.floor(sr * 0.014)) spike += 0.65;
      if (i >= earlyB + chOffset && i < earlyB + chOffset + Math.floor(sr * 0.018)) spike += 0.42;
      if (i >= earlyC + chOffset && i < earlyC + chOffset + Math.floor(sr * 0.022)) spike += 0.25;
      const raw = (Math.random() * 2 - 1) * (env * 0.92 + spike * env);
      // Dark eerie low-mid courtyard coloring
      lp += 0.2 * (raw - lp);
      d[i] = lp;
    }
  }
  return ir;
}

function createAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    return new AudioCtx({ latencyHint: 'interactive' });
  } catch {
    try {
      return new AudioCtx();
    } catch {
      return null;
    }
  }
}

function createOfflineContext(sampleRate: number, durationSec: number): OfflineAudioContext | null {
  const OfflineCtx =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext;
  if (!OfflineCtx) return null;
  try {
    return new OfflineCtx(2, Math.max(1, Math.ceil(sampleRate * durationSec)), sampleRate);
  } catch {
    return null;
  }
}

class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private shotBuffers: AudioBuffer[] = [];
  private smgBuffers: AudioBuffer[] = [];
  private shotgunBuffers: AudioBuffer[] = [];
  private sniperBuffers: AudioBuffer[] = [];
  private fallbackShotBuffer: AudioBuffer | null = null;
  private hitBuffer: AudioBuffer | null = null;
  private critBuffer: AudioBuffer | null = null;
  private missBuffer: AudioBuffer | null = null;
  private emptyBuffer: AudioBuffer | null = null;
  private reloadBuffer: AudioBuffer | null = null;
  private shotgunReloadBuffer: AudioBuffer | null = null;
  private damageBuffer: AudioBuffer | null = null;
  private eliminatedBuffer: AudioBuffer | null = null;
  private lockBuffer: AudioBuffer | null = null;
  private victoryBuffer: AudioBuffer | null = null;
  private lastShotAtMs = 0;
  private baking = false;
  private baked = false;
  private visListenerBound = false;
  private muted = false;

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx && this.ctx.state !== 'closed') {
      try {
        this.masterGain.gain.setValueAtTime(muted ? 0 : 1.0, this.ctx.currentTime);
      } catch {
        // Ignore
      }
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  private bindVisibilityResume(): void {
    if (this.visListenerBound || typeof document === 'undefined') return;
    this.visListenerBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
    });
  }

  unlock(): void {
    if (typeof window === 'undefined') return;
    this.bindVisibilityResume();
    try {
      if (!this.ctx || this.ctx.state === 'closed') {
        this.ctx = createAudioContext();
        if (!this.ctx) return;
        this.masterGain = this.ctx.createGain();
        this.masterGain.gain.setValueAtTime(this.muted ? 0 : 1.0, this.ctx.currentTime);
        this.masterGain.connect(this.ctx.destination);
        this.buildInstantFallbackShot(this.ctx);
      }

      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }

      if (!this.baked && !this.baking) {
        void this.bakeAllBuffers(this.ctx.sampleRate);
      }
    } catch {
      // Audio unavailable
    }
  }

  /**
   * Synchronous tiny safety buffer so even a tap within the very first few milliseconds
   * before OfflineAudioContext finishes baking still delivers an immediate punchy blast.
   */
  private buildInstantFallbackShot(ctx: AudioContext): void {
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * 0.28);
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        const env = Math.exp(-t * 19);
        const sub = Math.sin(2 * Math.PI * (190 * Math.exp(-t * 14) + 34) * t) * Math.exp(-t * 15);
        const crack = (Math.random() * 2 - 1) * env;
        d[i] = Math.tanh((crack * 1.8 + sub * 1.4) * 1.8);
      }
    }
    this.fallbackShotBuffer = normalizeBuffer(buf, PEAK_TARGET);
  }

  private async bakeAllBuffers(sampleRate: number): Promise<void> {
    if (this.baking || this.baked) return;
    this.baking = true;
    try {
      const [
        pistolShots,
        smgShots,
        shotgunShots,
        sniperShots,
        hit,
        crit,
        miss,
        empty,
        reload,
        shotgunReload,
        damage,
        eliminated,
        lock,
        victory,
      ] = await Promise.all([
        Promise.all(
          Array.from({ length: GUNSHOT_VARIANTS }, (_, idx) =>
            this.bakeGunshotVariant(sampleRate, idx)
          )
        ),
        Promise.all(
          Array.from({ length: 3 }, (_, idx) => this.bakeSmgVariant(sampleRate, idx))
        ),
        Promise.all(
          Array.from({ length: 2 }, (_, idx) => this.bakeShotgunVariant(sampleRate, idx))
        ),
        Promise.all(
          Array.from({ length: 2 }, (_, idx) => this.bakeSniperVariant(sampleRate, idx))
        ),
        this.bakeHit(sampleRate),
        this.bakeCrit(sampleRate),
        this.bakeMiss(sampleRate),
        this.bakeEmpty(sampleRate),
        this.bakeReload(sampleRate),
        this.bakeShotgunReload(sampleRate),
        this.bakeDamage(sampleRate),
        this.bakeEliminated(sampleRate),
        this.bakeLock(sampleRate),
        this.bakeVictory(sampleRate),
      ]);

      this.shotBuffers = pistolShots.filter((b): b is AudioBuffer => Boolean(b));
      this.smgBuffers = smgShots.filter((b): b is AudioBuffer => Boolean(b));
      this.shotgunBuffers = shotgunShots.filter((b): b is AudioBuffer => Boolean(b));
      this.sniperBuffers = sniperShots.filter((b): b is AudioBuffer => Boolean(b));
      this.hitBuffer = hit;
      this.critBuffer = crit;
      this.missBuffer = miss;
      this.emptyBuffer = empty;
      this.reloadBuffer = reload;
      this.shotgunReloadBuffer = shotgunReload;
      this.damageBuffer = damage;
      this.eliminatedBuffer = eliminated;
      this.lockBuffer = lock;
      this.victoryBuffer = victory;
      this.baked = this.shotBuffers.length > 0;
    } catch {
      // Keep fallback buffer ready
    } finally {
      this.baking = false;
    }
  }

  /**
   * 5-layer brutal, eerie, peak-normalized (0.96) stereo gunshot buffer (0.9s).
   */
  private async bakeGunshotVariant(
    sampleRate: number,
    variant: number
  ): Promise<AudioBuffer | null> {
    const duration = 0.9;
    const off = createOfflineContext(sampleRate, duration);
    if (!off) return null;

    const pitch = 0.94 + variant * 0.04; // subtle natural character per buffer
    const master = off.createDynamicsCompressor();
    master.threshold.setValueAtTime(-10, 0);
    master.knee.setValueAtTime(6, 0);
    master.ratio.setValueAtTime(10, 0);
    master.attack.setValueAtTime(0.001, 0);
    master.release.setValueAtTime(0.08, 0);
    master.connect(off.destination);

    // Dark eerie echo bus (55–880 ms)
    const ir = createDarkWarehouseIR(off, 0.84, variant);
    const echo = off.createConvolver();
    echo.buffer = ir;
    const echoBand = off.createBiquadFilter();
    echoBand.type = 'bandpass';
    echoBand.frequency.setValueAtTime(520 + variant * 35, 0);
    echoBand.Q.setValueAtTime(0.55, 0);
    const echoGain = off.createGain();
    echoGain.gain.setValueAtTime(0.58, 0);
    echo.connect(echoBand);
    echoBand.connect(echoGain);
    echoGain.connect(master);

    // Layer 1 — Supersonic Whip Crack (0–16 ms)
    const crack = off.createBufferSource();
    crack.buffer = fillWhiteNoise(off, 0.025);
    const crackBP = off.createBiquadFilter();
    crackBP.type = 'bandpass';
    crackBP.frequency.setValueAtTime((3300 + variant * 280) * pitch, 0);
    crackBP.Q.setValueAtTime(0.75, 0);
    const crackShelf = off.createBiquadFilter();
    crackShelf.type = 'highshelf';
    crackShelf.frequency.setValueAtTime(2400, 0);
    crackShelf.gain.setValueAtTime(10, 0);
    const crackClip = off.createWaveShaper();
    crackClip.curve = makeAsymmetricDriveCurve(5.8, 4.4);
    crackClip.oversample = '2x';
    const crackGain = off.createGain();
    crackGain.gain.setValueAtTime(0.001, 0);
    crackGain.gain.linearRampToValueAtTime(1.4, 0.0012);
    crackGain.gain.exponentialRampToValueAtTime(0.001, 0.016);
    crack.connect(crackBP);
    crackBP.connect(crackShelf);
    crackShelf.connect(crackClip);
    crackClip.connect(crackGain);
    crackGain.connect(master);
    crackGain.connect(echo);
    crack.start(0);

    // Layer 2 — Heavy Gunpowder Roar (0–210 ms)
    const roar = off.createBufferSource();
    roar.buffer = fillPinkNoise(off, 0.24);
    const roarLP = off.createBiquadFilter();
    roarLP.type = 'lowpass';
    roarLP.Q.setValueAtTime(3.1, 0);
    roarLP.frequency.setValueAtTime(5600 * pitch, 0);
    roarLP.frequency.exponentialRampToValueAtTime(150 * pitch, 0.205);
    const roarClip = off.createWaveShaper();
    roarClip.curve = makeAsymmetricDriveCurve(4.9, 3.3);
    roarClip.oversample = '2x';
    const roarGain = off.createGain();
    roarGain.gain.setValueAtTime(0.001, 0);
    roarGain.gain.linearRampToValueAtTime(1.45, 0.002);
    roarGain.gain.exponentialRampToValueAtTime(0.001, 0.215);
    roar.connect(roarLP);
    roarLP.connect(roarClip);
    roarClip.connect(roarGain);
    roarGain.connect(master);
    roarGain.connect(echo);
    roar.start(0);

    // Layer 3 — Chest-Shaking Sub Punch (0–150 ms)
    const subSine = off.createOscillator();
    subSine.type = 'sine';
    subSine.frequency.setValueAtTime(240 * pitch, 0);
    subSine.frequency.exponentialRampToValueAtTime(32, 0.145);

    const subTri = off.createOscillator();
    subTri.type = 'triangle';
    subTri.frequency.setValueAtTime(215 * pitch, 0);
    subTri.frequency.exponentialRampToValueAtTime(34, 0.13);

    const subClip = off.createWaveShaper();
    subClip.curve = makeAsymmetricDriveCurve(3.4, 2.8);
    const subGain = off.createGain();
    subGain.gain.setValueAtTime(0.001, 0);
    subGain.gain.linearRampToValueAtTime(1.25, 0.0015);
    subGain.gain.exponentialRampToValueAtTime(0.001, 0.155);
    subSine.connect(subClip);
    subTri.connect(subClip);
    subClip.connect(subGain);
    subGain.connect(master);
    subSine.start(0);
    subTri.start(0);
    subSine.stop(0.16);
    subTri.stop(0.16);

    // Layer 4 — Steel Bolt/Slide Slam (+26 ms)
    const boltT = 0.026;
    const scheduleMetal = (freq: number, amp: number, dur: number, offset = 0) => {
      const src = off.createBufferSource();
      src.buffer = fillWhiteNoise(off, dur + 0.01);
      const bp = off.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(freq * pitch, boltT + offset);
      bp.Q.setValueAtTime(4.2, boltT + offset);
      const g = off.createGain();
      g.gain.setValueAtTime(0.001, boltT + offset);
      g.gain.linearRampToValueAtTime(amp, boltT + offset + 0.0015);
      g.gain.exponentialRampToValueAtTime(0.001, boltT + offset + dur);
      src.connect(bp);
      bp.connect(g);
      g.connect(master);
      src.start(boltT + offset);
    };
    scheduleMetal(1850, 0.56, 0.024, 0);
    scheduleMetal(3200, 0.42, 0.018, 0.008);

    // Layer 5 — Dark Eerie Low Slapback Rumble (55–880 ms)
    const tail = off.createBufferSource();
    tail.buffer = fillPinkNoise(off, 0.82);
    const tailBP = off.createBiquadFilter();
    tailBP.type = 'bandpass';
    tailBP.frequency.setValueAtTime(680 * pitch, 0.055);
    tailBP.frequency.exponentialRampToValueAtTime(220, 0.85);
    tailBP.Q.setValueAtTime(0.85, 0.055);
    const tailGain = off.createGain();
    tailGain.gain.setValueAtTime(0.001, 0.055);
    tailGain.gain.linearRampToValueAtTime(0.36, 0.085);
    tailGain.gain.exponentialRampToValueAtTime(0.001, 0.88);
    tail.connect(tailBP);
    tailBP.connect(tailGain);
    tailGain.connect(master);
    tail.start(0.055);

    const rendered = await off.startRendering();
    return normalizeBuffer(rendered, PEAK_TARGET);
  }

  /**
   * Fast metallic SMG crack (0.34s tight tail so 80ms rapid auto-fire stays crisp).
   */
  private async bakeSmgVariant(
    sampleRate: number,
    variant: number
  ): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.34);
    if (!off) return null;
    const pitch = 0.96 + variant * 0.045;

    const comp = off.createDynamicsCompressor();
    comp.threshold.setValueAtTime(-12, 0);
    comp.ratio.setValueAtTime(10, 0);
    comp.attack.setValueAtTime(0.001, 0);
    comp.release.setValueAtTime(0.05, 0);
    comp.connect(off.destination);

    // Sharp metallic snap
    const snap = off.createBufferSource();
    snap.buffer = fillWhiteNoise(off, 0.055);
    const bp = off.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(3600 * pitch, 0);
    bp.Q.setValueAtTime(0.9, 0);
    const clip = off.createWaveShaper();
    clip.curve = makeAsymmetricDriveCurve(6.0, 4.4);
    const sg = off.createGain();
    sg.gain.setValueAtTime(0.001, 0);
    sg.gain.linearRampToValueAtTime(1.35, 0.001);
    sg.gain.exponentialRampToValueAtTime(0.001, 0.048);
    snap.connect(bp);
    bp.connect(clip);
    clip.connect(sg);
    sg.connect(comp);
    snap.start(0);

    // Tight mid punch
    const mid = off.createBufferSource();
    mid.buffer = fillPinkNoise(off, 0.14);
    const lp = off.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(4200 * pitch, 0);
    lp.frequency.exponentialRampToValueAtTime(220, 0.13);
    const mg = off.createGain();
    mg.gain.setValueAtTime(0.001, 0);
    mg.gain.linearRampToValueAtTime(1.15, 0.002);
    mg.gain.exponentialRampToValueAtTime(0.001, 0.135);
    mid.connect(lp);
    lp.connect(mg);
    mg.connect(comp);
    mid.start(0);

    // Punchy high-kick body
    const sub = off.createOscillator();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(280 * pitch, 0);
    sub.frequency.exponentialRampToValueAtTime(48, 0.075);
    const subG = off.createGain();
    subG.gain.setValueAtTime(0.001, 0);
    subG.gain.linearRampToValueAtTime(1.0, 0.0012);
    subG.gain.exponentialRampToValueAtTime(0.001, 0.08);
    sub.connect(subG);
    subG.connect(comp);
    sub.start(0);
    sub.stop(0.085);

    // Crisp bolt clack
    const bolt = off.createBufferSource();
    bolt.buffer = fillWhiteNoise(off, 0.03);
    const bbp = off.createBiquadFilter();
    bbp.type = 'bandpass';
    bbp.frequency.setValueAtTime(2650 * pitch, 0.028);
    bbp.Q.setValueAtTime(4.5, 0.028);
    const bg = off.createGain();
    bg.gain.setValueAtTime(0.001, 0.028);
    bg.gain.linearRampToValueAtTime(0.65, 0.03);
    bg.gain.exponentialRampToValueAtTime(0.001, 0.056);
    bolt.connect(bbp);
    bbp.connect(bg);
    bg.connect(comp);
    bolt.start(0.028);

    return normalizeBuffer(await off.startRendering(), 0.94);
  }

  /**
   * Heavy boomy Shotgun cannon blast (1.05s with deep chest thump and wide echo).
   */
  private async bakeShotgunVariant(
    sampleRate: number,
    variant: number
  ): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 1.05);
    if (!off) return null;
    const pitch = 0.92 + variant * 0.06;

    const comp = off.createDynamicsCompressor();
    comp.threshold.setValueAtTime(-12, 0);
    comp.ratio.setValueAtTime(12, 0);
    comp.attack.setValueAtTime(0.001, 0);
    comp.release.setValueAtTime(0.1, 0);
    comp.connect(off.destination);

    const ir = createDarkWarehouseIR(off, 0.95, variant + 1);
    const echo = off.createConvolver();
    echo.buffer = ir;
    const echoGain = off.createGain();
    echoGain.gain.setValueAtTime(0.62, 0);
    echo.connect(echoGain);
    echoGain.connect(comp);

    // Massive blast roar
    const blast = off.createBufferSource();
    blast.buffer = fillPinkNoise(off, 0.48);
    const lp = off.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.setValueAtTime(3.2, 0);
    lp.frequency.setValueAtTime(5200 * pitch, 0);
    lp.frequency.exponentialRampToValueAtTime(95, 0.45);
    const drive = off.createWaveShaper();
    drive.curve = makeAsymmetricDriveCurve(6.2, 4.4);
    const bg = off.createGain();
    bg.gain.setValueAtTime(0.001, 0);
    bg.gain.linearRampToValueAtTime(1.65, 0.002);
    bg.gain.exponentialRampToValueAtTime(0.001, 0.46);
    blast.connect(lp);
    lp.connect(drive);
    drive.connect(bg);
    bg.connect(comp);
    bg.connect(echo);
    blast.start(0);

    // Brutal low-end boom
    const sub = off.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(190 * pitch, 0);
    sub.frequency.exponentialRampToValueAtTime(26, 0.28);
    const subClip = off.createWaveShaper();
    subClip.curve = makeAsymmetricDriveCurve(4.4, 3.8);
    const sg = off.createGain();
    sg.gain.setValueAtTime(0.001, 0);
    sg.gain.linearRampToValueAtTime(1.5, 0.002);
    sg.gain.exponentialRampToValueAtTime(0.001, 0.3);
    sub.connect(subClip);
    subClip.connect(sg);
    sg.connect(comp);
    sub.start(0);
    sub.stop(0.32);

    // High crack burst
    const crack = off.createBufferSource();
    crack.buffer = fillWhiteNoise(off, 0.045);
    const hp = off.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1800, 0);
    const cg = off.createGain();
    cg.gain.setValueAtTime(0.001, 0);
    cg.gain.linearRampToValueAtTime(1.4, 0.001);
    cg.gain.exponentialRampToValueAtTime(0.001, 0.042);
    crack.connect(hp);
    hp.connect(cg);
    cg.connect(comp);
    cg.connect(echo);
    crack.start(0);

    return normalizeBuffer(await off.startRendering(), PEAK_TARGET);
  }

  /**
   * Thunderous Sniper supersonic crack + massive canyon slapback (1.2s).
   */
  private async bakeSniperVariant(
    sampleRate: number,
    variant: number
  ): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 1.2);
    if (!off) return null;
    const pitch = 0.96 + variant * 0.04;

    const comp = off.createDynamicsCompressor();
    comp.threshold.setValueAtTime(-10, 0);
    comp.ratio.setValueAtTime(12, 0);
    comp.attack.setValueAtTime(0.001, 0);
    comp.release.setValueAtTime(0.12, 0);
    comp.connect(off.destination);

    const ir = createDarkWarehouseIR(off, 1.12, variant + 2);
    const echo = off.createConvolver();
    echo.buffer = ir;
    const eg = off.createGain();
    eg.gain.setValueAtTime(0.75, 0);
    echo.connect(eg);
    eg.connect(comp);

    // Supersonic whip crack
    const crack = off.createBufferSource();
    crack.buffer = fillWhiteNoise(off, 0.04);
    const bp = off.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(4200 * pitch, 0);
    bp.Q.setValueAtTime(0.65, 0);
    const cc = off.createWaveShaper();
    cc.curve = makeAsymmetricDriveCurve(6.8, 5.2);
    const cg = off.createGain();
    cg.gain.setValueAtTime(0.001, 0);
    cg.gain.linearRampToValueAtTime(1.65, 0.0008);
    cg.gain.exponentialRampToValueAtTime(0.001, 0.036);
    crack.connect(bp);
    bp.connect(cc);
    cc.connect(cg);
    cg.connect(comp);
    cg.connect(echo);
    crack.start(0);

    // Huge thunder body
    const roar = off.createBufferSource();
    roar.buffer = fillPinkNoise(off, 0.72);
    const lp = off.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(6400 * pitch, 0);
    lp.frequency.exponentialRampToValueAtTime(120, 0.68);
    const rc = off.createWaveShaper();
    rc.curve = makeAsymmetricDriveCurve(5.5, 4.0);
    const rg = off.createGain();
    rg.gain.setValueAtTime(0.001, 0);
    rg.gain.linearRampToValueAtTime(1.5, 0.002);
    rg.gain.exponentialRampToValueAtTime(0.001, 0.7);
    roar.connect(lp);
    lp.connect(rc);
    rc.connect(rg);
    rg.connect(comp);
    rg.connect(echo);
    roar.start(0);

    // Deep sub shockwave
    const sub = off.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(220 * pitch, 0);
    sub.frequency.exponentialRampToValueAtTime(24, 0.34);
    const sg = off.createGain();
    sg.gain.setValueAtTime(0.001, 0);
    sg.gain.linearRampToValueAtTime(1.4, 0.0015);
    sg.gain.exponentialRampToValueAtTime(0.001, 0.36);
    sub.connect(sg);
    sg.connect(comp);
    sub.start(0);
    sub.stop(0.38);

    // Distant echo tail
    const tail = off.createBufferSource();
    tail.buffer = fillPinkNoise(off, 1.08);
    const tbp = off.createBiquadFilter();
    tbp.type = 'bandpass';
    tbp.frequency.setValueAtTime(760, 0.08);
    tbp.frequency.exponentialRampToValueAtTime(175, 1.12);
    const tg = off.createGain();
    tg.gain.setValueAtTime(0.001, 0.08);
    tg.gain.linearRampToValueAtTime(0.45, 0.14);
    tg.gain.exponentialRampToValueAtTime(0.001, 1.16);
    tail.connect(tbp);
    tbp.connect(tg);
    tg.connect(comp);
    tail.start(0.08);

    return normalizeBuffer(await off.startRendering(), PEAK_TARGET);
  }

  private async bakeHit(sampleRate: number): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.14);
    if (!off) return null;
    const hitNoise = fillWhiteNoise(off, 0.1);
    const tick = (offset: number, freq: number, amp: number, dur: number) => {
      const src = off.createBufferSource();
      src.buffer = hitNoise;
      const bp = off.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(freq, offset);
      bp.Q.setValueAtTime(2.8, offset);
      const g = off.createGain();
      g.gain.setValueAtTime(0.001, offset);
      g.gain.linearRampToValueAtTime(amp, offset + 0.001);
      g.gain.exponentialRampToValueAtTime(0.001, offset + dur);
      src.connect(bp);
      bp.connect(g);
      g.connect(off.destination);
      src.start(offset);
    };
    tick(0, 780, 0.95, 0.032);
    tick(0.018, 1650, 0.72, 0.024);

    const thud = off.createOscillator();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(160, 0);
    thud.frequency.exponentialRampToValueAtTime(48, 0.055);
    const tg = off.createGain();
    tg.gain.setValueAtTime(0.001, 0);
    tg.gain.linearRampToValueAtTime(0.75, 0.002);
    tg.gain.exponentialRampToValueAtTime(0.001, 0.06);
    thud.connect(tg);
    tg.connect(off.destination);
    thud.start(0);
    thud.stop(0.065);

    return normalizeBuffer(await off.startRendering(), 0.92);
  }

  /**
   * Sharp double-crunch Crit / Headshot hit confirmation sound.
   */
  private async bakeCrit(sampleRate: number): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.22);
    if (!off) return null;
    const noise = fillWhiteNoise(off, 0.12);

    const crunch = (offset: number, freq: number, q: number, amp: number, dur: number) => {
      const src = off.createBufferSource();
      src.buffer = noise;
      const bp = off.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(freq, offset);
      bp.Q.setValueAtTime(q, offset);
      const g = off.createGain();
      g.gain.setValueAtTime(0.001, offset);
      g.gain.linearRampToValueAtTime(amp, offset + 0.0012);
      g.gain.exponentialRampToValueAtTime(0.001, offset + dur);
      src.connect(bp);
      bp.connect(g);
      g.connect(off.destination);
      src.start(offset);
    };
    crunch(0, 1450, 2.2, 1.1, 0.036);
    crunch(0.042, 2900, 3.0, 1.25, 0.048);

    // High crystalline confirmation ping
    const ping = off.createOscillator();
    ping.type = 'triangle';
    ping.frequency.setValueAtTime(1680, 0.038);
    ping.frequency.exponentialRampToValueAtTime(2480, 0.095);
    const pg = off.createGain();
    pg.gain.setValueAtTime(0.001, 0.038);
    pg.gain.linearRampToValueAtTime(0.55, 0.042);
    pg.gain.exponentialRampToValueAtTime(0.001, 0.19);
    ping.connect(pg);
    pg.connect(off.destination);
    ping.start(0.038);
    ping.stop(0.2);

    return normalizeBuffer(await off.startRendering(), PEAK_TARGET);
  }

  private async bakeMiss(sampleRate: number): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.12);
    if (!off) return null;
    const src = off.createBufferSource();
    src.buffer = fillPinkNoise(off, 0.1);
    const lp = off.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(520, 0);
    lp.frequency.exponentialRampToValueAtTime(140, 0.09);
    const g = off.createGain();
    g.gain.setValueAtTime(0.001, 0);
    g.gain.linearRampToValueAtTime(0.45, 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, 0.095);
    src.connect(lp);
    lp.connect(g);
    g.connect(off.destination);
    src.start(0);
    return normalizeBuffer(await off.startRendering(), 0.55);
  }

  private async bakeEmpty(sampleRate: number): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.08);
    if (!off) return null;
    const src = off.createBufferSource();
    src.buffer = fillWhiteNoise(off, 0.03);
    const bp = off.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(3400, 0);
    bp.Q.setValueAtTime(7.5, 0);
    const g = off.createGain();
    g.gain.setValueAtTime(0.001, 0);
    g.gain.linearRampToValueAtTime(0.95, 0.001);
    g.gain.exponentialRampToValueAtTime(0.001, 0.022);
    src.connect(bp);
    bp.connect(g);
    g.connect(off.destination);
    src.start(0);
    return normalizeBuffer(await off.startRendering(), 0.85);
  }

  private async bakeReload(sampleRate: number): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.65);
    if (!off) return null;
    const noise = fillWhiteNoise(off, 0.14);
    const metalClick = (t: number, freq: number, q: number, dur: number, amp: number) => {
      const s = off.createBufferSource();
      s.buffer = noise;
      const bp = off.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(freq, t);
      bp.Q.setValueAtTime(q, t);
      const g = off.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(amp, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      s.connect(bp);
      bp.connect(g);
      g.connect(off.destination);
      s.start(t);
    };
    // Mag drop + firm insert + heavy slide rack
    metalClick(0.0, 2100, 4.0, 0.045, 0.7);
    metalClick(0.18, 1200, 2.8, 0.055, 0.85);
    metalClick(0.36, 2600, 4.5, 0.042, 0.9);
    metalClick(0.46, 1750, 3.8, 0.068, 1.0);
    return normalizeBuffer(await off.startRendering(), 0.9);
  }

  /**
   * Classic heavy shotgun pump "chk-chk" reload rack.
   */
  private async bakeShotgunReload(sampleRate: number): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.76);
    if (!off) return null;
    const noise = fillWhiteNoise(off, 0.18);
    const rack = (t: number, f1: number, f2: number, dur: number, amp: number) => {
      const s = off.createBufferSource();
      s.buffer = noise;
      const bp = off.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(f1, t);
      bp.frequency.exponentialRampToValueAtTime(f2, t + dur);
      bp.Q.setValueAtTime(2.6, t);
      const g = off.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(amp, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      s.connect(bp);
      bp.connect(g);
      g.connect(off.destination);
      s.start(t);
    };
    // "CHK" back pull
    rack(0.08, 1450, 920, 0.085, 1.05);
    rack(0.1, 2900, 2100, 0.045, 0.65);
    // "CHK" forward slam
    rack(0.36, 1180, 1850, 0.095, 1.2);
    rack(0.39, 3100, 1650, 0.055, 0.85);
    return normalizeBuffer(await off.startRendering(), 0.94);
  }

  private async bakeDamage(sampleRate: number): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.42);
    if (!off) return null;
    const osc = off.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(145, 0);
    osc.frequency.exponentialRampToValueAtTime(30, 0.24);
    const clip = off.createWaveShaper();
    clip.curve = makeAsymmetricDriveCurve(3.6, 3.0);
    const g = off.createGain();
    g.gain.setValueAtTime(0.001, 0);
    g.gain.linearRampToValueAtTime(1.2, 0.004);
    g.gain.exponentialRampToValueAtTime(0.001, 0.28);
    osc.connect(clip);
    clip.connect(g);
    g.connect(off.destination);
    osc.start(0);
    osc.stop(0.3);

    // Eerie low rumble body impact
    const noise = off.createBufferSource();
    noise.buffer = fillPinkNoise(off, 0.36);
    const lp = off.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(620, 0);
    lp.frequency.exponentialRampToValueAtTime(110, 0.34);
    const ng = off.createGain();
    ng.gain.setValueAtTime(0.001, 0);
    ng.gain.linearRampToValueAtTime(0.95, 0.006);
    ng.gain.exponentialRampToValueAtTime(0.001, 0.36);
    noise.connect(lp);
    lp.connect(ng);
    ng.connect(off.destination);
    noise.start(0);

    // Subtle ear-ring low hum
    const ring = off.createOscillator();
    ring.type = 'sine';
    ring.frequency.setValueAtTime(340, 0.04);
    ring.frequency.exponentialRampToValueAtTime(210, 0.38);
    const rg = off.createGain();
    rg.gain.setValueAtTime(0.001, 0.04);
    rg.gain.linearRampToValueAtTime(0.09, 0.08);
    rg.gain.exponentialRampToValueAtTime(0.001, 0.4);
    ring.connect(rg);
    rg.connect(off.destination);
    ring.start(0.04);
    ring.stop(0.41);

    return normalizeBuffer(await off.startRendering(), PEAK_TARGET);
  }

  private async bakeEliminated(sampleRate: number): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.88);
    if (!off) return null;
    const osc = off.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140, 0);
    osc.frequency.exponentialRampToValueAtTime(26, 0.78);
    const clip = off.createWaveShaper();
    clip.curve = makeAsymmetricDriveCurve(4.2, 3.6);
    const lp = off.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(360, 0);
    lp.frequency.exponentialRampToValueAtTime(80, 0.8);
    const g = off.createGain();
    g.gain.setValueAtTime(0.001, 0);
    g.gain.linearRampToValueAtTime(1.2, 0.012);
    g.gain.exponentialRampToValueAtTime(0.001, 0.85);
    osc.connect(clip);
    clip.connect(lp);
    lp.connect(g);
    g.connect(off.destination);
    osc.start(0);
    osc.stop(0.86);
    return normalizeBuffer(await off.startRendering(), PEAK_TARGET);
  }

  private async bakeLock(sampleRate: number): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.09);
    if (!off) return null;
    const osc = off.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(760, 0);
    osc.frequency.exponentialRampToValueAtTime(1040, 0.045);
    const g = off.createGain();
    g.gain.setValueAtTime(0.001, 0);
    g.gain.linearRampToValueAtTime(0.65, 0.003);
    g.gain.exponentialRampToValueAtTime(0.001, 0.075);
    osc.connect(g);
    g.connect(off.destination);
    osc.start(0);
    osc.stop(0.08);
    return normalizeBuffer(await off.startRendering(), 0.7);
  }

  private async bakeVictory(sampleRate: number): Promise<AudioBuffer | null> {
    const off = createOfflineContext(sampleRate, 0.72);
    if (!off) return null;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
      const start = idx * 0.08;
      const osc = off.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      const g = off.createGain();
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.45, start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, start + 0.48);
      osc.connect(g);
      g.connect(off.destination);
      osc.start(start);
      osc.stop(start + 0.5);
    });
    return normalizeBuffer(await off.startRendering(), 0.85);
  }

  private playBuffer(buffer: AudioBuffer | null, playbackRate = 1.0, gainValue = 1.0): void {
    if (this.muted) return;
    if (!this.ctx || this.ctx.state === 'closed') {
      this.unlock();
    }
    const ctx = this.ctx;
    if (!ctx || !this.masterGain || !buffer) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    try {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.setValueAtTime(playbackRate, ctx.currentTime);
      if (gainValue !== 1.0) {
        const g = ctx.createGain();
        g.gain.setValueAtTime(gainValue, ctx.currentTime);
        src.connect(g);
        g.connect(this.masterGain);
      } else {
        src.connect(this.masterGain);
      }
      src.start(0);
    } catch {
      // Ignore audio errors
    }
  }

  playShot(weapon: WeaponId = 'pistol'): void {
    if (this.muted) return;
    if (!this.ctx || this.ctx.state === 'closed') {
      this.unlock();
    }
    const pool =
      weapon === 'smg' && this.smgBuffers.length > 0
        ? this.smgBuffers
        : weapon === 'shotgun' && this.shotgunBuffers.length > 0
          ? this.shotgunBuffers
          : weapon === 'sniper' && this.sniperBuffers.length > 0
            ? this.sniperBuffers
            : this.shotBuffers;

    const buf =
      pool.length > 0
        ? pool[Math.floor(Math.random() * pool.length)]
        : this.fallbackShotBuffer;

    // Gentle headroom ducking only when rapid SMG shots overlap tightly
    const now = performance.now();
    const rapidOverlap = weapon === 'smg' && now - this.lastShotAtMs < 130;
    this.lastShotAtMs = now;
    const gainValue = rapidOverlap ? 0.8 : 1.0;

    const jitter = 0.97 + Math.random() * 0.06; // ±3% organic pitch variation
    this.playBuffer(buf, jitter, gainValue);
  }

  playHit(): void {
    this.playBuffer(this.hitBuffer, 0.98 + Math.random() * 0.04, 1.0);
  }

  playCrit(): void {
    this.playBuffer(this.critBuffer ?? this.hitBuffer, 0.99 + Math.random() * 0.03, 1.0);
  }

  playHitMarker(): void {
    this.playHit();
  }

  playMiss(): void {
    this.playBuffer(this.missBuffer, 0.96 + Math.random() * 0.08, 1.0);
  }

  playEmpty(): void {
    this.playBuffer(this.emptyBuffer, 1.0, 1.0);
  }

  playReload(weapon: WeaponId = 'pistol'): void {
    const buf =
      weapon === 'shotgun' && this.shotgunReloadBuffer
        ? this.shotgunReloadBuffer
        : this.reloadBuffer;
    this.playBuffer(buf, 1.0, 1.0);
  }

  playDamage(): void {
    this.playBuffer(this.damageBuffer, 1.0, 1.0);
  }

  playEliminated(): void {
    this.playBuffer(this.eliminatedBuffer, 1.0, 1.0);
  }

  playKnockout(): void {
    this.playEliminated();
  }

  playVictory(): void {
    this.playBuffer(this.victoryBuffer, 1.0, 1.0);
  }

  playLock(): void {
    this.playBuffer(this.lockBuffer, 1.0, 1.0);
  }
}

export const sound = new SoundEngine();
