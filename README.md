# Virtual Wind Tunnel

An interactive, in-browser CFD playground for car aerodynamics. Everything runs
on your own GPU via WebGPU — no server, no accounts, nothing to pay for.

![screenshot](docs/screenshot.png)

## What it does

- **Real-time 3D flow simulation** around a parametric car: a D3Q19
  lattice-Boltzmann solver with a Smagorinsky LES turbulence model, moving
  ground plane, and momentum-exchange force measurement.
- **Editable car**: presets (Sedan, GT, Open-wheeler) plus ~25 sliders — ride
  height, rake, diffuser start/angle, splitter, rear wing (chord/span/AOA/
  camber/height), body proportions, greenhouse shape, wheels. The car reshapes
  and the flow adapts live while you drag.
- **Visualization**: velocity/pressure slice planes (side or top view), smoke
  streak particles, surface pressure coloring on the body, live Cd / downforce
  coefficient / front-balance readout with history chart and force values in
  Newtons at your chosen speed.
- **A/B setups**: save two configurations and compare their numbers.

## Honesty note

This is a qualitative tool. The grid is far too coarse to resolve boundary
layers, so absolute numbers are ballpark at best — the point is comparing
setups. Verified so far: stable long runs, drag positive and bluff-body-sized,
plain sedan ≈ zero lift, adding wing + splitter + steep diffuser ≈ +0.9 to the
downforce coefficient, and a realistic-looking turbulent wake. Small changes
(a few degrees of wing angle) need the Balanced or Detailed grid to rise above
the simulation's natural force fluctuation — give the readout ~10 s to settle
after a change, and use the history chart to compare.

## Run it

```sh
npm install
npm run dev
```

Open the printed URL (http://localhost:5173) in **Chrome or Edge** (or Firefox
141+). WebGPU needs a working GPU; the app shows a diagnostic screen if it
can't start. On WSL2, run the dev server in WSL and open the browser on
Windows — localhost forwarding just works.

## Controls

- **Left-drag** orbit · **right/shift-drag** pan · **wheel** zoom
- Panel on the right: tunnel speed & sim resolution, car parameters,
  visualization toggles, setup save/load.
- "Sim detail" presets trade resolution for speed. If the frame rate tanks,
  drop to Fast.

## Hidden URL flags (for testing / weak machines)

- `?grid=tiny` — adds a very coarse grid preset (auto-selected)
- `?bench=3000` — headless physics benchmark: runs N solver steps flat out and
  logs coefficients to the console
- `?offscreen=1` — renders to an offscreen texture (used by the automated
  smoke test; also exposes `window.__snap()` / `window.__pause()`)

## Architecture

```
src/
  car/field.ts        analytic car shape (positive inside), mirrored in
  car/fieldWGSL.ts    WGSL so the GPU voxelizes the car directly
  car/mesher.ts       surface-nets isosurface -> display mesh + frontal area
  sim/lbmShaders.ts   D3Q19 LBM compute shaders (stream+collide, LES,
                      boundaries, momentum-exchange forces, voxelizer)
  sim/lbm.ts          buffers, pipelines, force readback -> Cd/Cl/balance
  viz/                WebGPU renderer: car, ground, slice planes, particles
  ui/                 Tweakpane panel + HUD readout
```

The solver stores post-collision distributions in two ping-pong buffers
(SoA layout) and fuses streaming + collision in one dispatch. The car is an
analytic implicit function evaluated per lattice cell on the GPU, so geometry
edits re-voxelize in a single ~1 ms compute pass.
