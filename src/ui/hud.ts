// Results readout: live coefficients, forces in Newtons, history sparkline.

import type { ForceReport } from '../sim/lbm';

export interface SavedSnapshot {
  label: string;
  cd: number;
  clDown: number;
}

export class Hud {
  private cdEl: HTMLElement;
  private clEl: HTMLElement;
  private balEl: HTMLElement;
  private forcesEl: HTMLElement;
  private statusEl: HTMLElement;
  private compareEl: HTMLElement;
  private chart: HTMLCanvasElement;
  private cdHist: number[] = [];
  private clHist: number[] = [];

  constructor(root: HTMLElement) {
    root.innerHTML = `
      <h1>VIRTUAL WIND TUNNEL</h1>
      <div class="coeffs">
        <div class="coeff"><div class="label">Cd (drag)</div><div class="value drag" data-id="cd">–</div></div>
        <div class="coeff"><div class="label">Cl (down)</div><div class="value down" data-id="cl">–</div></div>
        <div class="coeff"><div class="label">Front bal.</div><div class="value bal" data-id="bal">–</div></div>
      </div>
      <div class="forces" data-id="forces"></div>
      <canvas width="230" height="46"></canvas>
      <div class="status" data-id="compare"></div>
      <div class="status" data-id="status"></div>
      <div class="note">Numbers are comparative, not wind-tunnel absolute —
        trends between setups are what to trust.</div>
    `;
    const q = (id: string) => root.querySelector(`[data-id="${id}"]`) as HTMLElement;
    this.cdEl = q('cd');
    this.clEl = q('cl');
    this.balEl = q('bal');
    this.forcesEl = q('forces');
    this.statusEl = q('status');
    this.compareEl = q('compare');
    this.chart = root.querySelector('canvas')!;
  }

  update(f: ForceReport, speedKmh: number) {
    if (!f.valid) {
      this.cdEl.textContent = '–';
      this.clEl.textContent = '–';
      this.balEl.textContent = '–';
      this.forcesEl.textContent = 'converging…';
      return;
    }
    this.cdEl.textContent = f.cd.toFixed(3);
    this.clEl.textContent = f.clDown.toFixed(3);
    this.balEl.textContent = Number.isNaN(f.frontPct) ? '–' : `${Math.round(f.frontPct * 100)}%`;
    const lift = f.downN < 0;
    this.forcesEl.textContent =
      `@ ${speedKmh} km/h:  drag ${f.dragN.toFixed(0)} N · ` +
      (lift ? `LIFT ${(-f.downN).toFixed(0)} N` : `downforce ${f.downN.toFixed(0)} N`);

    this.cdHist.push(f.cd);
    this.clHist.push(f.clDown);
    if (this.cdHist.length > 230) { this.cdHist.shift(); this.clHist.shift(); }
    this.drawChart();
  }

  setStatus(text: string) {
    this.statusEl.textContent = text;
  }

  setCompare(snaps: SavedSnapshot[]) {
    this.compareEl.textContent = snaps.length
      ? snaps.map((s) => `${s.label}: Cd ${s.cd.toFixed(3)} · Cl ${s.clDown.toFixed(3)}`).join('   ')
      : '';
  }

  private drawChart() {
    const ctx = this.chart.getContext('2d')!;
    const w = this.chart.width, h = this.chart.height;
    ctx.clearRect(0, 0, w, h);
    const series = [
      { data: this.cdHist, color: '#f4a261' },
      { data: this.clHist, color: '#6bc5f0' },
    ];
    let min = Infinity, max = -Infinity;
    for (const s of series) for (const v of s.data) { min = Math.min(min, v); max = Math.max(max, v); }
    if (!isFinite(min)) return;
    const pad = Math.max(0.05, (max - min) * 0.1);
    min -= pad; max += pad;
    for (const s of series) {
      ctx.beginPath();
      s.data.forEach((v, i) => {
        const x = (i / 229) * w;
        const y = h - ((v - min) / (max - min)) * h;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }
}
