// WGSL mirror of src/car/field.ts. Field order in `Car` must match PARAM_KEYS.
// Any formula change in field.ts must be replicated here.

export const carFieldWGSL = /* wgsl */ `
struct Car {
  length: f32, width: f32, rideF: f32, rideR: f32,
  noseTopH: f32, hoodH: f32, deckH: f32, tailH: f32,
  noseLift: f32, bodyP: f32, cabinStart: f32, cabinEnd: f32,
  windshieldLen: f32, rearWindowLen: f32, roofH: f32, cabinWidth: f32,
  diffStart: f32, diffAngleDeg: f32, splitterLen: f32, wingOn: f32,
  wingChord: f32, wingSpan: f32, wingAoaDeg: f32, wingHeight: f32,
  wingCamber: f32, wheelR: f32, wheelW: f32, frontAxle: f32,
  wheelbase: f32, trackHalf: f32, _pad0: f32, _pad1: f32,
}

const DEG: f32 = 0.017453292519943295;
const PI: f32 = 3.141592653589793;

// minTh: minimum plate thickness (m) so thin devices survive voxelization;
// the voxelizer passes ~1.6 lattice cells, display code would pass 0.
fn carField(p: vec3f, c: Car, minTh: f32) -> f32 {
  let x = p.x; let y = p.y; let z = p.z;
  var v: f32 = -1.0;
  let t = x / c.length;

  // main body
  if (t > 0.0 && t < 1.0) {
    var top = c.noseTopH;
    top = mix(top, c.hoodH, smoothstep(0.02, 0.3, t));
    top = mix(top, c.deckH, smoothstep(0.55, 0.8, t));
    top = mix(top, c.tailH, smoothstep(0.86, 1.0, t));

    var bot = c.rideF + (c.rideR - c.rideF) * t;
    bot = bot + c.noseLift * (1.0 - smoothstep(0.0, 0.1, t));
    if (t > c.diffStart) {
      bot = bot + tan(c.diffAngleDeg * DEG) * (t - c.diffStart) * c.length;
    }

    let hw = 0.5 * c.width *
      pow(smoothstep(-0.04, 0.14, t), 0.3) *
      pow(1.0 - smoothstep(0.86, 1.03, t), 0.25);

    let hh = 0.5 * (top - bot);
    if (hw > 0.01 && hh > 0.01) {
      let yc = 0.5 * (top + bot);
      let q = pow(abs(z) / hw, c.bodyP) + pow(abs(y - yc) / hh, c.bodyP);
      v = max(v, 1.0 - q);
    }

    // greenhouse
    if (t > c.cabinStart && t < c.cabinEnd) {
      let rise = smoothstep(c.cabinStart, c.cabinStart + c.windshieldLen, t) *
        (1.0 - smoothstep(c.cabinEnd - c.rearWindowLen, c.cabinEnd, t));
      if (rise > 0.001) {
        let belt = top - 0.02;
        let cabinTop = belt + (c.roofH - belt) * rise;
        let hwc = hw * c.cabinWidth * (0.4 + 0.6 * sqrt(rise));
        let y0 = belt - 0.15;
        let hhc = 0.5 * (cabinTop - y0);
        if (hwc > 0.01 && hhc > 0.01) {
          let ycc = 0.5 * (cabinTop + y0);
          let q = pow(abs(z) / hwc, 2.2) + pow(abs(y - ycc) / hhc, 2.2);
          v = max(v, 1.0 - q);
        }
      }
    }
  }

  // wheels
  {
    let dzw = 0.5 * c.wheelW - abs(abs(z) - c.trackHalf);
    if (dzw > -0.2) {
      for (var a = 0; a < 2; a++) {
        var ax = c.frontAxle;
        if (a == 1) { ax = c.frontAxle + c.wheelbase; }
        let d = length(vec2f(x - ax, y - c.wheelR));
        v = max(v, min((c.wheelR - d) / 0.06, dzw / 0.06));
      }
    }
  }

  // splitter
  if (c.splitterLen > 0.005) {
    let sth = max(0.03, minTh);
    let sv = min(min(
      min(x + c.splitterLen, 0.3 - x) / 0.08,
      (0.5 * sth - abs(y - (c.rideF - 0.005))) / 0.03),
      (0.46 * c.width - abs(z)) / 0.08);
    v = max(v, sv);
  }

  // rear wing
  if (c.wingOn > 0.5) {
    let aoa = c.wingAoaDeg * DEG;
    let ca = cos(aoa); let sa = sin(aoa);
    let lx = x - (c.length - 0.4 * c.wingChord);
    let ly = y - c.wingHeight;
    let xp = lx * ca + ly * sa;
    let yp = -lx * sa + ly * ca;
    let ch = c.wingChord;
    if (xp > -0.1 && xp < ch * 1.2 && abs(z) < 0.5 * c.wingSpan + 0.05) {
      let xn = clamp(xp / ch, 0.0, 1.0);
      let cam = -c.wingCamber * ch * sin(PI * xn);
      let th = max(0.05 * ch + 0.008, minTh);
      let plate = min(min(
        (0.5 * th - abs(yp - cam)) / 0.04,
        min(xp, ch - xp) / 0.06),
        (0.5 * c.wingSpan - 0.02 - abs(z)) / 0.06);
      let ep = min(min(
        (0.5 * max(0.024, minTh) - abs(abs(z) - 0.5 * c.wingSpan)) / 0.02,
        min(xp + 0.05 * ch, 1.1 * ch - xp) / 0.06),
        (0.13 * ch - abs(yp)) / 0.05);
      v = max(v, max(plate, ep));
    }
  }

  return v;
}
`;
