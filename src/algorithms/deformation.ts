export type Constraint = {
  index: number;
  position: readonly [number, number, number];
};

type SolveOptions = {
  iterations?: number;
  initial?: Float64Array;
};

type MeshGraph = {
  offsets: Uint32Array;
  neighbors: Uint32Array;
  weights: Float64Array;
  diagonal: Float64Array;
  components: Uint32Array;
  componentCount: number;
};

function makeGraph(rest: Float64Array, indices: Uint32Array): MeshGraph {
  const vertexCount = rest.length / 3;
  const adjacency = Array.from({ length: vertexCount }, () => new Map<number, number>());
  const addWeight = (first: number, second: number, weight: number) => {
    const total = (adjacency[first].get(second) ?? 0) + weight;
    adjacency[first].set(second, total);
    adjacency[second].set(first, total);
  };

  for (let face = 0; face < indices.length; face += 3) {
    const a = indices[face];
    const b = indices[face + 1];
    const c = indices[face + 2];
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount) {
      throw new RangeError(`Face ${face / 3} has an out-of-range vertex index.`);
    }

    const ax = rest[a * 3];
    const ay = rest[a * 3 + 1];
    const az = rest[a * 3 + 2];
    const abx = rest[b * 3] - ax;
    const aby = rest[b * 3 + 1] - ay;
    const abz = rest[b * 3 + 2] - az;
    const acx = rest[c * 3] - ax;
    const acy = rest[c * 3 + 1] - ay;
    const acz = rest[c * 3 + 2] - az;
    const bcx = acx - abx;
    const bcy = acy - aby;
    const bcz = acz - abz;
    const doubleArea = Math.hypot(aby * acz - abz * acy, abz * acx - abx * acz, abx * acy - aby * acx);
    const longestEdgeSquared = Math.max(
      abx * abx + aby * aby + abz * abz,
      acx * acx + acy * acy + acz * acz,
      bcx * bcx + bcy * bcy + bcz * bcz,
    );
    if (doubleArea <= longestEdgeSquared * 1e-12) continue;

    const halfInverseArea = 0.5 / doubleArea;
    addWeight(b, c, (abx * acx + aby * acy + abz * acz) * halfInverseArea);
    addWeight(a, c, -(abx * bcx + aby * bcy + abz * bcz) * halfInverseArea);
    addWeight(a, b, (acx * bcx + acy * bcy + acz * bcz) * halfInverseArea);
  }

  const offsets = new Uint32Array(vertexCount + 1);
  for (let i = 0; i < vertexCount; i++) offsets[i + 1] = offsets[i] + adjacency[i].size;
  const neighbors = new Uint32Array(offsets[vertexCount]);
  const weights = new Float64Array(neighbors.length);
  const diagonal = new Float64Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    let edge = offsets[i];
    for (const neighbor of [...adjacency[i].keys()].sort((a, b) => a - b)) {
      // A positive bounded weight keeps the ARAP energy well defined on obtuse and sliver triangles.
      const weight = Math.min(1e4, Math.max(1e-4, adjacency[i].get(neighbor)!));
      neighbors[edge] = neighbor;
      weights[edge++] = weight;
      diagonal[i] += weight;
    }
  }

  const components = new Uint32Array(vertexCount);
  const unvisited = 0xffffffff;
  components.fill(unvisited);
  const pending = new Uint32Array(vertexCount);
  let componentCount = 0;
  for (let start = 0; start < vertexCount; start++) {
    if (components[start] !== unvisited) continue;
    let size = 1;
    pending[0] = start;
    components[start] = componentCount;
    while (size > 0) {
      const vertex = pending[--size];
      for (let edge = offsets[vertex]; edge < offsets[vertex + 1]; edge++) {
        const neighbor = neighbors[edge];
        if (components[neighbor] === unvisited) {
          components[neighbor] = componentCount;
          pending[size++] = neighbor;
        }
      }
    }
    componentCount++;
  }
  return { offsets, neighbors, weights, diagonal, components, componentCount };
}

class SparseSystem {
  private readonly offsets: Uint32Array;
  private readonly neighbors: Uint32Array;
  private readonly weights: Float64Array;
  private readonly diagonal: Float64Array;
  private readonly lowerEnd: Uint32Array;
  private readonly lower: Float64Array;
  private readonly lowerDiagonal: Float64Array;
  private readonly hasFactor: boolean;
  private readonly residual: Float64Array;
  private readonly direction: Float64Array;
  private readonly work: Float64Array;

  constructor(graph: MeshGraph, free: readonly number[], reducedIndex: Int32Array) {
    const count = free.length;
    this.diagonal = new Float64Array(count);
    this.offsets = new Uint32Array(count + 1);
    this.lowerEnd = new Uint32Array(count);
    const neighbors: number[] = [];
    const weights: number[] = [];
    for (let i = 0; i < count; i++) {
      const vertex = free[i];
      let lowerCount = 0;
      this.diagonal[i] = graph.diagonal[vertex];
      for (let k = graph.offsets[vertex]; k < graph.offsets[vertex + 1]; k++) {
        const neighbor = reducedIndex[graph.neighbors[k]];
        if (neighbor < 0) continue;
        if (neighbor < i) lowerCount++;
        neighbors.push(neighbor);
        weights.push(graph.weights[k]);
      }
      this.lowerEnd[i] = this.offsets[i] + lowerCount;
      this.offsets[i + 1] = neighbors.length;
    }
    this.neighbors = Uint32Array.from(neighbors);
    this.weights = Float64Array.from(weights);
    this.lower = new Float64Array(neighbors.length);
    this.lowerDiagonal = new Float64Array(count);
    this.hasFactor = this.factor();
    this.residual = new Float64Array(count);
    this.direction = new Float64Array(count);
    this.work = new Float64Array(count);
  }

  // Incomplete Cholesky on the existing lower-triangular sparsity pattern.
  private factor(): boolean {
    for (let row = 0; row < this.diagonal.length; row++) {
      let pivot = this.diagonal[row];
      for (let k = this.offsets[row]; k < this.lowerEnd[row]; k++) {
        const column = this.neighbors[k];
        let value = -this.weights[k];
        let a = this.offsets[row];
        let b = this.offsets[column];
        while (a < k && b < this.lowerEnd[column]) {
          const first = this.neighbors[a];
          const second = this.neighbors[b];
          if (first === second) value -= this.lower[a++] * this.lower[b++];
          else if (first < second) a++;
          else b++;
        }
        value /= this.lowerDiagonal[column];
        this.lower[k] = value;
        pivot -= value * value;
      }
      if (!(pivot > 1e-14 * this.diagonal[row])) return false;
      this.lowerDiagonal[row] = Math.sqrt(pivot);
    }
    return true;
  }

  private multiply(input: Float64Array, output: Float64Array): void {
    for (let i = 0; i < input.length; i++) {
      let value = this.diagonal[i] * input[i];
      for (let k = this.offsets[i]; k < this.offsets[i + 1]; k++) {
        value -= this.weights[k] * input[this.neighbors[k]];
      }
      output[i] = value;
    }
  }

  private precondition(input: Float64Array, output: Float64Array): void {
    if (!this.hasFactor) {
      for (let i = 0; i < input.length; i++) output[i] = input[i] / this.diagonal[i];
      return;
    }
    for (let i = 0; i < input.length; i++) {
      let value = input[i];
      for (let k = this.offsets[i]; k < this.lowerEnd[i]; k++) {
        value -= this.lower[k] * output[this.neighbors[k]];
      }
      output[i] = value / this.lowerDiagonal[i];
    }
    for (let i = input.length - 1; i >= 0; i--) {
      const value = output[i] / this.lowerDiagonal[i];
      output[i] = value;
      for (let k = this.offsets[i]; k < this.lowerEnd[i]; k++) {
        output[this.neighbors[k]] -= this.lower[k] * value;
      }
    }
  }

  solve(solution: Float64Array, rhs: Float64Array): void {
    const { residual, direction, work } = this;
    const count = solution.length;
    this.multiply(solution, work);
    let rhsSquared = 0;
    let residualSquared = 0;
    for (let i = 0; i < count; i++) {
      const error = rhs[i] - work[i];
      residual[i] = error;
      residualSquared += error * error;
      rhsSquared += rhs[i] * rhs[i];
    }
    const toleranceSquared = Math.max(1, rhsSquared) * 1e-16;
    if (residualSquared <= toleranceSquared) return;

    this.precondition(residual, direction);
    let rho = 0;
    for (let i = 0; i < count; i++) rho += residual[i] * direction[i];
    // The budget bounds interactive work. The outer iteration warm-starts the next solve.
    for (let iteration = 0; iteration < Math.min(count, 160); iteration++) {
      this.multiply(direction, work);
      let curvature = 0;
      for (let i = 0; i < count; i++) curvature += direction[i] * work[i];
      if (!(rho > 0 && curvature > 0)) return;
      const step = rho / curvature;
      residualSquared = 0;
      for (let i = 0; i < count; i++) {
        solution[i] += step * direction[i];
        residual[i] -= step * work[i];
        residualSquared += residual[i] * residual[i];
      }
      if (residualSquared <= toleranceSquared) return;

      this.precondition(residual, work);
      let nextRho = 0;
      for (let i = 0; i < count; i++) nextRho += residual[i] * work[i];
      const beta = nextRho / rho;
      for (let i = 0; i < count; i++) direction[i] = work[i] + beta * direction[i];
      rho = nextRho;
    }
  }
}

const identityRotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function fitRotation(
  covariance: Float64Array,
  matrix: Float64Array,
  vectors: Float64Array,
  output: Float64Array,
  offset: number,
): void {
  let scale = 0;
  for (const value of covariance) scale = Math.max(scale, Math.abs(value));
  if (scale === 0) {
    output.set(identityRotation, offset);
    return;
  }

  // The largest eigenvector of Horn's symmetric matrix is the best-fit proper rotation.
  const xx = covariance[0] / scale;
  const xy = covariance[1] / scale;
  const xz = covariance[2] / scale;
  const yx = covariance[3] / scale;
  const yy = covariance[4] / scale;
  const yz = covariance[5] / scale;
  const zx = covariance[6] / scale;
  const zy = covariance[7] / scale;
  const zz = covariance[8] / scale;
  matrix[0] = xx + yy + zz;
  matrix[1] = matrix[4] = yz - zy;
  matrix[2] = matrix[8] = zx - xz;
  matrix[3] = matrix[12] = xy - yx;
  matrix[5] = xx - yy - zz;
  matrix[6] = matrix[9] = xy + yx;
  matrix[7] = matrix[13] = zx + xz;
  matrix[10] = -xx + yy - zz;
  matrix[11] = matrix[14] = yz + zy;
  matrix[15] = -xx - yy + zz;
  vectors.fill(0);
  vectors[0] = vectors[5] = vectors[10] = vectors[15] = 1;

  // Cyclic Jacobi avoids the starting-vector issues of power iteration near 180 degrees.
  for (let sweep = 0; sweep < 8; sweep++) {
    let changed = false;
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 4; q++) {
        const pq = matrix[p * 4 + q];
        if (Math.abs(pq) <= 1e-12) continue;
        changed = true;
        const tau = (matrix[q * 5] - matrix[p * 5]) / (2 * pq);
        const tangent = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau * tau));
        const cosine = 1 / Math.sqrt(1 + tangent * tangent);
        const sine = tangent * cosine;
        matrix[p * 5] -= tangent * pq;
        matrix[q * 5] += tangent * pq;
        matrix[p * 4 + q] = matrix[q * 4 + p] = 0;
        for (let row = 0; row < 4; row++) {
          if (row !== p && row !== q) {
            const rp = matrix[row * 4 + p];
            const rq = matrix[row * 4 + q];
            matrix[row * 4 + p] = matrix[p * 4 + row] = cosine * rp - sine * rq;
            matrix[row * 4 + q] = matrix[q * 4 + row] = sine * rp + cosine * rq;
          }
          const vp = vectors[row * 4 + p];
          const vq = vectors[row * 4 + q];
          vectors[row * 4 + p] = cosine * vp - sine * vq;
          vectors[row * 4 + q] = sine * vp + cosine * vq;
        }
      }
    }
    if (!changed) break;
  }

  let largest = 0;
  for (let i = 1; i < 4; i++) {
    if (matrix[i * 5] > matrix[largest * 5]) largest = i;
  }
  // When the fit is underdetermined, prefer the nearest rotation to identity.
  let w = 0;
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < 4; i++) {
    if (matrix[largest * 5] - matrix[i * 5] > 1e-10) continue;
    const projection = vectors[i];
    w += projection * vectors[i];
    x += projection * vectors[4 + i];
    y += projection * vectors[8 + i];
    z += projection * vectors[12 + i];
  }
  let norm = Math.sqrt(w * w + x * x + y * y + z * z);
  if (norm <= 1e-8) {
    w = vectors[largest];
    x = vectors[4 + largest];
    y = vectors[8 + largest];
    z = vectors[12 + largest];
    norm = 1;
  }
  w /= norm;
  x /= norm;
  y /= norm;
  z /= norm;
  output[offset] = 1 - 2 * (y * y + z * z);
  output[offset + 1] = 2 * (x * y - z * w);
  output[offset + 2] = 2 * (x * z + y * w);
  output[offset + 3] = 2 * (x * y + z * w);
  output[offset + 4] = 1 - 2 * (x * x + z * z);
  output[offset + 5] = 2 * (y * z - x * w);
  output[offset + 6] = 2 * (x * z - y * w);
  output[offset + 7] = 2 * (y * z + x * w);
  output[offset + 8] = 1 - 2 * (x * x + y * y);
}

type Binding = {
  key: string;
  active: number[];
  free: number[];
  reducedIndex: Int32Array;
  system: SparseSystem;
};

/** Surface ARAP with exact vertex constraints and a fixed rest shape. */
export class SurfaceDeformer {
  private readonly original: Float64Array;
  private readonly rest: Float64Array;
  private readonly center: Float64Array;
  private readonly scale: number;
  private readonly graph: MeshGraph;
  private binding?: Binding;

  constructor(rest: Float64Array, indices: Uint32Array) {
    if (rest.length === 0 || rest.length % 3 !== 0 || indices.length % 3 !== 0) {
      throw new RangeError("Expected packed XYZ positions and triangle indices.");
    }
    const min = new Float64Array([Infinity, Infinity, Infinity]);
    const max = new Float64Array([-Infinity, -Infinity, -Infinity]);
    for (let i = 0; i < rest.length; i++) {
      const value = rest[i];
      if (!Number.isFinite(value)) throw new RangeError("The mesh must have finite positions.");
      const axis = i % 3;
      min[axis] = Math.min(min[axis], value);
      max[axis] = Math.max(max[axis], value);
    }
    const span = max.map((value, axis) => value - min[axis]);
    this.scale = Math.max(span[0], span[1], span[2]) || 1;
    if (!Number.isFinite(this.scale)) throw new RangeError("The mesh dimensions exceed the numeric range.");
    this.center = min.map((value, axis) => value + span[axis] / 2);
    this.original = rest.slice();
    this.rest = rest.map((value, i) => (value - this.center[i % 3]) / this.scale);
    this.graph = makeGraph(this.rest, indices);
  }

  private bind(indices: number[]): Binding {
    indices.sort((a, b) => a - b);
    const key = indices.join(",");
    if (this.binding?.key === key) return this.binding;

    const { components, componentCount } = this.graph;
    const hasConstraint = new Uint8Array(componentCount);
    const pinned = new Set(indices);
    for (const index of indices) hasConstraint[components[index]] = 1;
    const active: number[] = [];
    const free: number[] = [];
    const reducedIndex = new Int32Array(components.length).fill(-1);
    for (let vertex = 0; vertex < components.length; vertex++) {
      if (!hasConstraint[components[vertex]]) continue;
      active.push(vertex);
      if (pinned.has(vertex)) continue;
      reducedIndex[vertex] = free.length;
      free.push(vertex);
    }
    const system = new SparseSystem(this.graph, free, reducedIndex);
    this.binding = { key, active, free, reducedIndex, system };
    return this.binding;
  }

  private prepare(
    binding: Binding,
    pinned: Map<number, Constraint["position"]>,
    initial: Float64Array | undefined,
  ): Float64Array {
    const { components, componentCount } = this.graph;
    const displacement = new Float64Array(componentCount * 3);
    const pinCount = new Uint32Array(componentCount);
    const positions = this.rest.slice();
    for (const [vertex, target] of pinned) {
      const component = components[vertex];
      pinCount[component]++;
      for (let axis = 0; axis < 3; axis++) {
        const index = vertex * 3 + axis;
        const value = (target[axis] - this.center[axis]) / this.scale;
        if (!Number.isFinite(value)) throw new RangeError("A constraint exceeds the mesh's numeric range.");
        positions[index] = value;
        displacement[component * 3 + axis] += value - this.rest[index];
      }
    }
    for (const vertex of binding.free) {
      const component = components[vertex];
      for (let axis = 0; axis < 3; axis++) {
        const index = vertex * 3 + axis;
        const value = initial
          ? (initial[index] - this.center[axis]) / this.scale
          : this.rest[index] + displacement[component * 3 + axis] / pinCount[component];
        if (!Number.isFinite(value)) throw new RangeError("Initial mesh positions must be finite at the rest scale.");
        positions[index] = value;
      }
    }
    return positions;
  }

  private localStep(
    active: readonly number[],
    positions: Float64Array,
    rotations: Float64Array,
    covariance: Float64Array,
    matrix: Float64Array,
    vectors: Float64Array,
  ): void {
    const { offsets, neighbors, weights } = this.graph;
    const rest = this.rest;
    for (const vertex of active) {
      const i = vertex * 3;
      covariance.fill(0);
      for (let edge = offsets[vertex]; edge < offsets[vertex + 1]; edge++) {
        const j = neighbors[edge] * 3;
        const weight = weights[edge];
        const px = weight * (rest[i] - rest[j]);
        const py = weight * (rest[i + 1] - rest[j + 1]);
        const pz = weight * (rest[i + 2] - rest[j + 2]);
        const qx = positions[i] - positions[j];
        const qy = positions[i + 1] - positions[j + 1];
        const qz = positions[i + 2] - positions[j + 2];
        covariance[0] += px * qx;
        covariance[1] += px * qy;
        covariance[2] += px * qz;
        covariance[3] += py * qx;
        covariance[4] += py * qy;
        covariance[5] += py * qz;
        covariance[6] += pz * qx;
        covariance[7] += pz * qy;
        covariance[8] += pz * qz;
      }
      fitRotation(covariance, matrix, vectors, rotations, vertex * 9);
    }
  }

  private globalStep(
    binding: Binding,
    positions: Float64Array,
    rotations: Float64Array,
    rhs: readonly Float64Array[],
    solution: Float64Array,
  ): number {
    const { offsets, neighbors, weights } = this.graph;
    const { free, reducedIndex, system } = binding;
    const rest = this.rest;
    for (const coordinate of rhs) coordinate.fill(0);
    for (let row = 0; row < free.length; row++) {
      const vertex = free[row];
      const i = vertex * 3;
      for (let edge = offsets[vertex]; edge < offsets[vertex + 1]; edge++) {
        const neighbor = neighbors[edge];
        const j = neighbor * 3;
        const dx = rest[i] - rest[j];
        const dy = rest[i + 1] - rest[j + 1];
        const dz = rest[i + 2] - rest[j + 2];
        const weight = weights[edge];
        const pinned = reducedIndex[neighbor] < 0;
        for (let axis = 0; axis < 3; axis++) {
          const a = vertex * 9 + axis * 3;
          const b = neighbor * 9 + axis * 3;
          const term = 0.5 * (
            (rotations[a] + rotations[b]) * dx
            + (rotations[a + 1] + rotations[b + 1]) * dy
            + (rotations[a + 2] + rotations[b + 2]) * dz
          );
          rhs[axis][row] += weight * (term + (pinned ? positions[j + axis] : 0));
        }
      }
    }

    let changeSquared = 0;
    for (let axis = 0; axis < 3; axis++) {
      for (let i = 0; i < free.length; i++) solution[i] = positions[free[i] * 3 + axis];
      system.solve(solution, rhs[axis]);
      for (let i = 0; i < free.length; i++) {
        const index = free[i] * 3 + axis;
        const change = solution[i] - positions[index];
        positions[index] = solution[i];
        changeSquared += change * change;
      }
    }
    return changeSquared;
  }

  solve(constraints: readonly Constraint[], options: SolveOptions = {}): Float64Array {
    const iterations = options.iterations ?? 5;
    if (!Number.isSafeInteger(iterations) || iterations < 1) {
      throw new RangeError("ARAP iterations must be a positive integer.");
    }
    if (options.initial && options.initial.length !== this.rest.length) {
      throw new RangeError("Initial positions must match the rest mesh.");
    }

    const pinned = new Map<number, Constraint["position"]>();
    let atRest = true;
    for (const { index, position } of constraints) {
      if (!Number.isInteger(index) || index < 0 || index >= this.graph.components.length) {
        throw new RangeError(`Constraint vertex ${index} is outside the mesh.`);
      }
      if (position.length !== 3 || !position.every(Number.isFinite)) {
        throw new RangeError("Constraint positions must have three finite coordinates.");
      }
      if (pinned.has(index)) throw new RangeError(`Vertex ${index} has more than one constraint.`);
      pinned.set(index, position);
      if (position.some((value, axis) => value !== this.original[index * 3 + axis])) atRest = false;
    }

    const result = this.original.slice();
    if (pinned.size === 0) return result;
    const binding = this.bind([...pinned.keys()]);
    if (!atRest && binding.free.length > 0) {
      const positions = this.prepare(binding, pinned, options.initial);
      const rotations = new Float64Array(this.graph.components.length * 9);
      const covariance = new Float64Array(9);
      const matrix = new Float64Array(16);
      const vectors = new Float64Array(16);
      const rhs = Array.from({ length: 3 }, () => new Float64Array(binding.free.length));
      const solution = new Float64Array(binding.free.length);
      const changeToleranceSquared = 1e-18 * binding.free.length;
      for (let iteration = 0; iteration < iterations; iteration++) {
        this.localStep(binding.active, positions, rotations, covariance, matrix, vectors);
        const changeSquared = this.globalStep(binding, positions, rotations, rhs, solution);
        if (changeSquared <= changeToleranceSquared) break;
      }
      for (const vertex of binding.free) {
        for (let axis = 0; axis < 3; axis++) {
          const index = vertex * 3 + axis;
          const value = positions[index] * this.scale + this.center[axis];
          if (!Number.isFinite(value)) throw new RangeError("The deformation exceeded the mesh's numeric range.");
          result[index] = value;
        }
      }
    }
    for (const [vertex, target] of pinned) result.set(target, vertex * 3);
    return result;
  }
}
