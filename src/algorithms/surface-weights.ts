type Point = readonly [number, number, number];
type Seed = { readonly anchor: Point; readonly vertex?: number };

export interface SurfaceInfluence {
  /** One field per control, indexed by bind vertex. Uncovered weight belongs to the rest shape. */
  readonly fields: readonly Float64Array[];
  readonly vertices: readonly number[];
}

interface SurfaceGraph {
  readonly mass: Float64Array;
  readonly degree: Float64Array;
  readonly offsets: Uint32Array;
  readonly lowerEnd: Uint32Array;
  readonly neighbors: Uint32Array;
  readonly weights: Float64Array;
}

function buildGraph(points: Float64Array, indices: Uint32Array): SurfaceGraph {
  const count = points.length / 3;
  const rows = Array.from({ length: count }, () => new Map<number, number>());
  const mass = new Float64Array(count);
  const add = (a: number, b: number, weight: number) => {
    const value = (rows[a].get(b) ?? 0) + weight;
    rows[a].set(b, value);
    rows[b].set(a, value);
  };
  for (let face = 0; face < indices.length; face += 3) {
    const a = indices[face], b = indices[face + 1], c = indices[face + 2];
    if (Math.max(a, b, c) >= count) throw new RangeError('A triangle refers to a missing vertex.');
    const ux = points[3 * b] - points[3 * a], uy = points[3 * b + 1] - points[3 * a + 1], uz = points[3 * b + 2] - points[3 * a + 2];
    const vx = points[3 * c] - points[3 * a], vy = points[3 * c + 1] - points[3 * a + 1], vz = points[3 * c + 2] - points[3 * a + 2];
    const wx = vx - ux, wy = vy - uy, wz = vz - uz;
    const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
    if (area <= 1e-12 * Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, wx * wx + wy * wy + wz * wz)) continue;
    const halfInverseArea = .5 / area;
    add(b, c, (ux * vx + uy * vy + uz * vz) * halfInverseArea);
    add(a, c, -(ux * wx + uy * wy + uz * wz) * halfInverseArea);
    add(a, b, (vx * wx + vy * wy + vz * wz) * halfInverseArea);
    mass[a] += area / 6;
    mass[b] += area / 6;
    mass[c] += area / 6;
  }
  const offsets = new Uint32Array(count + 1);
  const degree = new Float64Array(count);
  for (let vertex = 0; vertex < count; vertex++) offsets[vertex + 1] = offsets[vertex] + rows[vertex].size;
  const neighbors = new Uint32Array(offsets[count]);
  const weights = new Float64Array(offsets[count]);
  const lowerEnd = offsets.slice(0, count);
  for (let vertex = 0; vertex < count; vertex++) {
    let cursor = offsets[vertex];
    for (const neighbor of [...rows[vertex].keys()].sort((a, b) => a - b)) {
      // Positive cotangents give a discrete maximum principle, even on obtuse triangles.
      const weight = Math.max(.005, Math.min(250, rows[vertex].get(neighbor)!));
      neighbors[cursor] = neighbor;
      weights[cursor++] = weight;
      if (neighbor < vertex) lowerEnd[vertex]++;
      degree[vertex] += weight;
    }
    if (!mass[vertex]) mass[vertex] = 1;
  }
  return { mass, degree, offsets, lowerEnd, neighbors, weights };
}

/** The same screened Dirichlet system is reused for every bind seed. */
class DiffusionSystem {
  private readonly graph: SurfaceGraph;
  private readonly fixed: Uint8Array;
  private readonly diagonal: Float64Array;
  private readonly lower: Float64Array;
  private readonly factorDiagonal: Float64Array;
  private readonly factored: boolean;
  private readonly residual: Float64Array;
  private readonly direction: Float64Array;
  private readonly product: Float64Array;
  private readonly diffusion: number;

  constructor(graph: SurfaceGraph, fixed: Uint8Array, radius: number) {
    this.graph = graph;
    this.fixed = fixed;
    // Common rescaling keeps M + r² L representable for both short and long radii.
    const radiusSquared = Math.min(radius, 1e6) ** 2;
    const screening = 1 / Math.max(1, radiusSquared);
    this.diffusion = Math.min(1, radiusSquared);
    this.diagonal = graph.mass.map((mass, i) => screening * mass + this.diffusion * graph.degree[i]);
    this.lower = new Float64Array(graph.neighbors.length);
    this.factorDiagonal = new Float64Array(fixed.length);
    this.factored = this.factor();
    this.residual = new Float64Array(fixed.length);
    this.direction = new Float64Array(fixed.length);
    this.product = new Float64Array(fixed.length);
  }

  private factor(): boolean {
    // Incomplete Cholesky keeps the mesh's sparsity and is shared by all seed fields.
    const { graph: { offsets, lowerEnd, neighbors, weights }, fixed, lower, factorDiagonal } = this;
    for (let row = 0; row < fixed.length; row++) {
      if (fixed[row]) continue;
      let diagonal = this.diagonal[row];
      for (let edge = offsets[row]; edge < lowerEnd[row]; edge++) {
        const column = neighbors[edge];
        if (fixed[column]) continue;
        let value = -this.diffusion * weights[edge];
        let a = offsets[row], b = offsets[column];
        while (a < edge && b < lowerEnd[column]) {
          const left = neighbors[a], right = neighbors[b];
          if (left === right) value -= lower[a++] * lower[b++];
          else if (left < right) a++;
          else b++;
        }
        value /= factorDiagonal[column];
        lower[edge] = value;
        diagonal -= value * value;
      }
      if (!(diagonal > this.diagonal[row] * 1e-14)) return false;
      factorDiagonal[row] = Math.sqrt(diagonal);
    }
    return true;
  }

  private precondition(out: Float64Array): number {
    const { graph: { offsets, lowerEnd, neighbors }, fixed, lower, factorDiagonal: diagonal, residual } = this;
    if (this.factored) {
      for (let row = 0; row < fixed.length; row++) {
        if (fixed[row]) { out[row] = 0; continue; }
        let value = residual[row];
        for (let edge = offsets[row]; edge < lowerEnd[row]; edge++) value -= lower[edge] * out[neighbors[edge]];
        out[row] = value / diagonal[row];
      }
      for (let row = fixed.length - 1; row >= 0; row--) {
        if (fixed[row]) continue;
        const value = out[row] / diagonal[row];
        out[row] = value;
        for (let edge = offsets[row]; edge < lowerEnd[row]; edge++) out[neighbors[edge]] -= lower[edge] * value;
      }
    } else {
      for (let i = 0; i < fixed.length; i++) out[i] = fixed[i] ? 0 : residual[i] / this.diagonal[i];
    }
    let norm = 0;
    for (let i = 0; i < fixed.length; i++) norm += residual[i] * out[i];
    return norm;
  }

  solve(seed: number): Float64Array {
    const { graph: { offsets, neighbors, weights }, fixed, diagonal, residual, direction, product, diffusion } = this;
    const values = new Float64Array(fixed.length);
    residual.fill(0);
    values[seed] = 1;
    for (let edge = offsets[seed]; edge < offsets[seed + 1]; edge++) {
      const neighbor = neighbors[edge];
      if (!fixed[neighbor]) residual[neighbor] = diffusion * weights[edge];
    }
    let norm = this.precondition(direction);
    const tolerance = Math.max(norm * 1e-14, 1e-36);
    for (let iteration = 0; iteration < Math.min(400, fixed.length) && norm > tolerance; iteration++) {
      let curvature = 0;
      for (let i = 0; i < fixed.length; i++) {
        if (fixed[i]) continue;
        let neighborValue = 0;
        for (let edge = offsets[i]; edge < offsets[i + 1]; edge++) neighborValue += weights[edge] * direction[neighbors[edge]];
        product[i] = diagonal[i] * direction[i] - diffusion * neighborValue;
        curvature += direction[i] * product[i];
      }
      if (!(curvature > 0)) break;
      const step = norm / curvature;
      for (let i = 0; i < fixed.length; i++) {
        if (fixed[i]) continue;
        values[i] += step * direction[i];
        residual[i] -= step * product[i];
      }
      const next = this.precondition(product);
      const ratio = next / norm;
      for (let i = 0; i < fixed.length; i++) direction[i] = product[i] + ratio * direction[i];
      norm = next;
    }
    for (let i = 0; i < fixed.length; i++) values[i] = Math.min(1, Math.max(0, values[i]));
    return values;
  }
}

/** Surface influence from (M + r² L)u = 0 with Dirichlet values on the rig vertices. */
export class SurfaceWeights {
  private readonly points: Float64Array;
  private readonly graph: SurfaceGraph;
  private readonly unit: number;
  private readonly origin: Point;
  private readonly span: number;
  private cached?: { radius: number; vertices: number[]; fields: Float64Array[] };

  constructor(rest: Float64Array, indices: Uint32Array) {
    if (!rest.length || rest.length % 3 || indices.length % 3 || !rest.every(Number.isFinite)) {
      throw new RangeError('Surface weights need finite XYZ positions and triangle indices.');
    }
    this.unit = rest.reduce((scale, value) => Math.max(scale, Math.abs(value)), 0) || 1;
    this.origin = [rest[0], rest[1], rest[2]];
    const delta = rest.map((value, i) => this.offset(value, i % 3));
    this.span = delta.reduce((scale, value) => Math.max(scale, Math.abs(value)), 0) || 1;
    this.points = delta.map(value => value / this.span);
    this.graph = buildGraph(this.points, indices);
  }

  private offset(value: number, axis: number): number {
    const origin = this.origin[axis];
    const delta = value - origin;
    return Number.isFinite(delta) ? delta / this.unit : value / this.unit - origin / this.unit;
  }

  private seed(control: Seed): number {
    if (control.vertex !== undefined) {
      if (!Number.isInteger(control.vertex) || control.vertex < 0 || control.vertex >= this.points.length / 3) {
        throw new RangeError('A rig control refers to a missing bind vertex.');
      }
      return control.vertex;
    }
    const anchor = control.anchor.map((value, axis) => this.offset(value, axis) / this.span);
    let closest = Infinity;
    let seed = 0;
    for (let i = 0; i < this.points.length; i += 3) {
      const distance = Math.hypot(this.points[i] - anchor[0], this.points[i + 1] - anchor[1], this.points[i + 2] - anchor[2]);
      if (distance < closest) {
        closest = distance;
        seed = i / 3;
      }
    }
    return seed;
  }

  forControls(controls: readonly Seed[], radius: number): SurfaceInfluence {
    if (!(radius > 0) || !Number.isFinite(radius)) throw new RangeError('Radius must be positive and finite.');
    const vertices = controls.map(control => this.seed(control));
    const multiplicities = new Map<number, number>();
    for (const vertex of vertices) multiplicities.set(vertex, (multiplicities.get(vertex) ?? 0) + 1);
    const distinct = [...multiplicities.keys()].sort((a, b) => a - b);
    if (!distinct.length) return { fields: [], vertices };

    const cached = this.cached;
    if (!cached || cached.radius !== radius || distinct.length !== cached.vertices.length || distinct.some((vertex, i) => vertex !== cached.vertices[i])) {
      const fixed = new Uint8Array(this.points.length / 3);
      for (const vertex of distinct) fixed[vertex] = 1;
      const system = new DiffusionSystem(this.graph, fixed, (radius / this.unit) / this.span);
      const fields = distinct.map(vertex => system.solve(vertex));
      // Correct round-off if independent iterative solves drift above unit total applied influence.
      for (let vertex = 0; vertex < fixed.length; vertex++) {
        let sum = 0;
        for (const field of fields) sum += field[vertex];
        if (sum > 1) for (const field of fields) field[vertex] /= sum;
      }
      this.cached = { radius, vertices: distinct, fields };
    }

    const byVertex = new Map(distinct.map((vertex, i) => {
      const field = this.cached!.fields[i];
      const multiplicity = multiplicities.get(vertex)!;
      return [vertex, multiplicity === 1 ? field : field.map(value => value / multiplicity)] as const;
    }));
    return { fields: vertices.map(vertex => byVertex.get(vertex)!), vertices };
  }
}
