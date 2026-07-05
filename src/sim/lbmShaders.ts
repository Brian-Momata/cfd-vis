// WGSL for the D3Q19 lattice-Boltzmann solver.
//
// Layout: distributions stored SoA, f[dir * NCELL + cell], post-collision.
// Cell index = (z * NY + y) * NX + x. Wind blows in +x.
// Boundaries: x=0 inlet (equilibrium), x=NX-1 outlet (zero-gradient),
// y=0 moving ground (bounce-back with belt velocity), other walls far-field.
// Car cells (mask==1) get halfway bounce-back with momentum exchange -> forces.

import { carFieldWGSL } from '../car/fieldWGSL';

export const FORCE_SCALE = 16384; // fixed-point scale for force atomics
export const MOMENT_SCALE = 1024; // fixed-point scale for the pitching moment

const common = (nx: number, ny: number, nz: number) => /* wgsl */ `
const NX: i32 = ${nx};
const NY: i32 = ${ny};
const NZ: i32 = ${nz};
const NCELL: u32 = ${nx * ny * nz}u;

var<private> E: array<vec3i, 19> = array<vec3i, 19>(
  vec3i(0,0,0),
  vec3i(1,0,0),  vec3i(-1,0,0),
  vec3i(0,1,0),  vec3i(0,-1,0),
  vec3i(0,0,1),  vec3i(0,0,-1),
  vec3i(1,1,0),  vec3i(-1,-1,0),
  vec3i(1,-1,0), vec3i(-1,1,0),
  vec3i(1,0,1),  vec3i(-1,0,-1),
  vec3i(1,0,-1), vec3i(-1,0,1),
  vec3i(0,1,1),  vec3i(0,-1,-1),
  vec3i(0,1,-1), vec3i(0,-1,1),
);

var<private> W: array<f32, 19> = array<f32, 19>(
  0.33333333333333333,
  0.05555555555555555, 0.05555555555555555, 0.05555555555555555,
  0.05555555555555555, 0.05555555555555555, 0.05555555555555555,
  0.02777777777777778, 0.02777777777777778, 0.02777777777777778,
  0.02777777777777778, 0.02777777777777778, 0.02777777777777778,
  0.02777777777777778, 0.02777777777777778, 0.02777777777777778,
  0.02777777777777778, 0.02777777777777778, 0.02777777777777778,
);

var<private> OPP: array<u32, 19> = array<u32, 19>(
  0u, 2u, 1u, 4u, 3u, 6u, 5u, 8u, 7u, 10u, 9u, 12u, 11u, 14u, 13u, 16u, 15u, 18u, 17u,
);

fn cellIdx(x: i32, y: i32, z: i32) -> u32 {
  return u32((z * NY + y) * NX + x);
}

fn fIdx(dir: u32, cell: u32) -> u32 {
  return dir * NCELL + cell;
}

fn feq(i: u32, rho: f32, u: vec3f) -> f32 {
  let e = vec3f(E[i]);
  let eu = dot(e, u);
  return W[i] * rho * (1.0 + 3.0 * eu + 4.5 * eu * eu - 1.5 * dot(u, u));
}
`;

export const stepShader = (nx: number, ny: number, nz: number) => /* wgsl */ `
${common(nx, ny, nz)}

struct SimU {
  uin: f32,     // current inlet velocity (ramped at startup), lattice units
  tau0: f32,    // base relaxation time
  smag: f32,    // Smagorinsky constant
  xref: f32,    // moment reference x (rear axle), lattice units
  accum: f32,   // 1 = accumulate forces this substep
  _pad0: f32, _pad1: f32, _pad2: f32,
}

@group(0) @binding(0) var<storage, read> fin: array<f32>;
@group(0) @binding(1) var<storage, read_write> fout: array<f32>;
@group(0) @binding(2) var<storage, read> mask: array<u32>;
@group(0) @binding(3) var<storage, read_write> macroF: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> forces: array<atomic<i32>, 4>;
@group(0) @binding(5) var<uniform> U: SimU;

const FSCALE: f32 = ${FORCE_SCALE}.0;
const MSCALE: f32 = ${MOMENT_SCALE}.0;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let cell = gid.x;
  if (cell >= NCELL) { return; }
  let x = i32(cell) % NX;
  let y = (i32(cell) / NX) % NY;
  let z = i32(cell) / (NX * NY);

  if (mask[cell] == 1u) {
    macroF[cell] = vec4f(1.0, 0.0, 0.0, 0.0);
    return;
  }

  let uinV = vec3f(U.uin, 0.0, 0.0);
  var f: array<f32, 19>;
  var dF = vec3f(0.0);
  var dM: f32 = 0.0;

  for (var i = 0u; i < 19u; i++) {
    let nb = vec3i(x, y, z) - E[i];
    if (nb.x < 0) {
      // inlet: prescribed equilibrium
      f[i] = feq(i, 1.0, uinV);
    } else if (nb.x >= NX) {
      // outlet: zero-gradient (reuse own previous value)
      f[i] = fin[fIdx(i, cell)];
    } else if (nb.y < 0) {
      // moving ground (belt runs at wind speed)
      let ev = vec3f(E[i]);
      f[i] = fin[fIdx(OPP[i], cell)] + 6.0 * W[i] * dot(ev, uinV);
    } else if (nb.y >= NY || nb.z < 0 || nb.z >= NZ) {
      // far-field
      f[i] = feq(i, 1.0, uinV);
    } else {
      let ncell = cellIdx(nb.x, nb.y, nb.z);
      if (mask[ncell] == 1u) {
        // halfway bounce-back off the car + momentum exchange
        let fo = fin[fIdx(OPP[i], cell)];
        f[i] = fo;
        if (U.accum > 0.5) {
          let ev = vec3f(E[i]);
          // force on body along the link direction (-e_i).
          // Subtract the rest-equilibrium weight so we measure gauge pressure:
          // sums to zero on closed surfaces, and removes the fake static-
          // pressure force where the body touches the ground (wheel patches).
          let dfl = -2.0 * (fo - W[i]) * ev;
          dF += dfl;
          // pitching moment about (xref, 0) in the xy plane
          dM += (f32(x) + 0.5 - U.xref) * dfl.y - (f32(y) + 0.5) * dfl.x;
        }
      } else {
        f[i] = fin[fIdx(i, ncell)];
      }
    }
  }

  var rho: f32 = 0.0;
  var mom = vec3f(0.0);
  for (var i = 0u; i < 19u; i++) {
    rho += f[i];
    mom += vec3f(E[i]) * f[i];
  }
  rho = clamp(rho, 0.5, 2.0);
  var u = mom / rho;
  // safety clamp: keeps a local disturbance from blowing up the whole field
  let speed = length(u);
  if (speed > 0.3) { u *= 0.3 / speed; }

  var fe: array<f32, 19>;
  var pxx = 0.0; var pyy = 0.0; var pzz = 0.0;
  var pxy = 0.0; var pxz = 0.0; var pyz = 0.0;
  for (var i = 0u; i < 19u; i++) {
    fe[i] = feq(i, rho, u);
    let d = f[i] - fe[i];
    let e = vec3f(E[i]);
    pxx += d * e.x * e.x; pyy += d * e.y * e.y; pzz += d * e.z * e.z;
    pxy += d * e.x * e.y; pxz += d * e.x * e.z; pyz += d * e.y * e.z;
  }
  let q = sqrt(pxx * pxx + pyy * pyy + pzz * pzz + 2.0 * (pxy * pxy + pxz * pxz + pyz * pyz));
  // Smagorinsky subgrid model: effective relaxation time from local stress
  var tau = 0.5 * (U.tau0 + sqrt(U.tau0 * U.tau0 + 25.46 * U.smag * U.smag * q / rho));
  // sponge zone: extra viscosity near the outlet damps reflections
  tau += 0.15 * smoothstep(f32(NX) - 12.0, f32(NX) - 1.0, f32(x));

  // TRT collision (magic parameter 1/4): far more stable than BGK near
  // bounce-back walls at low viscosity.
  let omegaP = 1.0 / tau;
  let omegaM = 1.0 / (0.5 + 0.25 / (tau - 0.5));

  fout[fIdx(0u, cell)] = f[0] - omegaP * (f[0] - fe[0]);
  for (var p = 0u; p < 9u; p++) {
    let i = 1u + 2u * p;
    let j = i + 1u; // OPP[i]
    let fp = 0.5 * (f[i] + f[j]) - 0.5 * (fe[i] + fe[j]);
    let fm = 0.5 * (f[i] - f[j]) - 0.5 * (fe[i] - fe[j]);
    fout[fIdx(i, cell)] = f[i] - omegaP * fp - omegaM * fm;
    fout[fIdx(j, cell)] = f[j] - omegaP * fp + omegaM * fm;
  }
  macroF[cell] = vec4f(rho, u);

  if (U.accum > 0.5 && (dF.x != 0.0 || dF.y != 0.0 || dF.z != 0.0)) {
    atomicAdd(&forces[0], i32(dF.x * FSCALE));
    atomicAdd(&forces[1], i32(dF.y * FSCALE));
    atomicAdd(&forces[2], i32(dF.z * FSCALE));
    atomicAdd(&forces[3], i32(dM * MSCALE));
  }
}
`;

export const initShader = (nx: number, ny: number, nz: number) => /* wgsl */ `
${common(nx, ny, nz)}

struct SimU {
  uin: f32, tau0: f32, smag: f32, xref: f32, accum: f32,
  _pad0: f32, _pad1: f32, _pad2: f32,
}

@group(0) @binding(0) var<storage, read_write> fout: array<f32>;
@group(0) @binding(1) var<storage, read_write> macroF: array<vec4f>;
@group(0) @binding(2) var<uniform> U: SimU;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let cell = gid.x;
  if (cell >= NCELL) { return; }
  let uinV = vec3f(U.uin, 0.0, 0.0);
  for (var i = 0u; i < 19u; i++) {
    fout[fIdx(i, cell)] = feq(i, 1.0, uinV);
  }
  macroF[cell] = vec4f(1.0, uinV);
}
`;

export const voxelShader = (nx: number, ny: number, nz: number) => /* wgsl */ `
${common(nx, ny, nz)}
${carFieldWGSL}

struct Grid {
  dx: f32,      // lattice spacing, meters
  carX0: f32,   // car nose world-x, meters
  _pad0: f32, _pad1: f32,
}

@group(0) @binding(0) var<storage, read_write> mask: array<u32>;
@group(0) @binding(1) var<storage, read_write> fA: array<f32>;
@group(0) @binding(2) var<storage, read_write> fB: array<f32>;
@group(0) @binding(3) var<uniform> G: Grid;
@group(0) @binding(4) var<uniform> C: Car;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let cell = gid.x;
  if (cell >= NCELL) { return; }
  let x = i32(cell) % NX;
  let y = (i32(cell) / NX) % NY;
  let z = i32(cell) / (NX * NY);

  let p = vec3f(
    (f32(x) + 0.5) * G.dx - G.carX0,
    (f32(y) + 0.5) * G.dx,
    (f32(z) + 0.5 - f32(NZ) * 0.5) * G.dx,
  );
  var m: u32 = 0u;
  if (carField(p, C, 1.6 * G.dx) > 0.0) { m = 1u; }

  let old = mask[cell];
  if (old == 1u && m == 0u) {
    // cell just uncovered: give it a quiet equilibrium state
    for (var i = 0u; i < 19u; i++) {
      let fe0 = feq(i, 1.0, vec3f(0.0));
      fA[fIdx(i, cell)] = fe0;
      fB[fIdx(i, cell)] = fe0;
    }
  }
  mask[cell] = m;
}
`;
