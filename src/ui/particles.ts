interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
  gravity: number;
  kind: 'mote' | 'spark' | 'leaf' | 'shard';
}

export class ParticleLayer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private particles: Particle[] = [];
  private rafId = 0;
  private lastTs = 0;
  private ambientTimer = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    this.resize();
    window.addEventListener('resize', this.resize);
    this.lastTs = performance.now();
    this.loop(this.lastTs);
  }

  public destroy(): void {
    window.removeEventListener('resize', this.resize);
    cancelAnimationFrame(this.rafId);
  }

  private resize = (): void => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  public burst(x: number, y: number, color: string, count = 14, kind: Particle['kind'] = 'spark'): void {
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
      const speed = kind === 'shard' ? 120 + Math.random() * 190 : 70 + Math.random() * 150;
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - (kind === 'leaf' ? 40 : 60),
        size: kind === 'shard' ? 5 + Math.random() * 4 : 4 + Math.random() * 4,
        color,
        alpha: 1,
        life: 0,
        maxLife: kind === 'shard' ? 0.38 : 0.45 + Math.random() * 0.35,
        gravity: kind === 'leaf' ? 90 : kind === 'shard' ? 420 : 240,
        kind,
      });
    }
  }

  public celebrate(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const colors = ['#7DE3E0', '#6EE7B7', '#22D3EE', '#E7F2F0', '#FDE68A'];
    for (let i = 0; i < 42; i++) {
      this.particles.push({
        x: w * (0.2 + Math.random() * 0.6),
        y: h * (0.2 + Math.random() * 0.25),
        vx: (Math.random() - 0.5) * 260,
        vy: -140 - Math.random() * 160,
        size: 5 + Math.random() * 5,
        color: colors[i % colors.length],
        alpha: 1,
        life: 0,
        maxLife: 0.9 + Math.random() * 0.5,
        gravity: 280,
        kind: i % 3 === 0 ? 'leaf' : 'spark',
      });
    }
  }

  private spawnAmbient(): void {
    if (this.particles.length > 60) return;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const isLeaf = Math.random() < 0.32;
    this.particles.push({
      x: Math.random() * w,
      y: isLeaf ? -10 : h * (0.1 + Math.random() * 0.6),
      vx: isLeaf ? 18 + Math.random() * 20 : 8 + Math.random() * 12,
      vy: isLeaf ? 22 + Math.random() * 22 : -4 - Math.random() * 8,
      size: isLeaf ? 5 : 3,
      color: isLeaf ? '#7DE3E0' : '#E7F2F0',
      alpha: isLeaf ? 0.45 : 0.35,
      life: 0,
      maxLife: isLeaf ? 4.5 : 3.2,
      gravity: 0,
      kind: isLeaf ? 'leaf' : 'mote',
    });
  }

  private loop = (ts: number): void => {
    const dt = Math.min(0.05, (ts - this.lastTs) / 1000);
    this.lastTs = ts;

    this.ambientTimer += dt;
    if (this.ambientTimer >= 0.45) {
      this.ambientTimer = 0;
      this.spawnAmbient();
    }

    const ctx = this.ctx;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      const t = 1 - p.life / p.maxLife;
      ctx.globalAlpha = p.alpha * t;
      ctx.fillStyle = p.color;
      // 像素感方形粒子
      ctx.fillRect(Math.round(p.x), Math.round(p.y), Math.round(p.size), Math.round(p.size));
    }
    ctx.globalAlpha = 1;
    this.rafId = requestAnimationFrame(this.loop);
  };
}
