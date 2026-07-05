// GPU particle streaks advected through the simulated velocity field.

import { particleComputeShader } from './shaders';
import type { LBMSim } from '../sim/lbm';

export const MAX_PARTICLES = 16384;

export class Particles {
  count = 6000;
  posBuf: GPUBuffer;
  velBuf: GPUBuffer;

  private device: GPUDevice;
  private uni: GPUBuffer;
  private pipe: GPUComputePipeline;
  private bg!: GPUBindGroup;
  private frame = 0;

  constructor(device: GPUDevice) {
    this.device = device;
    // pos.w (life) starts at 0 -> every particle respawns on first update
    this.posBuf = device.createBuffer({
      size: MAX_PARTICLES * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      label: 'particle-pos',
    });
    this.velBuf = device.createBuffer({
      size: MAX_PARTICLES * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      label: 'particle-vel',
    });
    this.uni = device.createBuffer({
      size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'particle-uni',
    });
    this.pipe = device.createComputePipeline({
      label: 'particle-advect',
      layout: 'auto',
      compute: {
        module: device.createShaderModule({ code: particleComputeShader, label: 'particle-advect' }),
        entryPoint: 'main',
      },
    });
  }

  bindSim(sim: LBMSim) {
    this.bg = this.device.createBindGroup({
      layout: this.pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.posBuf } },
        { binding: 1, resource: { buffer: this.velBuf } },
        { binding: 2, resource: { buffer: sim.macroBuf } },
        { binding: 3, resource: { buffer: sim.maskBuf } },
        { binding: 4, resource: { buffer: this.uni } },
      ],
    });
    // reset all particles
    this.device.queue.writeBuffer(this.posBuf, 0, new Float32Array(MAX_PARTICLES * 4));
  }

  update(sim: LBMSim, uLat: number, dt: number) {
    this.frame++;
    const g = sim.grid;
    this.device.queue.writeBuffer(this.uni, 0, new Float32Array([
      g.nx, g.ny, g.nz, g.dx,
      this.count, this.frame * 7919, Math.min(dt, 0.05), uLat,
    ]));
    const enc = this.device.createCommandEncoder({ label: 'particles' });
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pipe);
    pass.setBindGroup(0, this.bg);
    pass.dispatchWorkgroups(Math.ceil(this.count / 64));
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }
}
