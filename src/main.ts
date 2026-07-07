import './style.css';
import { initGPU, showFatal } from './gpu';
import { OrbitCamera } from './camera';
import { DEFAULT_PRESET, PRESETS } from './car/presets';
import { cloneParams } from './car/params';
import { buildCarMesh } from './car/mesher';
import { GRID_PRESETS, LBMSim, U_LAT, fBufferBytes, type GridPreset } from './sim/lbm';
import { Renderer } from './viz/renderer';
import { MAX_PARTICLES, Particles } from './viz/particles';
import { Hud } from './ui/hud';
import { buildPanel, type TunnelSettings, type VizSettings } from './ui/panel';
import { exportJSON, loadSetup, saveSetup, snapshots } from './state/setups';

async function start() {
  if (new URLSearchParams(location.search).get('nogpu') === '1') {
    showFatal('Diagnostic mode (?nogpu=1): WebGPU was NOT initialized. ' +
      'If you can read this, the page itself renders fine and the black screen ' +
      'is caused by creating the WebGPU device on this GPU driver.');
    return;
  }
  const gpu = await initGPU();
  const { device, format } = gpu;

  const canvas = document.getElementById('viewport') as HTMLCanvasElement;
  const camera = new OrbitCamera(canvas);
  const hud = new Hud(document.getElementById('hud')!);
  hud.setCompare(snapshots());

  const grids = GRID_PRESETS.filter((g) => fBufferBytes(g) <= gpu.maxStorage);
  // hidden low-res mode for automated tests / very weak GPUs: ?grid=tiny
  if (new URLSearchParams(location.search).get('grid') === 'tiny') {
    grids.unshift({ name: 'Tiny', nx: 96, ny: 40, nz: 40, dx: 12 / 96 });
  }
  const search = new URLSearchParams(location.search);
  const car = cloneParams(PRESETS[search.get('preset') ?? DEFAULT_PRESET] ?? PRESETS[DEFAULT_PRESET]);
  const aoaOverride = search.get('aoa');
  if (aoaOverride !== null) car.wingAoaDeg = Number(aoaOverride);
  // integrated GPUs get the lighter default grid
  const vendor = gpu.adapter.info?.vendor ?? '';
  const igpu = /intel|arm|qualcomm|apple/i.test(vendor);
  const tunnel: TunnelSettings = {
    speedKmh: 120,
    resolution: grids[0].name === 'Tiny' ? 'Tiny' : (igpu ? 'Fast' : 'Balanced'),
    paused: false,
  };
  const viz: VizSettings = {
    sliceMode: 'z', slicePos: 0, sliceField: 'velocity',
    carMode: 'paint', particles: true, particleCount: 6000,
  };

  let sim = new LBMSim(device, grids.find((g) => g.name === tunnel.resolution) ?? grids[grids.length - 1]);
  const particles = new Particles(device);
  const offscreen = new URLSearchParams(location.search).get('offscreen') === '1';
  const renderer = new Renderer(device, canvas, format, offscreen);
  if (offscreen) {
    const w = window as unknown as Record<string, unknown>;
    w.__snap = () => renderer.snapshot();
    w.__pause = (v: boolean) => { tunnel.paused = v; };
  }

  const connectSim = () => {
    renderer.bindSim(sim, particles);
    particles.bindSim(sim);
    camera.target[0] = sim.carX0 + car.length * 0.5;
  };

  // Mesh rebuilds are CPU-heavy, so debounce them; voxelization (what the
  // simulation sees) is a cheap GPU pass and runs on every change.
  let meshTimer = 0;
  let lastArea = 2.0;
  const rebuildMesh = () => {
    const mesh = buildCarMesh(car);
    lastArea = mesh.frontalArea;
    renderer.updateCarMesh(mesh);
    sim.setCar(car, lastArea);
    sim.voxelize();
  };
  const onCarChange = () => {
    sim.setCar(car, lastArea);
    sim.voxelize();
    clearTimeout(meshTimer);
    meshTimer = window.setTimeout(rebuildMesh, 90);
  };

  const applySpeed = () => { sim.speedKmh = tunnel.speedKmh; };

  const rebuildSim = (grid: GridPreset) => {
    sim.destroy();
    sim = new LBMSim(device, grid);
    applySpeed();
    rebuildMesh();
    sim.reset();
    connectSim();
  };

  const pane = buildPanel(
    document.getElementById('pane-container')!, car, tunnel, viz, grids,
    {
      onCarChange,
      onPreset: (name) => {
        Object.assign(car, PRESETS[name]);
        pane.refresh();
        rebuildMesh();
      },
      onTunnelChange: applySpeed,
      onResolution: (name) => {
        const g = grids.find((gr) => gr.name === name);
        if (g) rebuildSim(g);
      },
      onReset: () => sim.reset(),
      onVizChange: () => {
        particles.count = Math.min(MAX_PARTICLES, Math.round(viz.particleCount));
      },
      onSave: (slot) => {
        const f = sim.forces();
        saveSetup(slot, car, f.cd, f.clDown);
        hud.setCompare(snapshots());
      },
      onLoad: (slot) => {
        const s = loadSetup(slot);
        if (!s) return;
        Object.assign(car, s.params);
        pane.refresh();
        rebuildMesh();
      },
      onExport: () => {
        navigator.clipboard.writeText(exportJSON(car));
        hud.setStatus('setup JSON copied to clipboard');
      },
    },
  );

  applySpeed();
  rebuildMesh();
  sim.reset();
  connectSim();
  device.queue.onSubmittedWorkDone().then(() =>
    console.log(`init+voxelize GPU work done at ${performance.now().toFixed(0)}ms`));

  window.addEventListener('resize', () => renderer.resize());

  // ---- headless physics benchmark: ?bench=N runs N steps flat out ----
  const benchSteps = Number(new URLSearchParams(location.search).get('bench') ?? 0);
  if (benchSteps > 0) {
    const w = window as unknown as Record<string, unknown>;
    w.__benchDone = false;
    (async () => {
      const chunk = 25;
      for (let done = 0; done < benchSteps; done += chunk) {
        sim.step(chunk);
        await device.queue.onSubmittedWorkDone();
        const f = sim.forces();
        if (done % 200 === 0 || done + chunk >= benchSteps) {
          hud.update(f, tunnel.speedKmh);
          hud.setStatus(`bench ${done + chunk}/${benchSteps}`);
          console.log(`bench ${done + chunk}: Cd=${f.cd.toFixed(3)} ClDown=${f.clDown.toFixed(3)} front=${(f.frontPct * 100).toFixed(0)}%`);
        }
      }
      renderer.draw(camera, sim, viz, U_LAT, particles.count, 0);
      w.__benchDone = true;
    })();
    return;
  }

  // One-shot probe: render the same scene into an offscreen texture and read
  // the pixels back. Distinguishes "shaders output black" from "the image is
  // fine but never reaches the screen" — neither raises a validation error.
  const runDiagProbe = async () => {
    try {
      const probe = new Renderer(device, document.createElement('canvas'), format, true);
      probe.draw(camera, sim, {
        sliceMode: 'off', slicePos: 0, sliceField: 'velocity',
        carMode: 'paint', particles: false,
      }, U_LAT, 0, 0);
      const peak = await probe.readMaxPixel();
      if (peak > 24) {
        console.log(`diag: offscreen probe looks good (peak channel ${peak}/255). ` +
          'Rendering works — if the canvas is black, the swapchain/compositor is dropping the frame.');
      } else {
        console.error(`diag: offscreen probe is black too (peak channel ${peak}/255). ` +
          'The shaders produce no output on this driver.');
      }
    } catch (e) {
      console.error('diag: offscreen probe failed:', e);
    }
  };

  // ---- main loop with adaptive substeps ----
  let substeps = 4;
  let lastT = performance.now();
  let frame = 0;
  let emaDt = 16;
  let gpuBusy = false; // backpressure: don't queue new work faster than the GPU drains it

  const loop = (t: number) => {
    const dt = Math.min(100, t - lastT);
    lastT = t;
    emaDt += (dt - emaDt) * 0.08;
    frame++;

    if (gpuBusy) {
      requestAnimationFrame(loop);
      return;
    }

    if (!tunnel.paused) {
      sim.step(substeps);
      if (viz.particles) particles.update(sim, U_LAT, dt / 1000);
      if (frame % 20 === 0) {
        if (emaDt < 15 && substeps < 10) substeps++;
        else if (emaDt > 26 && substeps > 1) substeps--;
      }
    }

    const fr = frame;
    if (fr <= 3) device.pushErrorScope('validation');
    renderer.draw(camera, sim, viz, U_LAT, particles.count, t / 1000);
    if (fr <= 3) {
      device.popErrorScope().then((err) => {
        if (err) console.error(`render frame ${fr} validation error:`, err.message);
        else if (fr === 1) {
          console.log('first render frame submitted cleanly,',
            `canvas ${canvas.width}x${canvas.height}`);
          void runDiagProbe();
        }
      });
    }
    gpuBusy = true;
    device.queue.onSubmittedWorkDone().then(() => { gpuBusy = false; });

    if (frame % 8 === 0) {
      hud.update(sim.forces(), tunnel.speedKmh);
      const g = sim.grid;
      hud.setStatus(
        `${(1000 / emaDt).toFixed(0)} fps · ${substeps} steps/frame · ` +
        `${g.nx}×${g.ny}×${g.nz} (${((g.nx * g.ny * g.nz) / 1e6).toFixed(1)}M cells)`,
      );
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

start().catch((e: unknown) => {
  console.error(e);
  showFatal(e instanceof Error ? e.message : String(e));
});
