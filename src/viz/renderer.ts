// WebGPU renderer: sky, ground, car mesh, flow slice, particle streaks.

import { carShader, groundShader, particleRenderShader, skyShader, sliceShader } from './shaders';
import type { CarMesh } from '../car/mesher';
import type { LBMSim } from '../sim/lbm';
import type { OrbitCamera } from '../camera';
import type { Particles } from './particles';

export interface VizOptions {
  sliceMode: 'off' | 'z' | 'y';
  slicePos: number; // meters (z offset or height depending on mode)
  sliceField: 'velocity' | 'pressure';
  carMode: 'paint' | 'pressure';
  particles: boolean;
}

// MSAA sample count; ?msaa=0 forces single-sample (workaround for drivers
// whose compositor chokes on multisample resolve into the swapchain)
const SAMPLES = new URLSearchParams(location.search).get('msaa') === '0' ? 1 : 4;

export class Renderer {
  private device: GPUDevice;
  private ctx: GPUCanvasContext;
  private format: GPUTextureFormat;
  private canvas: HTMLCanvasElement;

  private msaa!: GPUTexture;
  private depth!: GPUTexture;

  private sceneU: GPUBuffer;
  private vizU: GPUBuffer;

  private skyPipe: GPURenderPipeline;
  private groundPipe: GPURenderPipeline;
  private carPipe: GPURenderPipeline;
  private slicePipe: GPURenderPipeline;
  private particlePipe: GPURenderPipeline;

  private groundBG: GPUBindGroup;
  private carBG!: GPUBindGroup;
  private sliceBG!: GPUBindGroup;
  private particleBG!: GPUBindGroup;

  private carVB: GPUBuffer | null = null;
  private carNB: GPUBuffer | null = null;
  private carIB: GPUBuffer | null = null;
  private carIndexCount = 0;

  // Offscreen mode renders into a texture instead of the canvas swapchain.
  // Used by automated tests (headless Chrome can't present WebGPU frames
  // without breaking buffer readbacks) — see snapshot().
  private offscreen: boolean;
  private offTex: GPUTexture | null = null;

  constructor(device: GPUDevice, canvas: HTMLCanvasElement, format: GPUTextureFormat, offscreen = false) {
    this.device = device;
    this.canvas = canvas;
    this.format = format;
    this.offscreen = offscreen;
    this.ctx = canvas.getContext('webgpu')!;
    if (!offscreen) this.ctx.configure({ device, format, alphaMode: 'opaque' });

    this.sceneU = device.createBuffer({
      size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'sceneU',
    });
    this.vizU = device.createBuffer({
      size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'vizU',
    });

    const mod = (code: string, label: string) => device.createShaderModule({ code, label });
    const depthState: GPUDepthStencilState = {
      format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less',
    };
    const target: GPUColorTargetState = { format };
    const blendTarget: GPUColorTargetState = {
      format,
      blend: {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
      },
    };

    this.skyPipe = device.createRenderPipeline({
      label: 'sky', layout: 'auto',
      vertex: { module: mod(skyShader, 'sky'), entryPoint: 'vs' },
      fragment: { module: mod(skyShader, 'sky'), entryPoint: 'fs', targets: [target] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { ...depthState, depthWriteEnabled: false, depthCompare: 'less-equal' },
      multisample: { count: SAMPLES },
    });

    this.groundPipe = device.createRenderPipeline({
      label: 'ground', layout: 'auto',
      vertex: { module: mod(groundShader, 'ground'), entryPoint: 'vs' },
      fragment: { module: mod(groundShader, 'ground'), entryPoint: 'fs', targets: [target] },
      primitive: { topology: 'triangle-strip' },
      depthStencil: depthState,
      multisample: { count: SAMPLES },
    });
    this.groundBG = device.createBindGroup({
      layout: this.groundPipe.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.sceneU } }],
    });

    this.carPipe = device.createRenderPipeline({
      label: 'car', layout: 'auto',
      vertex: {
        module: mod(carShader, 'car'), entryPoint: 'vs',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
        ],
      },
      fragment: { module: mod(carShader, 'car'), entryPoint: 'fs', targets: [target] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: depthState,
      multisample: { count: SAMPLES },
    });

    this.slicePipe = device.createRenderPipeline({
      label: 'slice', layout: 'auto',
      vertex: { module: mod(sliceShader, 'slice'), entryPoint: 'vs' },
      fragment: { module: mod(sliceShader, 'slice'), entryPoint: 'fs', targets: [blendTarget] },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
      depthStencil: { ...depthState, depthWriteEnabled: false },
      multisample: { count: SAMPLES },
    });

    this.particlePipe = device.createRenderPipeline({
      label: 'particles', layout: 'auto',
      vertex: { module: mod(particleRenderShader, 'particles'), entryPoint: 'vs' },
      fragment: { module: mod(particleRenderShader, 'particles'), entryPoint: 'fs', targets: [blendTarget] },
      primitive: { topology: 'line-list' },
      depthStencil: { ...depthState, depthWriteEnabled: false },
      multisample: { count: SAMPLES },
    });

    this.resize();
  }

  /** (Re)create bind groups that reference sim buffers. Call on sim rebuild. */
  bindSim(sim: LBMSim, particles: Particles) {
    this.carBG = this.device.createBindGroup({
      layout: this.carPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.sceneU } },
        { binding: 1, resource: { buffer: this.vizU } },
        { binding: 2, resource: { buffer: sim.macroBuf } },
      ],
    });
    this.sliceBG = this.device.createBindGroup({
      layout: this.slicePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.sceneU } },
        { binding: 1, resource: { buffer: this.vizU } },
        { binding: 2, resource: { buffer: sim.macroBuf } },
      ],
    });
    this.particleBG = this.device.createBindGroup({
      layout: this.particlePipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.sceneU } },
        { binding: 1, resource: { buffer: particles.posBuf } },
        { binding: 2, resource: { buffer: particles.velBuf } },
      ],
    });
  }

  updateCarMesh(mesh: CarMesh) {
    this.carVB?.destroy();
    this.carNB?.destroy();
    this.carIB?.destroy();
    const d = this.device;
    const mk = (data: Float32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>, usage: GPUBufferUsageFlags) => {
      const buf = d.createBuffer({ size: Math.max(4, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
      d.queue.writeBuffer(buf, 0, data);
      return buf;
    };
    this.carVB = mk(mesh.positions, GPUBufferUsage.VERTEX);
    this.carNB = mk(mesh.normals, GPUBufferUsage.VERTEX);
    this.carIB = mk(mesh.indices, GPUBufferUsage.INDEX);
    this.carIndexCount = mesh.indexCount;
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(8, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(8, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width === w && this.canvas.height === h && this.depth) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.msaa?.destroy();
    this.depth?.destroy();
    if (SAMPLES > 1) {
      this.msaa = this.device.createTexture({
        size: [w, h], sampleCount: SAMPLES, format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT, label: 'msaa',
      });
    }
    this.depth = this.device.createTexture({
      size: [w, h], sampleCount: SAMPLES, format: 'depth24plus',
      usage: GPUTextureUsage.RENDER_ATTACHMENT, label: 'depth',
    });
    if (this.offscreen) {
      this.offTex?.destroy();
      this.offTex = this.device.createTexture({
        size: [w, h], format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
        label: 'offscreen',
      });
    }
  }

  /** Read back the offscreen frame as a PNG data URL (test mode only). */
  async snapshot(): Promise<string> {
    if (!this.offTex) return '';
    const w = this.offTex.width, h = this.offTex.height;
    const bpr = Math.ceil((w * 4) / 256) * 256;
    const buf = this.device.createBuffer({
      size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const enc = this.device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: this.offTex }, { buffer: buf, bytesPerRow: bpr }, [w, h]);
    this.device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(buf.getMappedRange());
    const img = new ImageData(w, h);
    const bgra = this.format.startsWith('bgra');
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = y * bpr + x * 4;
        const d = (y * w + x) * 4;
        img.data[d] = src[bgra ? s + 2 : s];
        img.data[d + 1] = src[s + 1];
        img.data[d + 2] = src[bgra ? s : s + 2];
        img.data[d + 3] = 255;
      }
    }
    buf.unmap();
    buf.destroy();
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    cv.getContext('2d')!.putImageData(img, 0, 0);
    return cv.toDataURL('image/png');
  }

  /** Diagnostic: max RGB channel value of the offscreen frame (offscreen mode only). */
  async readMaxPixel(): Promise<number> {
    if (!this.offTex) return -1;
    const w = this.offTex.width, h = this.offTex.height;
    const bpr = Math.ceil((w * 4) / 256) * 256;
    const buf = this.device.createBuffer({
      size: bpr * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const enc = this.device.createCommandEncoder();
    enc.copyTextureToBuffer({ texture: this.offTex }, { buffer: buf, bytesPerRow: bpr }, [w, h]);
    this.device.queue.submit([enc.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const px = new Uint8Array(buf.getMappedRange());
    let peak = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = y * bpr + x * 4;
        peak = Math.max(peak, px[s], px[s + 1], px[s + 2]);
      }
    }
    buf.unmap();
    buf.destroy();
    return peak;
  }

  draw(camera: OrbitCamera, sim: LBMSim, opts: VizOptions, uLat: number, particleCount: number, time: number) {
    this.resize();
    const d = this.device;

    const scene = new Float32Array(24);
    scene.set(camera.viewProj(), 0);
    scene.set(camera.eye(), 16);
    scene.set([-0.4, 0.75, -0.5, 0], 20); // sun roughly from the default camera side
    d.queue.writeBuffer(this.sceneU, 0, scene);

    const g = sim.grid;
    const viz = new Float32Array(12);
    viz.set([g.nx, g.ny, g.nz, g.dx], 0);
    viz.set([
      opts.sliceMode === 'y' ? 1 : 0,
      opts.slicePos,
      opts.sliceField === 'pressure' ? 1 : 0,
      uLat,
    ], 4);
    viz.set([opts.carMode === 'pressure' ? 1 : 0, sim.carX0, time, 0], 8);
    d.queue.writeBuffer(this.vizU, 0, viz);

    const enc = d.createCommandEncoder({ label: 'render' });
    const pass = enc.beginRenderPass({
      colorAttachments: [{
        view: SAMPLES > 1
          ? this.msaa.createView()
          : (this.offscreen ? this.offTex!.createView() : this.ctx.getCurrentTexture().createView()),
        resolveTarget: SAMPLES > 1
          ? (this.offscreen ? this.offTex!.createView() : this.ctx.getCurrentTexture().createView())
          : undefined,
        loadOp: 'clear',
        storeOp: SAMPLES > 1 ? 'discard' : 'store',
        clearValue: { r: 0.055, g: 0.068, b: 0.09, a: 1 },
      }],
      depthStencilAttachment: {
        view: this.depth.createView(),
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
        depthClearValue: 1,
      },
    });

    pass.setPipeline(this.skyPipe);
    pass.draw(3);

    pass.setPipeline(this.groundPipe);
    pass.setBindGroup(0, this.groundBG);
    pass.draw(4);

    if (this.carVB && this.carIndexCount > 0) {
      pass.setPipeline(this.carPipe);
      pass.setBindGroup(0, this.carBG);
      pass.setVertexBuffer(0, this.carVB);
      pass.setVertexBuffer(1, this.carNB!);
      pass.setIndexBuffer(this.carIB!, 'uint32');
      pass.drawIndexed(this.carIndexCount);
    }

    if (opts.sliceMode !== 'off') {
      pass.setPipeline(this.slicePipe);
      pass.setBindGroup(0, this.sliceBG);
      pass.draw(4);
    }

    if (opts.particles) {
      pass.setPipeline(this.particlePipe);
      pass.setBindGroup(0, this.particleBG);
      pass.draw(particleCount * 2);
    }

    pass.end();
    d.queue.submit([enc.finish()]);
  }
}
