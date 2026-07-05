// Render + particle WGSL. The scene uniform (group 0) is shared by all
// render pipelines; VizU carries grid mapping + display options.

export const sceneStruct = /* wgsl */ `
struct Scene {
  viewProj: mat4x4f,
  eye: vec4f,
  sun: vec4f,
}
struct VizU {
  grid: vec4f,   // nx, ny, nz, dx
  slice: vec4f,  // axis (0=z plane, 1=y plane), pos (m), field (0 vel, 1 cp), uin
  misc: vec4f,   // carMode (0 paint, 1 pressure), carX0, time, unused
}
`;

export const colormaps = /* wgsl */ `
fn viridis(tt: f32) -> vec3f {
  let t = clamp(tt, 0.0, 1.0);
  let c0 = vec3f(0.2777273272234177, 0.005407344544966578, 0.3340998053353061);
  let c1 = vec3f(0.1050930431085774, 1.404613529898575, 1.384590162594685);
  let c2 = vec3f(-0.3308618287255563, 0.214847559468213, 0.09509516302823659);
  let c3 = vec3f(-4.634230498983486, -5.799100973351585, -19.33244095627987);
  let c4 = vec3f(6.228269936347081, 14.17993336680509, 56.69055260068105);
  let c5 = vec3f(4.776384997670288, -13.74514537774601, -65.35303263337234);
  let c6 = vec3f(-5.435455855934631, 4.645852612178535, 26.3124352495832);
  return c0 + t * (c1 + t * (c2 + t * (c3 + t * (c4 + t * (c5 + t * c6)))));
}

// blue -> pale -> red diverging map for pressure coefficient
fn coolwarm(tt: f32) -> vec3f {
  let t = clamp(tt, 0.0, 1.0);
  let cold = vec3f(0.23, 0.30, 0.75);
  let mid = vec3f(0.86, 0.86, 0.86);
  let hot = vec3f(0.71, 0.02, 0.15);
  if (t < 0.5) { return mix(cold, mid, t * 2.0); }
  return mix(mid, hot, t * 2.0 - 1.0);
}
`;

// Trilinear sampling of the macroscopic field (rho, ux, uy, uz) at a world pos.
export const macroSampler = /* wgsl */ `
fn worldToLattice(p: vec3f, grid: vec4f) -> vec3f {
  let dx = grid.w;
  return vec3f(p.x / dx - 0.5, p.y / dx - 0.5, p.z / dx + grid.z * 0.5 - 0.5);
}

fn macroAt(ix: i32, iy: i32, iz: i32, grid: vec4f) -> vec4f {
  let nx = i32(grid.x); let ny = i32(grid.y); let nz = i32(grid.z);
  let cx = clamp(ix, 0, nx - 1);
  let cy = clamp(iy, 0, ny - 1);
  let cz = clamp(iz, 0, nz - 1);
  return macroF[u32((cz * ny + cy) * nx + cx)];
}

fn sampleMacro(p: vec3f, grid: vec4f) -> vec4f {
  let l = worldToLattice(p, grid);
  let f = floor(l);
  let t = l - f;
  let i = vec3i(f);
  let c00 = mix(macroAt(i.x, i.y, i.z, grid),     macroAt(i.x + 1, i.y, i.z, grid), t.x);
  let c10 = mix(macroAt(i.x, i.y + 1, i.z, grid), macroAt(i.x + 1, i.y + 1, i.z, grid), t.x);
  let c01 = mix(macroAt(i.x, i.y, i.z + 1, grid), macroAt(i.x + 1, i.y, i.z + 1, grid), t.x);
  let c11 = mix(macroAt(i.x, i.y + 1, i.z + 1, grid), macroAt(i.x + 1, i.y + 1, i.z + 1, grid), t.x);
  return mix(mix(c00, c10, t.y), mix(c01, c11, t.y), t.z);
}
`;

export const skyShader = /* wgsl */ `
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  var out: VOut;
  let x = f32(i32(vi & 1u) * 4 - 1);
  let y = f32(i32(vi >> 1u) * 4 - 1);
  out.pos = vec4f(x, y, 1.0, 1.0);
  out.uv = vec2f(x, y);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let t = clamp(in.uv.y * 0.5 + 0.5, 0.0, 1.0);
  let horizon = vec3f(0.14, 0.17, 0.22);
  let zenith = vec3f(0.055, 0.068, 0.09);
  return vec4f(mix(horizon, zenith, pow(t, 0.7)), 1.0);
}
`;

export const groundShader = /* wgsl */ `
${sceneStruct}
@group(0) @binding(0) var<uniform> S: Scene;

struct VOut { @builtin(position) pos: vec4f, @location(0) world: vec3f }

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  let ext = 150.0;
  let corners = array<vec2f, 4>(
    vec2f(-ext, -ext), vec2f(ext, -ext), vec2f(-ext, ext), vec2f(ext, ext));
  let c = corners[vi];
  var out: VOut;
  out.world = vec3f(c.x + 6.0, 0.0, c.y);
  out.pos = S.viewProj * vec4f(out.world, 1.0);
  return out;
}

fn gridLine(p: vec2f, scale: f32) -> f32 {
  let g = abs(fract(p / scale - 0.5) - 0.5) * scale;
  let w = fwidth(p);
  let d = min(g.x / max(w.x, 1e-5), g.y / max(w.y, 1e-5));
  return 1.0 - clamp(d - 0.5, 0.0, 1.0);
}

@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let base = vec3f(0.075, 0.088, 0.105);
  let minor = gridLine(in.world.xz, 0.5) * 0.05;
  let major = gridLine(in.world.xz, 2.5) * 0.10;
  var col = base + vec3f(minor + major);
  let dist = distance(in.world, S.eye.xyz);
  let fade = clamp(dist / 60.0, 0.0, 1.0);
  col = mix(col, vec3f(0.10, 0.12, 0.155), fade);
  return vec4f(col, 1.0);
}
`;

export const carShader = /* wgsl */ `
${sceneStruct}
${colormaps}
@group(0) @binding(0) var<uniform> S: Scene;
@group(0) @binding(1) var<uniform> V: VizU;
@group(0) @binding(2) var<storage, read> macroF: array<vec4f>;
${macroSampler}

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) world: vec3f,
  @location(1) normal: vec3f,
}

@vertex
fn vs(@location(0) pos: vec3f, @location(1) nrm: vec3f) -> VOut {
  var out: VOut;
  out.world = pos + vec3f(V.misc.y, 0.0, 0.0);
  out.normal = nrm;
  out.pos = S.viewProj * vec4f(out.world, 1.0);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let n = normalize(in.normal);
  let vDir = normalize(S.eye.xyz - in.world);
  let l = normalize(S.sun.xyz);

  var albedo = vec3f(0.24, 0.42, 0.62);
  if (V.misc.x > 0.5) {
    // surface pressure coloring: sample just off the surface
    let sp = in.world + n * V.grid.w * 1.6;
    let m = sampleMacro(sp, V.grid);
    let uin = V.slice.w;
    let cp = ((m.x - 1.0) / 3.0) / (0.5 * uin * uin);
    albedo = coolwarm((cp + 2.0) / 4.0);
  }

  let ndl = max(dot(n, l), 0.0);
  let hemi = 0.34 + 0.22 * (n.y * 0.5 + 0.5);
  let h = normalize(l + vDir);
  let spec = pow(max(dot(n, h), 0.0), 48.0) * 0.35;
  let fres = pow(1.0 - max(dot(n, vDir), 0.0), 3.0) * 0.18;
  var col = albedo * (hemi + 0.75 * ndl) + vec3f(spec + fres);
  return vec4f(col, 1.0);
}
`;

export const sliceShader = /* wgsl */ `
${sceneStruct}
${colormaps}
@group(0) @binding(0) var<uniform> S: Scene;
@group(0) @binding(1) var<uniform> V: VizU;
@group(0) @binding(2) var<storage, read> macroF: array<vec4f>;
${macroSampler}

struct VOut { @builtin(position) pos: vec4f, @location(0) world: vec3f }

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  let lx = V.grid.x * V.grid.w;
  let ly = V.grid.y * V.grid.w;
  let lz = V.grid.z * V.grid.w;
  let u = f32(vi & 1u);
  let v = f32(vi >> 1u);
  var p: vec3f;
  if (V.slice.x < 0.5) {
    // vertical plane at z = pos
    p = vec3f(u * lx, v * ly, V.slice.y);
  } else {
    // horizontal plane at y = pos
    p = vec3f(u * lx, V.slice.y, (v - 0.5) * lz);
  }
  var out: VOut;
  out.world = p;
  out.pos = S.viewProj * vec4f(p, 1.0);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  let m = sampleMacro(in.world, V.grid);
  let uin = V.slice.w;
  var col: vec3f;
  if (V.slice.z < 0.5) {
    let speed = length(m.yzw) / uin;
    col = viridis(speed / 1.6);
  } else {
    let cp = ((m.x - 1.0) / 3.0) / (0.5 * uin * uin);
    col = coolwarm((cp + 2.0) / 4.0);
  }
  return vec4f(col * 0.92, 0.92);
}
`;

export const particleRenderShader = /* wgsl */ `
${sceneStruct}
${colormaps}
@group(0) @binding(0) var<uniform> S: Scene;
@group(0) @binding(1) var<storage, read> ppos: array<vec4f>;
@group(0) @binding(2) var<storage, read> pvel: array<vec4f>;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) color: vec4f,
}

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VOut {
  let pid = vi / 2u;
  let tail = f32(vi & 1u);
  let p = ppos[pid];
  let v = pvel[pid];
  var world = p.xyz - v.xyz * tail * 0.09;
  var out: VOut;
  out.pos = S.viewProj * vec4f(world, 1.0);
  let speed = v.w;
  let alive = step(0.001, p.w);
  out.color = vec4f(viridis(speed / 1.6), (0.55 - 0.35 * tail) * alive);
  return out;
}

@fragment
fn fs(in: VOut) -> @location(0) vec4f {
  return vec4f(in.color.rgb * in.color.a, in.color.a);
}
`;

export const particleComputeShader = /* wgsl */ `
struct PU {
  grid: vec4f,   // nx, ny, nz, dx
  a: vec4f,      // count, seed, dtScale, uin
}
@group(0) @binding(0) var<storage, read_write> ppos: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> pvel: array<vec4f>;
@group(0) @binding(2) var<storage, read> macroF: array<vec4f>;
@group(0) @binding(3) var<storage, read> mask: array<u32>;
@group(0) @binding(4) var<uniform> U: PU;

${macroSampler}

fn pcg(vIn: u32) -> u32 {
  var v = vIn * 747796405u + 2891336453u;
  v = ((v >> ((v >> 28u) + 4u)) ^ v) * 277803737u;
  return (v >> 22u) ^ v;
}
fn rand01(seed: u32) -> f32 {
  return f32(pcg(seed)) / 4294967295.0;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let pid = gid.x;
  if (pid >= u32(U.a.x)) { return; }
  var p = ppos[pid];
  let dx = U.grid.w;
  let lx = U.grid.x * dx;
  let ly = U.grid.y * dx;
  let hz = U.grid.z * dx * 0.5;

  var respawn = p.w <= 0.0;
  if (!respawn) {
    let m = sampleMacro(p.xyz, U.grid);
    let uNorm = m.yzw / U.a.w; // velocity in units of inlet speed
    let vel = uNorm * 5.5;     // world m/s for display
    p = vec4f(p.xyz + vel * U.a.z, p.w - U.a.z);
    pvel[pid] = vec4f(vel, length(uNorm));

    // out of bounds / into the body -> respawn
    if (p.x < 0.0 || p.x > lx || p.y < 0.02 || p.y > ly || abs(p.z) > hz) {
      respawn = true;
    } else {
      let l = worldToLattice(p.xyz, U.grid);
      let ci = vec3i(round(l));
      let cell = u32((clamp(ci.z, 0, i32(U.grid.z) - 1) * i32(U.grid.y) +
        clamp(ci.y, 0, i32(U.grid.y) - 1)) * i32(U.grid.x) +
        clamp(ci.x, 0, i32(U.grid.x) - 1));
      if (mask[cell] == 1u) { respawn = true; }
    }
  }

  if (respawn) {
    let s = pid * 3u + u32(U.a.y);
    let r0 = rand01(s);
    let r1 = rand01(s + 1u);
    let r2 = rand01(s + 2u);
    p = vec4f(
      0.05 + r0 * 0.12 * lx,
      0.03 + r1 * r1 * 0.55 * ly,
      (r2 - 0.5) * 0.7 * U.grid.z * dx,
      2.0 + r0 * 6.0,
    );
    pvel[pid] = vec4f(0.0);
  }
  ppos[pid] = p;
}
`;
