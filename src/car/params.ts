// Parametric car definition. All lengths in meters, angles in degrees.
// The car lives in "car-local" coordinates: nose at x=0, tail at x=length,
// ground at y=0, centerline at z=0. Wind blows in +x (nose faces the wind).

export interface CarParams {
  length: number;      // overall body length
  width: number;       // overall body width
  rideF: number;       // floor height above ground at the nose
  rideR: number;       // floor height above ground at the tail (rideR - rideF = rake)
  noseTopH: number;    // body top height at the very nose
  hoodH: number;       // hood / beltline height
  deckH: number;       // rear deck height
  tailH: number;       // body top height at the very tail
  noseLift: number;    // how much the underside curves up at the front bumper
  bodyP: number;       // cross-section roundness (2 = ellipse, higher = boxier)
  cabinStart: number;  // greenhouse start, fraction of length
  cabinEnd: number;    // greenhouse end, fraction of length
  windshieldLen: number; // windshield slope length, fraction of length
  rearWindowLen: number; // rear window slope length, fraction of length
  roofH: number;       // roof peak height
  cabinWidth: number;  // greenhouse width as a ratio of body width
  diffStart: number;   // diffuser start, fraction of length
  diffAngleDeg: number; // diffuser ramp angle
  splitterLen: number; // front splitter protrusion (0 = none)
  wingOn: number;      // 1 = rear wing fitted
  wingChord: number;
  wingSpan: number;
  wingAoaDeg: number;  // wing angle of attack (positive = more downforce)
  wingHeight: number;  // wing height above ground
  wingCamber: number;  // camber as ratio of chord
  wheelR: number;      // wheel radius
  wheelW: number;      // wheel width
  frontAxle: number;   // front axle x-position from the nose
  wheelbase: number;
  trackHalf: number;   // wheel center distance from centerline
}

// Order must match the WGSL `Car` uniform struct in fieldWGSL.ts.
export const PARAM_KEYS: (keyof CarParams)[] = [
  'length', 'width', 'rideF', 'rideR', 'noseTopH', 'hoodH', 'deckH', 'tailH',
  'noseLift', 'bodyP', 'cabinStart', 'cabinEnd', 'windshieldLen', 'rearWindowLen',
  'roofH', 'cabinWidth', 'diffStart', 'diffAngleDeg', 'splitterLen', 'wingOn',
  'wingChord', 'wingSpan', 'wingAoaDeg', 'wingHeight', 'wingCamber',
  'wheelR', 'wheelW', 'frontAxle', 'wheelbase', 'trackHalf',
];

export const CAR_UNIFORM_FLOATS = 32; // 30 params padded to a 16-byte multiple

export function packCarParams(p: CarParams, out?: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> {
  const a = out ?? new Float32Array(CAR_UNIFORM_FLOATS);
  PARAM_KEYS.forEach((k, i) => (a[i] = p[k]));
  return a;
}

export function cloneParams(p: CarParams): CarParams {
  return { ...p };
}
