/**
 * RootDeck 程序化 Web Audio 音效 + 泰拉瑞亚明亮草地风背景音乐（纯乐器合成）
 * 硬性红线：全程严禁任何英语朗读 / TTS / 语音合成。
 * 安全约束：
 * - 连击音高每步 +1 半音，硬上限 +12 半音（1 个八度）
 * - 同屏并发 SFX 声部 <= 6
 * - 同类 SFX 最小触发间隔 >= 45ms
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private sfxEnabled = true;
  private bgmEnabled = true;
  private volume = 0.65;
  private bgmVolume = 0.22;
  private activeVoices = 0;
  private lastPlayedAt = new Map<string, number>();

  private bgmTimer: number | null = null;
  private bgmStep = 0;
  private bgmMaster: GainNode | null = null;
  private lifecycleBound = false;

  private bindLifecycle(): void {
    if (this.lifecycleBound || typeof document === 'undefined') return;
    this.lifecycleBound = true;
    const suspend = (): void => {
      if (this.ctx && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    };
    const resume = (): void => {
      if (this.bgmEnabled && this.ctx && this.ctx.state === 'suspended' && !document.hidden) {
        this.ctx.resume().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) suspend();
      else resume();
    });
    window.addEventListener('pagehide', suspend);
    window.addEventListener('blur', suspend);
    window.addEventListener('focus', resume);
  }

  public isEnabled(): boolean {
    return this.sfxEnabled;
  }

  public isBgmEnabled(): boolean {
    return this.bgmEnabled;
  }

  public getVolume(): number {
    return this.volume;
  }

  public setEnabled(next: boolean): void {
    this.sfxEnabled = next;
  }

  public setBgmEnabled(next: boolean): void {
    this.bgmEnabled = next;
    if (this.bgmMaster && this.ctx) {
      this.bgmMaster.gain.setTargetAtTime(next ? this.bgmVolume : 0, this.ctx.currentTime, 0.05);
    }
    if (next) {
      this.unlock();
      this.startBgm();
    } else {
      this.stopBgm();
    }
  }

  public setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
  }

  public unlock(): void {
    if (typeof window === 'undefined') return;
    this.bindLifecycle();
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
        this.bgmMaster = this.ctx.createGain();
        this.bgmMaster.gain.value = this.bgmEnabled ? this.bgmVolume : 0;
        this.bgmMaster.connect(this.ctx.destination);
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (this.bgmEnabled && this.bgmTimer === null) {
      this.startBgm();
    }
  }

  /**
   * 轻快明亮的像素竖琴/木琴草地循环曲（G大调，104 BPM，纯程序化合成）
   */
  public startBgm(): void {
    if (typeof window === 'undefined' || !this.bgmEnabled || this.bgmTimer !== null) return;
    if (!this.ctx || !this.bgmMaster) return;

    // 温暖草地主旋律（音高 Hz，0 为休止符）
    const melody = [
      392.0, 0, 493.88, 587.33, 659.25, 0, 587.33, 493.88,
      440.0, 0, 523.25, 659.25, 587.33, 0, 0, 0,
      392.0, 0, 493.88, 587.33, 783.99, 0, 659.25, 587.33,
      523.25, 0, 493.88, 440.0, 392.0, 0, 0, 0,
    ];
    // 温和低音根音分解
    const bass = [
      196.0, 293.66, 246.94, 293.66, 164.81, 246.94, 196.0, 246.94,
      174.61, 261.63, 220.0, 261.63, 196.0, 293.66, 246.94, 196.0,
    ];

    const stepMs = 285;
    this.bgmTimer = window.setInterval(() => {
      if (!this.bgmEnabled || !this.ctx || !this.bgmMaster || this.ctx.state !== 'running') {
        return;
      }
      const idx = this.bgmStep % melody.length;
      const mFreq = melody[idx];
      const bFreq = idx % 2 === 0 ? bass[(idx / 2) % bass.length] : 0;

      if (mFreq > 0) {
        this.playBgmNote(mFreq, 0.34, 'triangle', 0.24);
      }
      if (bFreq > 0) {
        this.playBgmNote(bFreq, 0.42, 'sine', 0.16);
      }
      this.bgmStep = (this.bgmStep + 1) % melody.length;
    }, stepMs);
  }

  public stopBgm(): void {
    if (this.bgmTimer !== null) {
      window.clearInterval(this.bgmTimer);
      this.bgmTimer = null;
    }
  }

  private playBgmNote(freq: number, durationSec: number, type: OscillatorType, gainPeak: number): void {
    if (!this.ctx || !this.bgmMaster) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(this.bgmMaster);

    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + durationSec + 0.03);
  }

  private canPlay(key: string): boolean {
    if (!this.sfxEnabled || !this.ctx || this.activeVoices >= 6) return false;
    const now = performance.now();
    const prev = this.lastPlayedAt.get(key) ?? 0;
    if (now - prev < 45) return false;
    this.lastPlayedAt.set(key, now);
    return true;
  }

  private pitchFromCombo(baseHz: number, comboIndex = 0): number {
    const semitones = Math.max(0, Math.min(12, comboIndex));
    return baseHz * Math.pow(2, semitones / 12);
  }

  private playTone(
    freq: number,
    durationSec: number,
    type: OscillatorType,
    gainPeak: number,
    slideToFreq?: number,
  ): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideToFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideToFreq), now + durationSec);
    }

    const peak = gainPeak * this.volume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(Math.max(0.001, peak), now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    osc.connect(gain);
    gain.connect(ctx.destination);

    this.activeVoices++;
    osc.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  private playNoiseBurst(durationSec: number, highpassHz: number, gainPeak: number): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const len = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = highpassHz;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak * this.volume, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + durationSec);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    this.activeVoices++;
    source.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      source.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    source.start();
  }

  public cardSelect(): void {
    this.unlock();
    if (!this.canPlay('select')) return;
    const jitter = 0.96 + Math.random() * 0.08;
    this.playNoiseBurst(0.04, 1800, 0.14);
    this.playTone(420 * jitter, 0.06, 'triangle', 0.16, 260 * jitter);
  }

  public cardShuffle(): void {
    this.unlock();
    if (!this.canPlay('shuffle')) return;
    this.playNoiseBurst(0.09, 1300, 0.15);
    this.playTone(300, 0.06, 'triangle', 0.09, 220);
  }

  public invalidWord(): void {
    this.unlock();
    if (!this.canPlay('invalid')) return;
    this.playTone(170, 0.08, 'square', 0.1, 135);
    setTimeout(() => {
      if (this.canPlay('invalid2')) {
        this.playTone(135, 0.11, 'square', 0.1, 110);
      }
    }, 90);
  }

  public chipTick(comboIndex = 0): void {
    this.unlock();
    if (!this.canPlay('chip')) return;
    const freq = this.pitchFromCombo(523.25, comboIndex);
    this.playTone(freq, 0.09, 'triangle', 0.18, freq * 1.03);
  }

  public multBell(comboIndex = 0): void {
    this.unlock();
    if (!this.canPlay('mult')) return;
    const freq = this.pitchFromCombo(659.25, comboIndex);
    this.playTone(freq, 0.16, 'sine', 0.2);
    this.playTone(freq * 1.5, 0.14, 'triangle', 0.1);
  }

  public chainChime(isAntonym: boolean): void {
    this.unlock();
    if (!this.canPlay('chain')) return;
    const base = isAntonym ? 587.33 : 523.25;
    this.playTone(base, 0.15, 'triangle', 0.2);
    setTimeout(() => {
      if (this.ctx && this.sfxEnabled && this.activeVoices < 6) {
        this.playTone(base * 1.5, 0.22, 'sine', 0.22);
      }
    }, 65);
  }

  public glassBreak(): void {
    this.unlock();
    if (!this.canPlay('glass')) return;
    this.playNoiseBurst(0.18, 2800, 0.26);
    this.playTone(1400, 0.12, 'sawtooth', 0.08, 400);
  }

  public winFanfare(): void {
    this.unlock();
    if (!this.canPlay('win')) return;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((n, idx) => {
      setTimeout(() => {
        if (this.ctx && this.sfxEnabled && this.activeVoices < 6) {
          this.playTone(n, 0.24, 'triangle', 0.18);
        }
      }, idx * 105);
    });
  }

  public sentenceSuccess(): void {
    this.unlock();
    if (!this.canPlay('sentence')) return;
    const notes = [440, 554.37, 659.25, 880];
    notes.forEach((n, idx) => {
      setTimeout(() => {
        if (this.ctx && this.sfxEnabled && this.activeVoices < 6) {
          this.playTone(n, 0.26, 'sine', 0.2);
        }
      }, idx * 80);
    });
  }

  /** 出牌拍桌击打声（木质闷击 + 清脆纸牌落地） */
  public tableSlam(): void {
    this.unlock();
    if (!this.canPlay('slam')) return;
    this.playNoiseBurst(0.055, 900, 0.22);
    this.playTone(155, 0.09, 'triangle', 0.28, 62);
  }

  /** 连锁再触发 / 孤注一掷 暴击双音 */
  public retriggerBoom(comboIndex = 6): void {
    this.unlock();
    if (!this.canPlay('retrigger')) return;
    const freq = this.pitchFromCombo(587.33, comboIndex);
    this.playTone(freq, 0.14, 'sawtooth', 0.12, freq * 1.06);
    this.playTone(freq * 1.5, 0.2, 'triangle', 0.22);
  }
}
