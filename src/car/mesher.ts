// Surface-nets mesher: extracts the zero isosurface of the analytic car field
// into a triangle mesh for display. Also computes the frontal area (projection
// of the solid onto the YZ plane), which the sim needs for Cd/Cl references.

import type { CarParams } from './params';
import { carBounds, carField, carNormal } from './field';

export interface CarMesh {
  positions: Float32Array<ArrayBuffer>; // xyz, car-local coords
  normals: Float32Array<ArrayBuffer>;
  indices: Uint32Array<ArrayBuffer>;
  frontalArea: number; // m^2
  vertexCount: number;
  indexCount: number;
}

export function buildCarMesh(c: CarParams, cell = 0.024): CarMesh {
  const { min, max } = carBounds(c);
  const nx = Math.ceil((max[0] - min[0]) / cell) + 2;
  const ny = Math.ceil((max[1] - min[1]) / cell) + 2;
  const nz = Math.ceil((max[2] - min[2]) / cell) + 2;
  const ox = min[0] - cell * 0.5;
  const oy = min[1] - cell * 0.5;
  const oz = min[2] - cell * 0.5;

  // Sample the field on the grid; track YZ projection for frontal area.
  const field = new Float32Array(nx * ny * nz);
  const proj = new Uint8Array(ny * nz);
  let fi = 0;
  for (let k = 0; k < nz; k++) {
    const z = oz + k * cell;
    for (let j = 0; j < ny; j++) {
      const y = oy + j * cell;
      let hit = 0;
      for (let i = 0; i < nx; i++) {
        const v = carField(ox + i * cell, y, z, c);
        field[fi++] = v;
        if (v > 0) hit = 1;
      }
      // Only count area above ground (y >= 0).
      if (hit && y >= 0) proj[k * ny + j] = 1;
    }
  }
  let projCount = 0;
  for (let i = 0; i < proj.length; i++) projCount += proj[i];
  const frontalArea = projCount * cell * cell;

  const sample = (i: number, j: number, k: number) => field[(k * ny + j) * nx + i];

  // One vertex per cell that straddles the surface.
  const cnx = nx - 1, cny = ny - 1, cnz = nz - 1;
  const cellVert = new Int32Array(cnx * cny * cnz).fill(-1);
  const positions: number[] = [];

  const corner = new Float32Array(8);
  for (let k = 0; k < cnz; k++) {
    for (let j = 0; j < cny; j++) {
      for (let i = 0; i < cnx; i++) {
        corner[0] = sample(i, j, k);
        corner[1] = sample(i + 1, j, k);
        corner[2] = sample(i, j + 1, k);
        corner[3] = sample(i + 1, j + 1, k);
        corner[4] = sample(i, j, k + 1);
        corner[5] = sample(i + 1, j, k + 1);
        corner[6] = sample(i, j + 1, k + 1);
        corner[7] = sample(i + 1, j + 1, k + 1);
        let inside = 0;
        for (let m = 0; m < 8; m++) if (corner[m] > 0) inside++;
        if (inside === 0 || inside === 8) continue;

        // Average of edge crossings.
        let px = 0, py = 0, pz = 0, n = 0;
        const edge = (a: number, b: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number) => {
          const fa = corner[a], fb = corner[b];
          if ((fa > 0) === (fb > 0)) return;
          const tt = fa / (fa - fb);
          px += ax + (bx - ax) * tt;
          py += ay + (by - ay) * tt;
          pz += az + (bz - az) * tt;
          n++;
        };
        // corner m local offsets: x = m&1, y = (m>>1)&1, z = (m>>2)&1
        edge(0, 1, 0, 0, 0, 1, 0, 0); edge(2, 3, 0, 1, 0, 1, 1, 0);
        edge(4, 5, 0, 0, 1, 1, 0, 1); edge(6, 7, 0, 1, 1, 1, 1, 1);
        edge(0, 2, 0, 0, 0, 0, 1, 0); edge(1, 3, 1, 0, 0, 1, 1, 0);
        edge(4, 6, 0, 0, 1, 0, 1, 1); edge(5, 7, 1, 0, 1, 1, 1, 1);
        edge(0, 4, 0, 0, 0, 0, 0, 1); edge(1, 5, 1, 0, 0, 1, 0, 1);
        edge(2, 6, 0, 1, 0, 0, 1, 1); edge(3, 7, 1, 1, 0, 1, 1, 1);
        if (n === 0) continue;

        cellVert[(k * cny + j) * cnx + i] = positions.length / 3;
        positions.push(
          ox + (i + px / n) * cell,
          oy + (j + py / n) * cell,
          oz + (k + pz / n) * cell,
        );
      }
    }
  }

  // Quads across every sign-changing grid edge, connecting the 4 cells around it.
  const indices: number[] = [];
  const cv = (i: number, j: number, k: number) => cellVert[(k * cny + j) * cnx + i];
  const quad = (a: number, b: number, cc: number, d: number, flip: boolean) => {
    if (a < 0 || b < 0 || cc < 0 || d < 0) return;
    if (flip) indices.push(a, d, cc, a, cc, b);
    else indices.push(a, b, cc, a, cc, d);
  };

  for (let k = 1; k < cnz; k++) {
    for (let j = 1; j < cny; j++) {
      for (let i = 1; i < cnx; i++) {
        const f0 = sample(i, j, k);
        // x-edge from (i,j,k) to (i+1,j,k): cells sharing it vary in (j,k)
        if ((f0 > 0) !== (sample(i + 1, j, k) > 0)) {
          quad(cv(i, j - 1, k - 1), cv(i, j, k - 1), cv(i, j, k), cv(i, j - 1, k), f0 > 0);
        }
        // y-edge
        if ((f0 > 0) !== (sample(i, j + 1, k) > 0)) {
          quad(cv(i - 1, j, k - 1), cv(i - 1, j, k), cv(i, j, k), cv(i, j, k - 1), f0 > 0);
        }
        // z-edge
        if ((f0 > 0) !== (sample(i, j, k + 1) > 0)) {
          quad(cv(i - 1, j - 1, k), cv(i, j - 1, k), cv(i, j, k), cv(i - 1, j, k), f0 > 0);
        }
      }
    }
  }

  const posArr = new Float32Array(positions);
  const norArr = new Float32Array(posArr.length);
  for (let v = 0; v < posArr.length; v += 3) {
    const [nxx, nyy, nzz] = carNormal(posArr[v], posArr[v + 1], posArr[v + 2], c);
    norArr[v] = nxx; norArr[v + 1] = nyy; norArr[v + 2] = nzz;
  }

  return {
    positions: posArr,
    normals: norArr,
    indices: new Uint32Array(indices),
    frontalArea,
    vertexCount: posArr.length / 3,
    indexCount: indices.length,
  };
}
