// Analytic "inside the car" field. Positive inside the body, negative outside,
// smooth across the surface so a mesher can interpolate the zero crossing.
//
// IMPORTANT: this function is mirrored in WGSL in fieldWGSL.ts (the GPU uses it
// to voxelize the car into the flow grid). Any formula change here must be
// applied there too, term for term.

import type { CarParams } from './params';

const DEG = Math.PI / 180;

function ss(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Body top line (hood/deck level, without the greenhouse) at fraction t. */
export function bodyTopAt(t: number, c: CarParams): number {
  let h = c.noseTopH;
  h = mix(h, c.hoodH, ss(0.02, 0.3, t));
  h = mix(h, c.deckH, ss(0.55, 0.8, t));
  h = mix(h, c.tailH, ss(0.86, 1.0, t));
  return h;
}

/** Underbody height at fraction t (floor + rake + nose lift + diffuser). */
export function bottomAt(t: number, c: CarParams): number {
  let b = c.rideF + (c.rideR - c.rideF) * t;
  b += c.noseLift * (1 - ss(0.0, 0.1, t));
  if (t > c.diffStart) {
    b += Math.tan(c.diffAngleDeg * DEG) * (t - c.diffStart) * c.length;
  }
  return b;
}

/** Plan-view half width at fraction t. */
export function halfWidthAt(t: number, c: CarParams): number {
  return 0.5 * c.width *
    Math.pow(ss(-0.04, 0.14, t), 0.3) *
    Math.pow(1 - ss(0.86, 1.03, t), 0.25);
}

/**
 * @param minTh minimum plate thickness (meters). The sim voxelizer passes
 * ~1.6 lattice cells so thin devices (wing, splitter, endplates) don't alias
 * away; the display mesher passes 0 to keep them visually thin.
 */
export function carField(x: number, y: number, z: number, c: CarParams, minTh = 0): number {
  let v = -1;
  const t = x / c.length;

  // ---- main body: superellipse loft between bottom(t) and bodyTop(t) ----
  if (t > 0 && t < 1) {
    const top = bodyTopAt(t, c);
    const bot = bottomAt(t, c);
    const hw = halfWidthAt(t, c);
    const hh = 0.5 * (top - bot);
    if (hw > 0.01 && hh > 0.01) {
      const yc = 0.5 * (top + bot);
      const q = Math.pow(Math.abs(z) / hw, c.bodyP) +
        Math.pow(Math.abs(y - yc) / hh, c.bodyP);
      v = Math.max(v, 1 - q);
    }

    // ---- greenhouse / cabin ----
    if (t > c.cabinStart && t < c.cabinEnd) {
      const rise = ss(c.cabinStart, c.cabinStart + c.windshieldLen, t) *
        (1 - ss(c.cabinEnd - c.rearWindowLen, c.cabinEnd, t));
      if (rise > 0.001) {
        const belt = top - 0.02;
        const cabinTop = belt + (c.roofH - belt) * rise;
        const hwc = hw * c.cabinWidth * (0.4 + 0.6 * Math.sqrt(rise));
        const y0 = belt - 0.15;
        const hhc = 0.5 * (cabinTop - y0);
        if (hwc > 0.01 && hhc > 0.01) {
          const ycc = 0.5 * (cabinTop + y0);
          const q = Math.pow(Math.abs(z) / hwc, 2.2) +
            Math.pow(Math.abs(y - ycc) / hhc, 2.2);
          v = Math.max(v, 1 - q);
        }
      }
    }
  }

  // ---- wheels: four cylinders resting on the ground ----
  {
    const dzw = 0.5 * c.wheelW - Math.abs(Math.abs(z) - c.trackHalf);
    if (dzw > -0.2) {
      for (let a = 0; a < 2; a++) {
        const ax = a === 0 ? c.frontAxle : c.frontAxle + c.wheelbase;
        const dx = x - ax;
        const dy = y - c.wheelR;
        const d = Math.sqrt(dx * dx + dy * dy);
        v = Math.max(v, Math.min((c.wheelR - d) / 0.06, dzw / 0.06));
      }
    }
  }

  // ---- front splitter: thin plate under the nose ----
  if (c.splitterLen > 0.005) {
    const sth = Math.max(0.03, minTh);
    const sv = Math.min(
      Math.min(x + c.splitterLen, 0.3 - x) / 0.08,
      (0.5 * sth - Math.abs(y - (c.rideF - 0.005))) / 0.03,
      (0.46 * c.width - Math.abs(z)) / 0.08,
    );
    v = Math.max(v, sv);
  }

  // ---- rear wing: cambered plate + endplates, pitched by AOA ----
  if (c.wingOn > 0.5) {
    const aoa = c.wingAoaDeg * DEG;
    const ca = Math.cos(aoa);
    const sa = Math.sin(aoa);
    const lx = x - (c.length - 0.4 * c.wingChord); // leading edge x
    const ly = y - c.wingHeight;
    const xp = lx * ca + ly * sa; // chordwise
    const yp = -lx * sa + ly * ca; // normal to chord
    const ch = c.wingChord;
    if (xp > -0.1 && xp < ch * 1.2 && Math.abs(z) < 0.5 * c.wingSpan + 0.05) {
      const xn = Math.min(1, Math.max(0, xp / ch));
      const cam = -c.wingCamber * ch * Math.sin(Math.PI * xn);
      const th = Math.max(0.05 * ch + 0.008, minTh);
      const plate = Math.min(
        (0.5 * th - Math.abs(yp - cam)) / 0.04,
        Math.min(xp, ch - xp) / 0.06,
        (0.5 * c.wingSpan - 0.02 - Math.abs(z)) / 0.06,
      );
      const ep = Math.min(
        (0.5 * Math.max(0.024, minTh) - Math.abs(Math.abs(z) - 0.5 * c.wingSpan)) / 0.02,
        Math.min(xp + 0.05 * ch, 1.1 * ch - xp) / 0.06,
        (0.13 * ch - Math.abs(yp)) / 0.05,
      );
      v = Math.max(v, plate, ep);
    }
  }

  return v;
}

/** Axis-aligned bounding box of the car (car-local coords), with margins. */
export function carBounds(c: CarParams) {
  const zEx = Math.max(
    0.5 * c.width,
    c.trackHalf + 0.5 * c.wheelW,
    c.wingOn > 0.5 ? 0.5 * c.wingSpan + 0.02 : 0,
  );
  const yTop = Math.max(c.roofH, c.wingOn > 0.5 ? c.wingHeight + 0.3 * c.wingChord + 0.1 : 0);
  return {
    min: [-c.splitterLen - 0.12, 0, -zEx - 0.08] as const,
    max: [c.length + (c.wingOn > 0.5 ? c.wingChord : 0) + 0.2, yTop + 0.12, zEx + 0.08] as const,
  };
}

/** Outward surface normal from the field gradient (finite differences). */
export function carNormal(x: number, y: number, z: number, c: CarParams): [number, number, number] {
  const h = 0.008;
  const gx = carField(x + h, y, z, c) - carField(x - h, y, z, c);
  const gy = carField(x, y + h, z, c) - carField(x, y - h, z, c);
  const gz = carField(x, y, z + h, c) - carField(x, y, z - h, c);
  const len = Math.hypot(gx, gy, gz) || 1;
  return [-gx / len, -gy / len, -gz / len];
}
