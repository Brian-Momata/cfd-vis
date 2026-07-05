// Tweakpane control panel: tunnel settings, car parameters, visualization.

import { Pane } from 'tweakpane';
import type { CarParams } from '../car/params';
import { PRESETS } from '../car/presets';
import type { GridPreset } from '../sim/lbm';
import type { VizOptions } from '../viz/renderer';

export interface TunnelSettings {
  speedKmh: number;
  resolution: string;
  paused: boolean;
}

export interface VizSettings extends VizOptions {
  particleCount: number;
}

export interface PanelCallbacks {
  onCarChange: () => void;
  onPreset: (name: string) => void;
  onTunnelChange: () => void;
  onResolution: (name: string) => void;
  onReset: () => void;
  onVizChange: () => void;
  onSave: (slot: 'A' | 'B') => void;
  onLoad: (slot: 'A' | 'B') => void;
  onExport: () => void;
}

export function buildPanel(
  container: HTMLElement,
  car: CarParams,
  tunnel: TunnelSettings,
  viz: VizSettings,
  grids: GridPreset[],
  cb: PanelCallbacks,
): Pane {
  const pane = new Pane({ container, title: 'Controls' });
  const view = { preset: 'Sedan', wing: car.wingOn > 0.5 };

  // ---- tunnel ----
  const ft = pane.addFolder({ title: 'Wind Tunnel', expanded: true });
  ft.addBinding(tunnel, 'speedKmh', { label: 'speed (km/h)', min: 30, max: 300, step: 5 })
    .on('change', cb.onTunnelChange);
  ft.addBinding(tunnel, 'resolution', {
    label: 'sim detail',
    options: Object.fromEntries(grids.map((g) => [g.name, g.name])),
  }).on('change', (ev) => cb.onResolution(ev.value));
  ft.addBinding(tunnel, 'paused', { label: 'pause' });
  ft.addButton({ title: 'Reset flow' }).on('click', cb.onReset);

  // ---- car ----
  const fc = pane.addFolder({ title: 'Car', expanded: true });
  fc.addBinding(view, 'preset', {
    label: 'preset',
    options: Object.fromEntries(Object.keys(PRESETS).map((k) => [k, k])),
  }).on('change', (ev) => {
    cb.onPreset(ev.value);
    view.wing = car.wingOn > 0.5;
    pane.refresh();
  });

  const num = (f: ReturnType<Pane['addFolder']>, key: keyof CarParams, label: string,
    min: number, max: number, step = 0.005) =>
    f.addBinding(car, key, { label, min, max, step }).on('change', cb.onCarChange);

  const fs = fc.addFolder({ title: 'Stance & size', expanded: true });
  num(fs, 'rideF', 'ride height F', 0.03, 0.35);
  num(fs, 'rideR', 'ride height R', 0.03, 0.4);
  num(fs, 'length', 'length', 3.2, 5.6, 0.02);
  num(fs, 'width', 'width', 0.9, 2.2, 0.01);

  const fb = fc.addFolder({ title: 'Body shape', expanded: false });
  num(fb, 'noseTopH', 'nose height', 0.25, 0.9);
  num(fb, 'hoodH', 'hood height', 0.5, 1.2);
  num(fb, 'deckH', 'deck height', 0.5, 1.3);
  num(fb, 'tailH', 'tail height', 0.4, 1.3);
  num(fb, 'roofH', 'roof height', 0.8, 1.8);
  num(fb, 'cabinStart', 'cabin start', 0.15, 0.6);
  num(fb, 'cabinEnd', 'cabin end', 0.5, 0.95);
  num(fb, 'windshieldLen', 'windshield slope', 0.04, 0.3);
  num(fb, 'rearWindowLen', 'rear window slope', 0.04, 0.35);
  num(fb, 'cabinWidth', 'cabin width', 0.5, 0.98);
  num(fb, 'bodyP', 'boxiness', 1.8, 5, 0.05);
  num(fb, 'noseLift', 'bumper lift', 0, 0.25);

  const fu = fc.addFolder({ title: 'Underbody & diffuser', expanded: true });
  num(fu, 'diffStart', 'diffuser start', 0.6, 0.98);
  num(fu, 'diffAngleDeg', 'diffuser angle°', 0, 20, 0.25);
  num(fu, 'splitterLen', 'splitter length', 0, 0.4);

  const fw = fc.addFolder({ title: 'Rear wing', expanded: true });
  fw.addBinding(view, 'wing', { label: 'fitted' }).on('change', (ev) => {
    car.wingOn = ev.value ? 1 : 0;
    cb.onCarChange();
  });
  num(fw, 'wingAoaDeg', 'angle of attack°', 0, 25, 0.25);
  num(fw, 'wingChord', 'chord', 0.12, 0.5);
  num(fw, 'wingSpan', 'span', 0.6, 2.0);
  num(fw, 'wingHeight', 'height', 0.6, 1.6);
  num(fw, 'wingCamber', 'camber', 0, 0.15, 0.002);

  const fwh = fc.addFolder({ title: 'Wheels', expanded: false });
  num(fwh, 'wheelR', 'radius', 0.24, 0.42);
  num(fwh, 'wheelW', 'width', 0.15, 0.45);
  num(fwh, 'frontAxle', 'front axle pos', 0.5, 1.4, 0.01);
  num(fwh, 'wheelbase', 'wheelbase', 2.2, 3.6, 0.01);
  num(fwh, 'trackHalf', 'track / 2', 0.5, 1.0, 0.005);

  // ---- visualization ----
  const fv = pane.addFolder({ title: 'Visualization', expanded: true });
  fv.addBinding(viz, 'sliceMode', {
    label: 'flow slice',
    options: { 'off': 'off', 'side view (z)': 'z', 'top view (y)': 'y' },
  }).on('change', cb.onVizChange);
  fv.addBinding(viz, 'slicePos', { label: 'slice pos (m)', min: -2, max: 3, step: 0.02 })
    .on('change', cb.onVizChange);
  fv.addBinding(viz, 'sliceField', {
    label: 'slice shows',
    options: { velocity: 'velocity', pressure: 'pressure' },
  }).on('change', cb.onVizChange);
  fv.addBinding(viz, 'carMode', {
    label: 'car surface',
    options: { paint: 'paint', 'pressure map': 'pressure' },
  }).on('change', cb.onVizChange);
  fv.addBinding(viz, 'particles', { label: 'smoke streaks' }).on('change', cb.onVizChange);
  fv.addBinding(viz, 'particleCount', { label: 'streak count', min: 500, max: 16000, step: 100 })
    .on('change', cb.onVizChange);

  // ---- setups ----
  const fst = pane.addFolder({ title: 'Setups (A/B compare)', expanded: false });
  fst.addButton({ title: 'Save current → A' }).on('click', () => cb.onSave('A'));
  fst.addButton({ title: 'Save current → B' }).on('click', () => cb.onSave('B'));
  fst.addButton({ title: 'Load A' }).on('click', () => cb.onLoad('A'));
  fst.addButton({ title: 'Load B' }).on('click', () => cb.onLoad('B'));
  fst.addButton({ title: 'Copy setup JSON' }).on('click', cb.onExport);

  return pane;
}
