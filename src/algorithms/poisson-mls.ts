import type { RigControl } from './rig-deformation';
import type { SurfaceInfluence } from './surface-weights';

type Vec3 = readonly [number, number, number];
type PoissonControl = RigControl & { readonly pinned?: boolean };

interface Control {
  anchor: Vec3;
  offset: Vec3;
  worldOffset: Vec3;
  gradient: readonly number[];
  rotationScale: number;
  pinned: boolean;
  vertex?: number;
}

interface Graph {
  from: Uint32Array;
  to: Uint32Array;
  weight: Float64Array;
  screen: Float64Array;
  diagonal: Float64Array;
}

const zero: Vec3 = [0, 0, 0];

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function makeGraph(rest: Float64Array, indices: Uint32Array): Graph {
  const count = rest.length / 3;
  const edges = new Map<number, number>();
  const masses = new Float64Array(count);
  const add = (i: number, j: number, cotangent: number) => {
    const key = Math.min(i, j) * count + Math.max(i, j);
    edges.set(key, (edges.get(key) ?? 0) + 0.5 * cotangent);
  };
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
    if (Math.max(a, b, c) >= count) throw new RangeError(`Face ${i / 3} references a missing vertex.`);
    const ab: Vec3 = [rest[3 * b] - rest[3 * a], rest[3 * b + 1] - rest[3 * a + 1], rest[3 * b + 2] - rest[3 * a + 2]];
    const ac: Vec3 = [rest[3 * c] - rest[3 * a], rest[3 * c + 1] - rest[3 * a + 1], rest[3 * c + 2] - rest[3 * a + 2]];
    const bc: Vec3 = [ac[0] - ab[0], ac[1] - ab[1], ac[2] - ab[2]];
    const area = Math.hypot(ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]);
    if (area <= 1e-12 * Math.max(dot(ab, ab), dot(ac, ac), dot(bc, bc))) continue;
    add(b, c, dot(ab, ac) / area);
    add(a, c, -dot(ab, bc) / area);
    add(a, b, dot(ac, bc) / area);
    masses[a] += area / 6;
    masses[b] += area / 6;
    masses[c] += area / 6;
  }

  const from = new Uint32Array(edges.size);
  const to = new Uint32Array(edges.size);
  const weight = new Float64Array(edges.size);
  const diagonal = new Float64Array(count);
  let edge = 0;
  for (const [key, cotangent] of edges) {
    const a = Math.floor(key / count);
    const b = key % count;
    const positive = Math.max(0.005, Math.min(250, cotangent));
    from[edge] = a;
    to[edge] = b;
    weight[edge++] = positive;
    diagonal[a] += positive;
    diagonal[b] += positive;
  }

  const meanMass = masses.reduce((a, b) => a + b, 0) / count || 1;
  const screenScale = Math.max(0.05, 0.16 * diagonal.reduce((a, b) => a + b, 0) / count);
  const screen = masses.map((mass) => screenScale * Math.max(0.2, Math.min(4, mass / meanMass)));
  for (let i = 0; i < count; i++) diagonal[i] += screen[i];
  return { from, to, weight, screen, diagonal };
}

function normalizedRotationGradient(rotation: Vec3, strength: number): readonly number[] {
  const [x, y, z] = rotation.map((angle) => (angle % 360) * Math.PI / 180);
  const [cx, cy, cz] = [Math.cos(x), Math.cos(y), Math.cos(z)];
  const [sx, sy, sz] = [Math.sin(x), Math.sin(y), Math.sin(z)];
  return [
    cy * cz - 1, -cy * sz, sy,
    cx * sz + sx * sy * cz, cx * cz - sx * sy * sz - 1, -sx * cy,
    sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy - 1,
  ].map((value) => value * strength);
}

function alignBasis(covariance: Float64Array, basis: Float64Array): void {
  basis.fill(0);
  basis[0] = basis[4] = basis[8] = 1;
  const pairs = [[0, 1], [0, 2], [1, 2]] as const;
  for (let sweep = 0; sweep < 6; sweep++) {
    for (const [p, q] of pairs) {
      const off = covariance[3 * p + q];
      const a = covariance[3 * p + p];
      const b = covariance[3 * q + q];
      if (Math.abs(off) <= Math.max(a, b) * 1e-13 + 1e-28) continue;
      const pivot = (b - a) / (2 * off);
      const t = (pivot < 0 ? -1 : 1) / (Math.abs(pivot) + Math.hypot(1, pivot));
      const c = 1 / Math.hypot(1, t);
      const s = c * t;
      const k = 3 - p - q;
      const kp = covariance[3 * k + p];
      const kq = covariance[3 * k + q];
      covariance[3 * k + p] = covariance[3 * p + k] = c * kp - s * kq;
      covariance[3 * k + q] = covariance[3 * q + k] = s * kp + c * kq;
      covariance[3 * p + p] = a - t * off;
      covariance[3 * q + q] = b + t * off;
      covariance[3 * p + q] = covariance[3 * q + p] = 0;
      for (let row = 0; row < 3; row++) {
        const bp = basis[3 * row + p];
        const bq = basis[3 * row + q];
        basis[3 * row + p] = c * bp - s * bq;
        basis[3 * row + q] = s * bp + c * bq;
      }
    }
  }
}

function fitField(rest: Float64Array, controls: readonly Control[], radius: number, influence?: SurfaceInfluence) {
  const count = rest.length / 3;
  const values = new Float64Array(rest.length);
  const gradients = new Float64Array(count * 9);
  const support = new Float64Array(count);
  const weights = new Float64Array(controls.length);
  const covariance = new Float64Array(9);
  const crossCovariance = new Float64Array(9);
  const gradientPrior = new Float64Array(9);
  const basis = new Float64Array(9);
  const center = new Float64Array(3);
  const offset = new Float64Array(3);
  const displacement = new Float64Array(3);
  const width = 2 * Math.max(radius, 1e-10) ** 2;

  for (let vertex = 0; vertex < count; vertex++) {
    const i = 3 * vertex;
    let nearest = Infinity;
    if (influence) {
      let covered = 0;
      for (let j = 0; j < controls.length; j++) {
        const weight = influence.fields[j][vertex];
        weights[j] = weight;
        covered += weight;
      }
      support[vertex] = Math.min(1, covered);
    } else {
      let uncovered = 1;
      for (let j = 0; j < controls.length; j++) {
        const a = controls[j].anchor;
        const squared = (a[0] - rest[i]) ** 2 + (a[1] - rest[i + 1]) ** 2 + (a[2] - rest[i + 2]) ** 2;
        nearest = Math.min(nearest, squared);
        uncovered *= 1 - Math.exp(-squared / width);
        weights[j] = squared;
      }
      support[vertex] = 1 - uncovered;
    }
    if (support[vertex] < 1e-10) continue;

    center.fill(0);
    offset.fill(0);
    let sum = 0;
    for (let j = 0; j < controls.length; j++) {
      const w = influence ? weights[j] : Math.exp(-(weights[j] - nearest) / width);
      weights[j] = w;
      sum += w;
      for (let axis = 0; axis < 3; axis++) {
        center[axis] += w * controls[j].anchor[axis];
        offset[axis] += w * controls[j].offset[axis];
      }
    }
    for (let axis = 0; axis < 3; axis++) {
      center[axis] /= sum;
      offset[axis] /= sum;
    }

    covariance.fill(0);
    crossCovariance.fill(0);
    gradientPrior.fill(0);
    let rotationWeight = 0;
    for (let j = 0; j < controls.length; j++) {
      const control = controls[j];
      const weight = weights[j] / sum;
      rotationWeight += weight * control.rotationScale;
      for (let axis = 0; axis < 3; axis++) displacement[axis] = control.anchor[axis] - center[axis];
      for (let row = 0; row < 3; row++) {
        for (let column = 0; column < 3; column++) {
          const matrix = 3 * row + column;
          covariance[matrix] += weight * displacement[row] * displacement[column];
          crossCovariance[matrix] += weight * (control.offset[row] - offset[row]) * displacement[column];
          gradientPrior[matrix] += weight * control.gradient[matrix];
        }
      }
    }

    alignBasis(covariance, basis);
    // The damped inverse fits directions observed by the anchors. When there are rotations,
    // weighted derivatives guide the fit as well as filling missing directions.
    const cutoff = Math.max(1e-10, 2e-5 * Math.max(covariance[0], covariance[4], covariance[8]));
    const rotationRidge = 0.18 * rotationWeight * Math.min(radius, 2) ** 2;
    for (let mode = 0; mode < 3; mode++) {
      const eigenvalue = Math.max(0, covariance[4 * mode]);
      const p = eigenvalue / (eigenvalue * (eigenvalue + rotationRidge) + cutoff * cutoff);
      for (let row = 0; row < 3; row++) {
        let fitted = 0;
        let prior = 0;
        for (let column = 0; column < 3; column++) {
          const eigenvector = basis[3 * column + mode];
          fitted += crossCovariance[3 * row + column] * eigenvector;
          prior += gradientPrior[3 * row + column] * eigenvector;
        }
        const coefficient = prior + p * (fitted - prior * eigenvalue);
        for (let column = 0; column < 3; column++) {
          gradients[9 * vertex + 3 * row + column] += coefficient * basis[3 * column + mode];
        }
      }
    }
    for (let row = 0; row < 3; row++) {
      let value = offset[row];
      for (let column = 0; column < 3; column++) {
        value += gradients[9 * vertex + 3 * row + column] * (rest[i + column] - center[column]);
      }
      values[i + row] = value;
    }
  }
  return { values, gradients, support };
}

function solve(graph: Graph, fixed: Uint8Array, rhs: Float64Array, solution: Float64Array, iterations: number): void {
  const count = rhs.length;
  const r = rhs.slice();
  const d = new Float64Array(count);
  const change = new Float64Array(count);
  const multiply = (input: Float64Array) => {
    for (let i = 0; i < count; i++) change[i] = fixed[i] ? 0 : input[i] * graph.diagonal[i];
    for (let edge = 0; edge < graph.weight.length; edge++) {
      const a = graph.from[edge];
      const b = graph.to[edge];
      if (fixed[a] || fixed[b]) continue;
      const w = graph.weight[edge];
      change[a] -= w * input[b];
      change[b] -= w * input[a];
    }
  };

  multiply(solution);
  let energy = 0;
  for (let i = 0; i < count; i++) {
    r[i] = fixed[i] ? 0 : r[i] - change[i];
    d[i] = r[i] / graph.diagonal[i];
    energy += d[i] * r[i];
  }
  const tolerance = Math.max(energy * 1e-16, 1e-30);
  for (let iteration = 0; iteration < iterations && energy > tolerance; iteration++) {
    multiply(d);
    let denominator = 0;
    for (let i = 0; i < count; i++) denominator += d[i] * change[i];
    if (!(denominator > 0)) break;
    const step = energy / denominator;
    let nextEnergy = 0;
    for (let i = 0; i < count; i++) {
      solution[i] += step * d[i];
      r[i] -= step * change[i];
      nextEnergy += r[i] * r[i] / graph.diagonal[i];
    }
    const ratio = nextEnergy / energy;
    for (let i = 0; i < count; i++) d[i] = r[i] / graph.diagonal[i] + ratio * d[i];
    energy = nextEnergy;
  }
}

/** Reconstructs a locally fitted affine displacement field with screened surface Poisson editing. */
export class PoissonMlsDeformer {
  private readonly original: Float64Array;
  private readonly rest: Float64Array;
  private readonly center: Vec3;
  private readonly scale: number;
  private readonly graph: Graph;

  constructor(rest: Float64Array, indices: Uint32Array) {
    if (!rest.length || rest.length % 3 !== 0 || indices.length % 3 !== 0 || !rest.every(Number.isFinite)
      || !Number.isSafeInteger((rest.length / 3) ** 2)) {
      throw new RangeError('Poisson MLS needs finite XYZ positions and triangle indices.');
    }
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < rest.length; i++) {
      const axis = i % 3;
      lo[axis] = Math.min(lo[axis], rest[i]);
      hi[axis] = Math.max(hi[axis], rest[i]);
    }
    this.scale = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
    if (!Number.isFinite(this.scale)) throw new RangeError('The mesh dimensions exceed the Poisson MLS numeric range.');
    this.center = [lo[0] * 0.5 + hi[0] * 0.5, lo[1] * 0.5 + hi[1] * 0.5, lo[2] * 0.5 + hi[2] * 0.5];
    this.original = rest.slice();
    this.rest = rest.map((value, i) => (value - this.center[i % 3]) / this.scale);
    this.graph = makeGraph(this.rest, indices);
  }

  deform(controls: readonly PoissonControl[], radius: number, strength: number, iterations = 72, influence?: SurfaceInfluence): Float64Array {
    if (!controls.length || strength === 0) return this.original.slice();
    if (!Number.isFinite(radius) || radius <= 0 || !Number.isFinite(strength) || strength < 0
      || !Number.isInteger(iterations) || iterations <= 0) throw new RangeError('Expected positive MLS radius and solver iterations, and finite nonnegative strength.');

    const motion = controls.map((control): Control => {
      const pinned = control.pinned === true;
      const shift = pinned ? zero : control.offset;
      const rotation = pinned ? zero : control.rotation ?? zero;
      if ([control.anchor, shift, rotation].some((value) => value.length !== 3 || !value.every(Number.isFinite))) {
        throw new RangeError('Poisson MLS controls need finite XYZ anchors, offsets, and rotations.');
      }
      const worldOffset: Vec3 = [shift[0] * strength, shift[1] * strength, shift[2] * strength];
      const offset: Vec3 = [worldOffset[0] / this.scale, worldOffset[1] / this.scale, worldOffset[2] / this.scale];
      const p = control.anchor;
      const anchor: Vec3 = [(p[0] - this.center[0]) / this.scale, (p[1] - this.center[1]) / this.scale, (p[2] - this.center[2]) / this.scale];
      const gradient = normalizedRotationGradient(rotation, strength);
      if (![...offset, ...anchor, ...gradient].every(Number.isFinite)) throw new RangeError('A Poisson MLS control exceeds the mesh numeric range.');
      return { anchor, offset, worldOffset, pinned, vertex: control.vertex, gradient, rotationScale: Math.min(1, Math.hypot(...gradient)) };
    });
    if (motion.every(control => control.rotationScale === 0 && control.worldOffset.every(value => value === 0))) {
      return this.original.slice();
    }

    const constraints = new Map<number, Control>();
    const fixed = new Uint8Array(this.rest.length / 3);
    motion.forEach((control, j) => {
      let vertex = control.vertex;
      if (vertex === undefined) {
        const error = (i: number) => Math.hypot(this.rest[3 * i] - control.anchor[0],
          this.rest[3 * i + 1] - control.anchor[1], this.rest[3 * i + 2] - control.anchor[2]);
        if (influence) {
          const seed = influence.vertices[j];
          if (error(seed) <= 1e-9) vertex = seed;
        } else {
          let closest = Infinity;
          for (let i = 0; i < fixed.length; i++) {
            const distance = error(i);
            if (distance > 1e-9 || distance >= closest) continue;
            closest = distance;
            vertex = i;
          }
        }
      }
      if (vertex === undefined) return;
      if (!Number.isInteger(vertex) || vertex < 0 || vertex >= fixed.length) {
        throw new RangeError('A rig control refers to a missing bind vertex.');
      }
      if (fixed[vertex] && !control.pinned) return;
      constraints.set(vertex, control);
      fixed[vertex] = 1;
    });

    const { values, gradients, support } = fitField(this.rest, motion, radius / this.scale, influence);
    const { from, to, weight, screen } = this.graph;
    const result = this.original.slice();
    for (let axis = 0; axis < 3; axis++) {
      const solution = screen.map((_, i) => support[i] * values[3 * i + axis]);
      const rhs = screen.map((value, i) => value * solution[i]);
      for (const [index, control] of constraints) solution[index] = control.offset[axis];
      for (let edge = 0; edge < weight.length; edge++) {
        const a = from[edge];
        const b = to[edge];
        if (fixed[a] && fixed[b]) continue;
        // Midpoint edge derivative of the affine fit multiplied by the local support.
        let gradient = 0.5 * (support[b] - support[a]) * (values[3 * a + axis] + values[3 * b + axis]);
        for (let column = 0; column < 3; column++) {
          const ga = support[a] * gradients[9 * a + axis * 3 + column];
          const gb = support[b] * gradients[9 * b + axis * 3 + column];
          gradient += 0.5 * (ga + gb) * (this.rest[3 * b + column] - this.rest[3 * a + column]);
        }
        if (!fixed[a]) rhs[a] += weight[edge] * ((fixed[b] ? solution[b] : 0) - gradient);
        if (!fixed[b]) rhs[b] += weight[edge] * ((fixed[a] ? solution[a] : 0) + gradient);
      }
      solve(this.graph, fixed, rhs, solution, Math.min(iterations, 400));
      for (let i = 0; i < solution.length; i++) {
        const offset = constraints.get(i)?.worldOffset[axis] ?? this.scale * solution[i];
        if (offset === 0) continue;
        const point = result[3 * i + axis] + offset;
        if (!Number.isFinite(point)) throw new RangeError('Poisson MLS produced an out-of-range position.');
        result[3 * i + axis] = point;
      }
    }
    return result;
  }
}
