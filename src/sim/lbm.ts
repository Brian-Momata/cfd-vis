// Lattice-Boltzmann simulation wrapper: owns the GPU buffers and pipelines,
// steps the solver, voxelizes the car, and reads forces back as Cd/Cl.

import { FORCE_SCALE, MOMENT_SCALE, initShader, stepShader, voxelShader } from './lbmShaders';
import { CAR_UNIFORM_FLOATS, packCarParams, type CarParams } from '../car/params';

export interface GridPreset {
  name: string;
  nx: number;
  ny: number;
  nz: number;
  dx: number; // meters per cell
}

export const GRID_PRESETS: GridPreset[] = [
  { name: 'Fast', nx: 144, ny: 60, nz: 60, dx: 12 / 144 },
  { name: 'Balanced', nx: 192, ny: 80, nz: 80, dx: 12 / 192 },
  { name: 'Detailed', nx: 256, ny: 104, nz: 104, dx: 12.8 / 256 },
];

export const U_LAT = 0.08; // inlet speed in lattice units
export const TAU0 = 0.5015; // base relaxation time
export const SMAG = 0.1; // Smagorinsky constant
export const RHO_AIR = 1.204; // kg/m^3
export const RAMP_STEPS = 600; // inlet speed ramps up over this many steps

export function fBufferBytes(g: GridPreset): number {
  return g.nx * g.ny * g.nz * 19 * 4;
}

export interface ForceReport {
  cd: number; // drag coefficient
  clDown: number; // downforce coefficient (positive = downforce)
  dragN: number; // Newtons at current speed
  downN: number;
  frontPct: number; // share of downforce on the front axle, 0..1
  valid: boolean;
}

export class LBMSim {
  readonly grid: GridPreset;
  readonly ncell: number;
  readonly carX0: number; // car nose world-x, meters

  fBufs: [GPUBuffer, GPUBuffer];
  maskBuf: GPUBuffer;
  macroBuf: GPUBuffer;
  private forceBuf: GPUBuffer;
  private staging: { buf: GPUBuffer; busy: boolean }[];

  private simU: [GPUBuffer, GPUBuffer]; // [accum off, accum on]
  private gridU: GPUBuffer;
  private carU: GPUBuffer;

  private stepPipe: GPUComputePipeline;
  private initPipe: GPUComputePipeline;
  private voxPipe: GPUComputePipeline;
  private stepBGs!: GPUBindGroup[][]; // [parity][accum]
  private initBGs!: [GPUBindGroup, GPUBindGroup];
  private voxBG!: GPUBindGroup;

  private device: GPUDevice;
  private parity = 0;
  private groups: number;

  // reference values for coefficients
  frontalArea = 2.0; // m^2
  private rearAxleWorld = 6.0; // m
  private wheelbase = 2.8; // m
  speedKmh = 120;

  // exponentially smoothed lattice forces
  private sFx = 0; private sFy = 0; private sMz = 0;
  private haveForces = false;
  private stepCount = 0;
  private uinCur = 0;

  constructor(device: GPUDevice, grid: GridPreset) {
    this.device = device;
    this.grid = grid;
    this.ncell = grid.nx * grid.ny * grid.nz;
    this.groups = Math.ceil(this.ncell / 64);
    this.carX0 = grid.nx * grid.dx * 0.27; // nose a bit past a quarter in

    const fBytes = this.ncell * 19 * 4;
    const mk = (size: number, usage: GPUBufferUsageFlags, label: string) =>
      device.createBuffer({ size, usage, label });

    this.fBufs = [
      mk(fBytes, GPUBufferUsage.STORAGE, 'fA'),
      mk(fBytes, GPUBufferUsage.STORAGE, 'fB'),
    ];
    this.maskBuf = mk(this.ncell * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'mask');
    this.macroBuf = mk(this.ncell * 16, GPUBufferUsage.STORAGE, 'macro');
    this.forceBuf = mk(16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST, 'forces');
    this.staging = [0, 1, 2].map((i) => ({
      buf: mk(16, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ, `force-staging-${i}`),
      busy: false,
    }));

    this.simU = [
      mk(32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'simU0'),
      mk(32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'simU1'),
    ];
    this.gridU = mk(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'gridU');
    this.carU = mk(CAR_UNIFORM_FLOATS * 4, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'carU');

    const mkPipe = (code: string, label: string) =>
      device.createComputePipeline({
        label,
        layout: 'auto',
        compute: { module: device.createShaderModule({ code, label }), entryPoint: 'main' },
      });

    this.stepPipe = mkPipe(stepShader(grid.nx, grid.ny, grid.nz), 'lbm-step');
    this.initPipe = mkPipe(initShader(grid.nx, grid.ny, grid.nz), 'lbm-init');
    this.voxPipe = mkPipe(voxelShader(grid.nx, grid.ny, grid.nz), 'voxelize');

    this.createBindGroups();
    this.writeSimUniforms();
    device.queue.writeBuffer(this.gridU, 0, new Float32Array([grid.dx, this.carX0, 0, 0]));
  }

  private createBindGroups() {
    const d = this.device;
    this.stepBGs = [0, 1].map((par) =>
      [0, 1].map((acc) =>
        d.createBindGroup({
          layout: this.stepPipe.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.fBufs[par] } },
            { binding: 1, resource: { buffer: this.fBufs[1 - par] } },
            { binding: 2, resource: { buffer: this.maskBuf } },
            { binding: 3, resource: { buffer: this.macroBuf } },
            { binding: 4, resource: { buffer: this.forceBuf } },
            { binding: 5, resource: { buffer: this.simU[acc] } },
          ],
        }),
      ),
    );
    this.initBGs = [0, 1].map((par) =>
      d.createBindGroup({
        layout: this.initPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.fBufs[par] } },
          { binding: 1, resource: { buffer: this.macroBuf } },
          { binding: 2, resource: { buffer: this.simU[0] } },
        ],
      }),
    ) as [GPUBindGroup, GPUBindGroup];
    this.voxBG = d.createBindGroup({
      layout: this.voxPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.maskBuf } },
        { binding: 1, resource: { buffer: this.fBufs[0] } },
        { binding: 2, resource: { buffer: this.fBufs[1] } },
        { binding: 3, resource: { buffer: this.gridU } },
        { binding: 4, resource: { buffer: this.carU } },
      ],
    });
  }

  private writeSimUniforms() {
    const xref = this.rearAxleWorld / this.grid.dx;
    for (const acc of [0, 1]) {
      this.device.queue.writeBuffer(
        this.simU[acc], 0,
        new Float32Array([this.uinCur, TAU0, SMAG, xref, acc, 0, 0, 0]),
      );
    }
  }

  setCar(params: CarParams, frontalArea: number) {
    this.frontalArea = Math.max(0.2, frontalArea);
    this.rearAxleWorld = this.carX0 + params.frontAxle + params.wheelbase;
    this.wheelbase = params.wheelbase;
    this.writeSimUniforms();
    this.device.queue.writeBuffer(this.carU, 0, packCarParams(params));
  }

  /** Re-voxelize the car into the mask (call after setCar). */
  voxelize() {
    const enc = this.device.createCommandEncoder({ label: 'voxelize' });
    const pass = enc.beginComputePass();
    pass.setPipeline(this.voxPipe);
    pass.setBindGroup(0, this.voxBG);
    pass.dispatchWorkgroups(this.groups);
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  /** Reset the whole flow field to uniform inflow. */
  reset() {
    const enc = this.device.createCommandEncoder({ label: 'lbm-reset' });
    enc.clearBuffer(this.maskBuf);
    const pass = enc.beginComputePass();
    pass.setPipeline(this.initPipe);
    for (const bg of this.initBGs) {
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(this.groups);
    }
    pass.end();
    this.device.queue.submit([enc.finish()]);
    this.parity = 0;
    this.sFx = 0; this.sFy = 0; this.sMz = 0;
    this.haveForces = false;
    this.stepCount = 0;
    this.uinCur = 0;
    this.writeSimUniforms();
    this.voxelize();
  }

  /** Encode `substeps` LBM steps; forces are accumulated on the last one. */
  step(substeps: number) {
    // gentle inlet ramp: avoids the impulsive-start shock
    this.stepCount += substeps;
    this.uinCur = U_LAT * Math.min(1, this.stepCount / RAMP_STEPS);
    this.writeSimUniforms();

    const enc = this.device.createCommandEncoder({ label: 'lbm-frame' });
    enc.clearBuffer(this.forceBuf);
    const pass = enc.beginComputePass();
    pass.setPipeline(this.stepPipe);
    for (let s = 0; s < substeps; s++) {
      const accum = s === substeps - 1 ? 1 : 0;
      pass.setBindGroup(0, this.stepBGs[this.parity][accum]);
      pass.dispatchWorkgroups(this.groups);
      this.parity = 1 - this.parity;
    }
    pass.end();

    const stage = this.staging.find((s) => !s.busy);
    if (stage) {
      enc.copyBufferToBuffer(this.forceBuf, 0, stage.buf, 0, 16);
    }
    this.device.queue.submit([enc.finish()]);

    if (stage) {
      stage.busy = true;
      stage.buf.mapAsync(GPUMapMode.READ).then(() => {
        const v = new Int32Array(stage.buf.getMappedRange());
        const fx = v[0] / FORCE_SCALE;
        const fy = v[1] / FORCE_SCALE;
        const mz = v[3] / MOMENT_SCALE;
        stage.buf.unmap();
        stage.busy = false;
        const a = this.haveForces ? 0.06 : 1;
        this.sFx += (fx - this.sFx) * a;
        this.sFy += (fy - this.sFy) * a;
        this.sMz += (mz - this.sMz) * a;
        this.haveForces = true;
      }).catch((err: unknown) => {
        console.warn('force readback failed:', err);
        stage.busy = false;
      });
    }
  }

  forces(): ForceReport {
    if (!this.haveForces) {
      return { cd: 0, clDown: 0, dragN: 0, downN: 0, frontPct: 0.5, valid: false };
    }
    const aLat = this.frontalArea / (this.grid.dx * this.grid.dx);
    const uRef = Math.max(this.uinCur, 0.02);
    const q = 0.5 * uRef * uRef * aLat;
    const cd = this.sFx / q;
    const down = -this.sFy;
    const clDown = down / q;

    // front-axle downforce from the pitching moment about the rear axle;
    // balance is meaningless when total downforce is near zero
    const wbLat = this.wheelbase / this.grid.dx;
    const downFront = this.sMz / wbLat;
    const frontPct = clDown > 0.05
      ? Math.min(1.5, Math.max(-0.5, downFront / down))
      : NaN;

    const uPhys = this.speedKmh / 3.6;
    const cF = RHO_AIR * this.grid.dx * this.grid.dx * (uPhys / U_LAT) * (uPhys / U_LAT);
    return {
      cd, clDown,
      dragN: this.sFx * cF,
      downN: down * cF,
      frontPct,
      valid: true,
    };
  }

  destroy() {
    for (const b of [...this.fBufs, this.maskBuf, this.macroBuf, this.forceBuf,
      ...this.simU, this.gridU, this.carU]) b.destroy();
    for (const s of this.staging) s.buf.destroy();
  }
}
