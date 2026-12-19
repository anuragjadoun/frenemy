// Multi-layered ballistic Web Audio DSP synthesizer — zero external MP3 assets.

function makeTanhCurve(drive = 2.6, samples = 1024): Float32Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(samples * Float32Array.BYTES_PER_ELEMENT);
  const curve = new Float32Array(buffer);
  const norm = Math.tanh(drive);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = Math.tanh(x * drive) / norm;
  }
  return curve;
}

class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbSend: GainNode | null = null;
  private whiteNoiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;
  private clipCurve: Float32Array<ArrayBuffer> = makeTanhCurve(2.8);
  private hardClipCurve: Float32Array<ArrayBuffer> = makeTanhCurve(4.2);
  private muted = false;

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(muted ? 0 : 0.88, this.ctx.currentTime);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  unlock(): void {
    if (typeof window === 'undefined') return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;

      if (!this.ctx) {
        this.ctx = new AudioCtx();
        this.buildMasterBus(this.ctx);
        this.buildNoiseBuffers(this.ctx);
        this.buildOutdoorImpulse(this.ctx);
      }

      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
    } catch {
      // Audio unavailable
    }
  }

  private buildMasterBus(ctx: AudioContext): void {
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-18, ctx.currentTime);
    compressor.knee.setValueAtTime(10, ctx.currentTime);
    compressor.ratio.setValueAtTime(8, ctx.currentTime);
    compressor.attack.setValueAtTime(0.002, ctx.currentTime);
    compressor.release.setValueAtTime(0.09, ctx.currentTime);

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(this.muted ? 0 : 0.88, ctx.currentTime);

    compressor.connect(masterGain);
    masterGain.connect(ctx.destination);

    this.compressor = compressor;
    this.masterGain = masterGain;
  }

  private buildNoiseBuffers(ctx: AudioContext): void {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * 0.75);

    const white = ctx.createBuffer(1, length, sampleRate);
    const whiteData = white.getChannelData(0);
    for (let i = 0; i < length; i++) {
      whiteData[i] = Math.random() * 2 - 1;
    }
    this.whiteNoiseBuffer = white;

    // Paul Kellet pink noise approximation for dense ballistic body
    const pink = ctx.createBuffer(1, length, sampleRate);
    const pinkData = pink.getChannelData(0);
    let b0 = 0,
      b1 = 0,
      b2 = 0,
      b3 = 0,
      b4 = 0,
      b5 = 0,
      b6 = 0;
    for (let i = 0; i < length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      pinkData[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    this.pinkNoiseBuffer = pink;
  }

  /**
   * Procedurally generates a short 0.45s stereo filtered-noise outdoor/courtyard
   * slapback tail so gunshots feel three-dimensional instead of dry/flat.
   */
  private buildOutdoorImpulse(ctx: AudioContext): void {
    if (!this.compressor) return;
    const duration = 0.45;
    const length = Math.floor(ctx.sampleRate * duration);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, 3.1);
        const earlyTap = i > Math.floor(ctx.sampleRate * 0.045) && i < Math.floor(ctx.sampleRate * 0.065) ? 0.55 : 0;
        const n = (Math.random() * 2 - 1) * (env + earlyTap * env);
        // Gentle lowpass tilt so tail feels like concrete/air slapback
        lp += 0.28 * (n - lp);
        data[i] = lp;
      }
    }

    const convolver = ctx.createConvolver();
    convolver.buffer = impulse;

    const reverbFilter = ctx.createBiquadFilter();
    reverbFilter.type = 'bandpass';
    reverbFilter.frequency.setValueAtTime(1150, ctx.currentTime);
    reverbFilter.Q.setValueAtTime(0.65, ctx.currentTime);

    const wetGain = ctx.createGain();
    wetGain.gain.setValueAtTime(0.24, ctx.currentTime);

    convolver.connect(reverbFilter);
    reverbFilter.connect(wetGain);
    wetGain.connect(this.compressor);

    this.reverbNode = convolver;
    this.reverbSend = wetGain;
  }

  private getReady(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx) this.unlock();
    if (!this.ctx || !this.compressor || this.ctx.state === 'closed') return null;
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private createSoftClip(ctx: AudioContext, hard = false): WaveShaperNode {
    const shaper = ctx.createWaveShaper();
    shaper.curve = hard ? this.hardClipCurve : this.clipCurve;
    shaper.oversample = '2x';
    return shaper;
  }

  private jitter(): number {
    return 0.96 + Math.random() * 0.08; // ±4% organic variation per shot
  }

  /**
   * 4-layer ballistic gunshot:
   * 1. Supersonic transient snap (0–18 ms) through waveshaper
   * 2. Chamber blast / mid body (0–160 ms) pink+white noise lowpass sweep
   * 3. Sub-bass chest thump (0–110 ms) triangle+sine pitch drop
   * 4. Mechanical blowback bolt/slide clack (+32 ms)
   */
  playShot(): void {
    const ctx = this.getReady();
    if (!ctx || !this.compressor || !this.whiteNoiseBuffer || !this.pinkNoiseBuffer) return;

    const now = ctx.currentTime;
    const j = this.jitter();
    const out = this.compressor;

    // Layer 1 — Supersonic Snap / Transient Crack (0–18 ms)
    const snap = ctx.createBufferSource();
    snap.buffer = this.whiteNoiseBuffer;
    const snapFilter = ctx.createBiquadFilter();
    snapFilter.type = 'bandpass';
    snapFilter.frequency.setValueAtTime(2600 * j, now);
    snapFilter.Q.setValueAtTime(0.95, now);

    const snapShelf = ctx.createBiquadFilter();
    snapShelf.type = 'highshelf';
    snapShelf.frequency.setValueAtTime(2400, now);
    snapShelf.gain.setValueAtTime(7, now);

    const snapShaper = this.createSoftClip(ctx, true);
    const snapGain = ctx.createGain();
    snapGain.gain.setValueAtTime(0.001, now);
    snapGain.gain.linearRampToValueAtTime(0.84, now + 0.0015);
    snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.016);

    snap.connect(snapFilter);
    snapFilter.connect(snapShelf);
    snapShelf.connect(snapShaper);
    snapShaper.connect(snapGain);
    snapGain.connect(out);
    if (this.reverbNode) snapGain.connect(this.reverbNode);
    snap.start(now, Math.random() * 0.2, 0.024);

    // Layer 2 — Chamber Blast / Mid Body (tightened for clean rapid fire)
    const blast = ctx.createBufferSource();
    blast.buffer = this.pinkNoiseBuffer;
    const blastFilter = ctx.createBiquadFilter();
    blastFilter.type = 'lowpass';
    blastFilter.Q.setValueAtTime(2.2, now);
    blastFilter.frequency.setValueAtTime(3800 * j, now);
    blastFilter.frequency.exponentialRampToValueAtTime(310 * j, now + 0.11);

    const blastShaper = this.createSoftClip(ctx, false);
    const blastGain = ctx.createGain();
    blastGain.gain.setValueAtTime(0.001, now);
    blastGain.gain.linearRampToValueAtTime(0.78, now + 0.0025);
    blastGain.gain.exponentialRampToValueAtTime(0.001, now + 0.115);

    blast.connect(blastFilter);
    blastFilter.connect(blastShaper);
    blastShaper.connect(blastGain);
    blastGain.connect(out);
    if (this.reverbNode) blastGain.connect(this.reverbNode);
    blast.start(now, Math.random() * 0.18, 0.13);

    // Layer 3 — Sub-Bass Chest Thump (tightened for rapid overlapping shots)
    const tri = ctx.createOscillator();
    tri.type = 'triangle';
    tri.frequency.setValueAtTime(190 * j, now);
    tri.frequency.exponentialRampToValueAtTime(46, now + 0.075);

    const sine = ctx.createOscillator();
    sine.type = 'sine';
    sine.frequency.setValueAtTime(170 * j, now);
    sine.frequency.exponentialRampToValueAtTime(44, now + 0.082);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.72, now + 0.002);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);

    tri.connect(subGain);
    sine.connect(subGain);
    subGain.connect(out);
    tri.start(now);
    sine.start(now);
    tri.stop(now + 0.095);
    sine.stop(now + 0.095);

    // Layer 4 — Mechanical Bolt / Slide Clack (+26 ms)
    const boltTime = now + 0.026;
    const bolt = ctx.createBufferSource();
    bolt.buffer = this.whiteNoiseBuffer;
    const boltFilter = ctx.createBiquadFilter();
    boltFilter.type = 'bandpass';
    boltFilter.frequency.setValueAtTime(1850 * j, boltTime);
    boltFilter.Q.setValueAtTime(3.2, boltTime);

    const boltGain = ctx.createGain();
    boltGain.gain.setValueAtTime(0.001, boltTime);
    boltGain.gain.linearRampToValueAtTime(0.26, boltTime + 0.002);
    boltGain.gain.exponentialRampToValueAtTime(0.001, boltTime + 0.022);

    bolt.connect(boltFilter);
    boltFilter.connect(boltGain);
    boltGain.connect(out);
    bolt.start(boltTime, Math.random() * 0.2, 0.028);
  }

  /**
   * Taut, dry tactical hitmarker thwack — NO high-pitched ding/ping chimes.
   */
  playHit(): void {
    const ctx = this.getReady();
    if (!ctx || !this.compressor || !this.whiteNoiseBuffer) return;

    const now = ctx.currentTime;
    const out = this.compressor;

    const scheduleTick = (offset: number, freq: number, amp: number, dur: number) => {
      const src = ctx.createBufferSource();
      src.buffer = this.whiteNoiseBuffer!;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(freq, now + offset);
      bp.Q.setValueAtTime(3.0, now + offset);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now + offset);
      g.gain.linearRampToValueAtTime(amp, now + offset + 0.0015);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);

      src.connect(bp);
      bp.connect(g);
      g.connect(out);
      src.start(now + offset, Math.random() * 0.15, dur + 0.01);
    };

    scheduleTick(0, 950, 0.65, 0.028);
    scheduleTick(0.008, 1650, 0.52, 0.026);

    // Subtle low body thump
    const body = ctx.createOscillator();
    body.type = 'sine';
    body.frequency.setValueAtTime(120, now);
    body.frequency.exponentialRampToValueAtTime(55, now + 0.055);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.36, now);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);

    body.connect(bodyGain);
    bodyGain.connect(out);
    body.start(now);
    body.stop(now + 0.065);
  }

  playHitMarker(): void {
    this.playHit();
  }

  /**
   * Soft muffled low-end air puff (never beepy).
   */
  playMiss(): void {
    const ctx = this.getReady();
    if (!ctx || !this.compressor || !this.pinkNoiseBuffer) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.pinkNoiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(240, now);
    filter.Q.setValueAtTime(1.1, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.28, now + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.068);

    src.connect(filter);
    filter.connect(g);
    g.connect(this.compressor);
    src.start(now, Math.random() * 0.25, 0.08);
  }

  /**
   * Crisp dry-fire hammer click.
   */
  playEmpty(): void {
    const ctx = this.getReady();
    if (!ctx || !this.compressor || !this.whiteNoiseBuffer) return;

    const now = ctx.currentTime;
    const makeClick = (freq: number, q: number, amp: number, dur: number) => {
      const src = ctx.createBufferSource();
      src.buffer = this.whiteNoiseBuffer!;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(freq, now);
      bp.Q.setValueAtTime(q, now);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(amp, now + 0.001);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);

      src.connect(bp);
      bp.connect(g);
      g.connect(this.compressor!);
      src.start(now, Math.random() * 0.1, dur + 0.008);
    };

    makeClick(2800, 6.5, 0.58, 0.016);
    makeClick(1400, 4.5, 0.42, 0.018);
  }

  /**
   * Authentic 3-step mechanical reload sequence:
   * 0 ms: Magazine release latch click + dull slide-out scrape
   * 420 ms: Firm magazine seat clunk (180 Hz thud + metallic snap)
   * 860 ms: Bolt-rack slide pull-and-release (chk-chk)
   */
  playReload(): void {
    const ctx = this.getReady();
    if (!ctx || !this.compressor || !this.whiteNoiseBuffer || !this.pinkNoiseBuffer) return;

    const now = ctx.currentTime;
    const out = this.compressor;

    // 0 ms: Latch click + slide-out scrape
    const latch = ctx.createBufferSource();
    latch.buffer = this.whiteNoiseBuffer;
    const latchBp = ctx.createBiquadFilter();
    latchBp.type = 'bandpass';
    latchBp.frequency.setValueAtTime(2200, now);
    latchBp.Q.setValueAtTime(4.2, now);
    const latchG = ctx.createGain();
    latchG.gain.setValueAtTime(0.38, now);
    latchG.gain.exponentialRampToValueAtTime(0.001, now + 0.024);
    latch.connect(latchBp);
    latchBp.connect(latchG);
    latchG.connect(out);
    latch.start(now, 0.02, 0.03);

    const scrape = ctx.createBufferSource();
    scrape.buffer = this.pinkNoiseBuffer;
    const scrapeBp = ctx.createBiquadFilter();
    scrapeBp.type = 'bandpass';
    scrapeBp.frequency.setValueAtTime(680, now + 0.03);
    scrapeBp.frequency.linearRampToValueAtTime(420, now + 0.16);
    scrapeBp.Q.setValueAtTime(2.0, now + 0.03);
    const scrapeG = ctx.createGain();
    scrapeG.gain.setValueAtTime(0.001, now + 0.03);
    scrapeG.gain.linearRampToValueAtTime(0.24, now + 0.05);
    scrapeG.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    scrape.connect(scrapeBp);
    scrapeBp.connect(scrapeG);
    scrapeG.connect(out);
    scrape.start(now + 0.03, 0.1, 0.16);

    // 420 ms: Firm magazine seat clunk (180 Hz thud + short metallic snap)
    const seatAt = now + 0.42;
    const seatOsc = ctx.createOscillator();
    seatOsc.type = 'triangle';
    seatOsc.frequency.setValueAtTime(180, seatAt);
    seatOsc.frequency.exponentialRampToValueAtTime(64, seatAt + 0.075);
    const seatG = ctx.createGain();
    seatG.gain.setValueAtTime(0.5, seatAt);
    seatG.gain.exponentialRampToValueAtTime(0.001, seatAt + 0.085);
    seatOsc.connect(seatG);
    seatG.connect(out);
    seatOsc.start(seatAt);
    seatOsc.stop(seatAt + 0.09);

    const seatSnap = ctx.createBufferSource();
    seatSnap.buffer = this.whiteNoiseBuffer;
    const seatBp = ctx.createBiquadFilter();
    seatBp.type = 'bandpass';
    seatBp.frequency.setValueAtTime(1950, seatAt);
    seatBp.Q.setValueAtTime(3.6, seatAt);
    const seatSnapG = ctx.createGain();
    seatSnapG.gain.setValueAtTime(0.36, seatAt);
    seatSnapG.gain.exponentialRampToValueAtTime(0.001, seatAt + 0.028);
    seatSnap.connect(seatBp);
    seatBp.connect(seatSnapG);
    seatSnapG.connect(out);
    seatSnap.start(seatAt, 0.05, 0.035);

    // 860 ms: Bolt-rack slide pull-and-release ("chk-chk")
    const rackPull = (offset: number, startF: number, endF: number, amp: number) => {
      const t = now + offset;
      const src = ctx.createBufferSource();
      src.buffer = this.whiteNoiseBuffer!;
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(startF, t);
      bp.frequency.exponentialRampToValueAtTime(endF, t + 0.065);
      bp.Q.setValueAtTime(2.6, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(amp, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
      src.connect(bp);
      bp.connect(g);
      g.connect(out);
      src.start(t, Math.random() * 0.12, 0.085);
    };

    rackPull(0.86, 1400, 2400, 0.36);
    rackPull(0.955, 2500, 1150, 0.44);
  }

  /**
   * Heavy visceral muffled impact thump — zero arcade buzz.
   */
  playDamage(): void {
    const ctx = this.getReady();
    if (!ctx || !this.compressor || !this.pinkNoiseBuffer) return;

    const now = ctx.currentTime;
    const out = this.compressor;

    const sub = ctx.createOscillator();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(140, now);
    sub.frequency.exponentialRampToValueAtTime(38, now + 0.18);
    const subG = ctx.createGain();
    subG.gain.setValueAtTime(0.001, now);
    subG.gain.linearRampToValueAtTime(0.85, now + 0.004);
    subG.gain.exponentialRampToValueAtTime(0.001, now + 0.21);
    sub.connect(subG);
    subG.connect(out);
    sub.start(now);
    sub.stop(now + 0.22);

    const crackle = ctx.createBufferSource();
    crackle.buffer = this.pinkNoiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(420, now);
    lp.frequency.exponentialRampToValueAtTime(110, now + 0.16);
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.45, now);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    crackle.connect(lp);
    lp.connect(cg);
    cg.connect(out);
    crackle.start(now, 0.04, 0.19);
  }

  /**
   * Deep cinematic low bass drop with subtle decaying mechanical power-down tail.
   */
  playEliminated(): void {
    const ctx = this.getReady();
    if (!ctx || !this.compressor || !this.pinkNoiseBuffer) return;

    const now = ctx.currentTime;
    const out = this.compressor;

    const drop = ctx.createOscillator();
    drop.type = 'triangle';
    drop.frequency.setValueAtTime(125, now);
    drop.frequency.exponentialRampToValueAtTime(28, now + 0.62);

    const dropG = ctx.createGain();
    dropG.gain.setValueAtTime(0.001, now);
    dropG.gain.linearRampToValueAtTime(0.82, now + 0.01);
    dropG.gain.exponentialRampToValueAtTime(0.001, now + 0.68);

    drop.connect(dropG);
    dropG.connect(out);
    drop.start(now);
    drop.stop(now + 0.72);

    const tail = ctx.createBufferSource();
    tail.buffer = this.pinkNoiseBuffer;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(780, now);
    lp.frequency.exponentialRampToValueAtTime(95, now + 0.55);
    const tailG = ctx.createGain();
    tailG.gain.setValueAtTime(0.32, now);
    tailG.gain.exponentialRampToValueAtTime(0.001, now + 0.58);

    tail.connect(lp);
    lp.connect(tailG);
    tailG.connect(out);
    if (this.reverbNode) tailG.connect(this.reverbNode);
    tail.start(now, 0, 0.6);
  }

  playKnockout(): void {
    this.playEliminated();
  }

  /**
   * Clean subtle low-key chord swell — minimal and refined.
   */
  playVictory(): void {
    const ctx = this.getReady();
    if (!ctx || !this.compressor) return;

    const now = ctx.currentTime;
    const freqs = [196, 293.66, 369.99]; // G3 - D4 - F#4 warm minimal maj7 swell

    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now + idx * 0.05);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(620, now);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, now + idx * 0.05);
      g.gain.linearRampToValueAtTime(0.18, now + idx * 0.05 + 0.28);
      g.gain.exponentialRampToValueAtTime(0.001, now + 1.35);

      osc.connect(lp);
      lp.connect(g);
      g.connect(this.compressor!);
      if (this.reverbSend && this.reverbNode) {
        g.connect(this.reverbNode);
      }
      osc.start(now + idx * 0.05);
      osc.stop(now + 1.4);
    });
  }

  /**
   * Crisp muted mechanical shutter detent for shirt colour lock.
   */
  playLock(): void {
    const ctx = this.getReady();
    if (!ctx || !this.compressor || !this.whiteNoiseBuffer) return;

    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuffer;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(1750, now);
    bp.Q.setValueAtTime(4.0, now);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.32, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.025);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.compressor);
    src.start(now, 0.04, 0.032);
  }
}

export const sound = new SoundEngine();
