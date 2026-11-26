export const defaultParticleCount = 384;
export const maxParticleCount = 768;

type Triangle = readonly [number, number, number];

function checkCloud(positions: Float64Array): void {
  if (!positions.length || positions.length % 3 !== 0 || !positions.every(Number.isFinite)) {
    throw new RangeError('Expected finite packed XYZ positions.');
  }
}

function absoluteScale(positions: Float64Array): number {
  let scale = 0;
  for (const value of positions) scale = Math.max(scale, Math.abs(value));
  return scale;
}

function comparePoint(positions: Float64Array, a: number, b: number): number {
  return positions[3 * a] - positions[3 * b]
    || positions[3 * a + 1] - positions[3 * b + 1]
    || positions[3 * a + 2] - positions[3 * b + 2];
}

function morton(x: number, y: number, z: number): number {
  let code = 0;
  for (let bit = 0; bit < 10; bit++) {
    code |= (((x >> bit) & 1) << (3 * bit))
      | (((y >> bit) & 1) << (3 * bit + 1))
      | (((z >> bit) & 1) << (3 * bit + 2));
  }
  return code;
}

function cloudSamples(positions: Float64Array, count: number): Float64Array {
  const inputCount = positions.length / 3;
  const scale = absoluteScale(positions) || 1;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const axis = i % 3;
    const value = positions[i] / scale;
    min[axis] = Math.min(min[axis], value);
    max[axis] = Math.max(max[axis], value);
  }
  const span = Math.max(...max.map((value, axis) => value - min[axis])) || 1;
  const coordinate = (point: number, axis: number) =>
    Math.min(1023, Math.floor(1024 * (positions[3 * point + axis] / scale - min[axis]) / span));
  const order = Array.from({ length: inputCount }, (_, index) => ({
    index, key: morton(coordinate(index, 0), coordinate(index, 1), coordinate(index, 2)),
  }));
  order.sort((a, b) => a.key - b.key || comparePoint(positions, a.index, b.index));

  // Stratify the empirical mass in a spatial order independent of input vertex order.
  const result = new Float64Array(3 * count);
  for (let i = 0; i < count; i++) {
    const rank = Math.floor((i + .5) * inputCount / count);
    const vertex = 3 * order[rank].index;
    result[i * 3] = positions[vertex];
    result[i * 3 + 1] = positions[vertex + 1];
    result[i * 3 + 2] = positions[vertex + 2];
  }
  return result;
}

function radicalInverse(index: number, base: number): number {
  let fraction = 1 / base;
  let value = 0;
  for (let remaining = index; remaining > 0; remaining = Math.floor(remaining / base)) {
    value += (remaining % base) * fraction;
    fraction /= base;
  }
  return value;
}

function surfaceSamples(positions: Float64Array, indices: Uint32Array, count: number): Float64Array | null {
  const scale = absoluteScale(positions) || 1;
  const points = positions.map(value => value / scale);
  const faces: { triangle: Triangle; area: number }[] = [];
  const compare = (a: number, b: number) => comparePoint(positions, a, b);
  for (let i = 0; i < indices.length; i += 3) {
    const triangle = [indices[i], indices[i + 1], indices[i + 2]].sort(compare) as [number, number, number];
    const [a, b, c] = triangle.map(index => index * 3);
    if (Math.max(a, b, c) >= points.length) throw new RangeError('A triangle refers to a missing vertex.');
    const x = points[b] - points[a], y = points[b + 1] - points[a + 1], z = points[b + 2] - points[a + 2];
    const u = points[c] - points[a], v = points[c + 1] - points[a + 1], w = points[c + 2] - points[a + 2];
    const area = Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u);
    if (area > 0) faces.push({ triangle, area });
  }
  if (!faces.length) return null;
  faces.sort(({ triangle: a }, { triangle: b }) => compare(a[0], b[0]) || compare(a[1], b[1]) || compare(a[2], b[2]));
  const total = faces.reduce((sum, face) => sum + face.area, 0);

  const result = new Float64Array(count * 3);
  let face = 0;
  let mass = faces[0].area;
  for (let sample = 0; sample < count; sample++) {
    const target = total * ((sample + .5) / count);
    while (face + 1 < faces.length && mass < target) mass += faces[++face].area;
    const [a, b, c] = faces[face].triangle;
    // Uniform triangle area coordinates, stratified across the total surface area.
    const root = Math.sqrt(radicalInverse(sample + 1, 2));
    const slide = radicalInverse(sample + 1, 3);
    const w0 = 1 - root, w1 = root * (1 - slide), w2 = root * slide;
    for (let axis = 0; axis < 3; axis++) {
      const x = points[3 * a + axis], y = points[3 * b + axis], z = points[3 * c + axis];
      const value = x * w0 + y * w1 + z * w2;
      result[3 * sample + axis] = scale * Math.min(Math.max(x, y, z), Math.max(Math.min(x, y, z), value));
    }
  }
  return result;
}

/** Area-based equal-mass particles for triangles or deterministic empirical samples for an unordered cloud. */
export function sampleParticles(
  positions: Float64Array,
  indices?: Uint32Array,
  count = defaultParticleCount,
): Float64Array {
  checkCloud(positions);
  if (!Number.isInteger(count) || count < 1 || count > maxParticleCount) {
    throw new RangeError(`Particle count must be between 1 and ${maxParticleCount}.`);
  }
  if (indices?.length) {
    if (indices.length % 3 !== 0) throw new RangeError('Expected packed XYZ positions and triangle indices.');
    const samples = surfaceSamples(positions, indices, count);
    if (samples) return samples;
  }
  return cloudSamples(positions, count);
}

function centered(positions: Float64Array, scale: number): Float64Array {
  const origin = [positions[0] / scale, positions[1] / scale, positions[2] / scale];
  const result = positions.map((value, i) => {
    const axis = i % 3;
    const offset = value - positions[axis];
    return Number.isFinite(offset) ? offset / scale : value / scale - origin[axis];
  });
  const center = [0, 0, 0];
  const vertexCount = positions.length / 3;
  for (let i = 0; i < result.length; i++) center[i % 3] += result[i] / vertexCount;
  for (let i = 0; i < result.length; i++) result[i] -= center[i % 3];
  return result;
}

/**
 * Minimum-cost perfect assignment by shortest augmenting paths (Hungarian algorithm).
 * Equal particle masses make this an exact discrete transport without barycentric endpoint blur.
 */
function assign(costs: Float64Array, size: number): Uint32Array {
  const rowDual = new Float64Array(size + 1);
  const colDual = new Float64Array(size + 1);
  const rowAt = new Uint32Array(size + 1);
  const predecessor = new Uint32Array(size + 1);
  const slack = new Float64Array(size + 1);
  const visited = new Uint8Array(size + 1);
  for (let row = 1; row <= size; row++) {
    rowAt[0] = row;
    slack.fill(Infinity);
    visited.fill(0);
    let col = 0;
    do {
      visited[col] = 1;
      const active = rowAt[col];
      const offset = (active - 1) * size - 1;
      const rowPrice = rowDual[active];
      let next = 0;
      let change = Infinity;
      for (let test = 1; test <= size; test++) {
        if (visited[test]) continue;
        const reduced = costs[offset + test] - rowPrice - colDual[test];
        if (reduced < slack[test]) {
          slack[test] = reduced;
          predecessor[test] = col;
        }
        // Prefer an unmatched column on a tie. Duplicated points otherwise create needless paths.
        if (slack[test] < change || (slack[test] === change && rowAt[next] && !rowAt[test])) {
          next = test;
          change = slack[test];
        }
      }
      for (let test = 0; test <= size; test++) {
        if (visited[test]) {
          rowDual[rowAt[test]] += change;
          colDual[test] -= change;
        } else slack[test] -= change;
      }
      col = next;
    } while (rowAt[col]);
    do {
      const previous = predecessor[col];
      rowAt[col] = rowAt[previous];
      col = previous;
    } while (col);
  }
  const assignment = new Uint32Array(size);
  for (let col = 1; col <= size; col++) assignment[rowAt[col] - 1] = col - 1;
  return assignment;
}

function pointOrder(positions: Float64Array): number[] {
  return Array.from({ length: positions.length / 3 }, (_, i) => i).sort((a, b) => comparePoint(positions, a, b));
}

function permute(positions: Float64Array, order: ArrayLike<number>): Float64Array {
  const result = new Float64Array(3 * order.length);
  for (let i = 0; i < order.length; i++) {
    const index = 3 * order[i];
    result[3 * i] = positions[index];
    result[3 * i + 1] = positions[index + 1];
    result[3 * i + 2] = positions[index + 2];
  }
  return result;
}

function inverse(order: ArrayLike<number>): Uint32Array {
  const result = new Uint32Array(order.length);
  for (let i = 0; i < order.length; i++) result[order[i]] = i;
  return result;
}

function matching(from: Float64Array, to: Float64Array): Uint32Array {
  const size = from.length / 3;
  const fromSpread = absoluteScale(from), toSpread = absoluteScale(to);
  if (!fromSpread || !toSpread || from.every((value, i) => value === to[i])) {
    return Uint32Array.from({ length: size }, (_, i) => i);
  }
  const a = from.map(value => value / fromSpread);
  const b = to.map(value => value / toSpread);
  const costs = new Float64Array(size * size);
  for (let row = 0; row < size; row++) {
    const start = 3 * row;
    for (let col = 0; col < size; col++) {
      const end = 3 * col;
      // Row and column norms contribute the same to every complete assignment.
      costs[row * size + col] = -(a[start] * b[end] + a[start + 1] * b[end + 1] + a[start + 2] * b[end + 2]);
    }
  }
  return assign(costs, size);
}

function match(from: Float64Array, to: Float64Array): Float64Array {
  if (from.every((value, i) => value === to[i])) return to.slice();

  // The centering translations are independent of the assignment and remove large constant terms.
  const scale = Math.max(absoluteScale(from), absoluteScale(to)) || 1;
  const fromOrder = pointOrder(from);
  const toOrder = pointOrder(to);
  const a = centered(permute(from, fromOrder), scale);
  const b = centered(permute(to, toOrder), scale);
  const orderedMatches = matching(a, b);
  return permute(to, inverse(fromOrder).map(row => toOrder[orderedMatches[row]]));
}

/** Balanced point-cloud transport prepared once for displacement interpolation. */
export class ParticleTransport {
  private readonly start: Float64Array;
  private readonly end: Float64Array;

  constructor(from: Float64Array, to: Float64Array) {
    checkCloud(from);
    checkCloud(to);
    const fromCount = from.length / 3;
    const toCount = to.length / 3;
    const count = Math.min(maxParticleCount, Math.max(fromCount, toCount));
    this.start = fromCount === count ? from.slice() : cloudSamples(from, count);
    const target = toCount === count ? to : cloudSamples(to, count);
    this.end = match(this.start, target);
  }

  interpolate(t: number): Float64Array {
    if (!Number.isFinite(t)) throw new RangeError('The interpolation value must be finite.');
    if (t <= 0) return this.start.slice();
    if (t >= 1) return this.end.slice();
    const result = new Float64Array(this.start.length);
    for (let i = 0; i < result.length; i++) {
      const a = this.start[i], b = this.end[i];
      const mixed = (1 - t) * a + t * b;
      result[i] = Math.min(Math.max(a, b), Math.max(Math.min(a, b), mixed));
    }
    return result;
  }
}

function compareClouds(a: Float64Array, b: Float64Array): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

function squaredJointCost(clouds: readonly Float64Array[]): number {
  let cost = 0;
  for (let a = 0; a < clouds.length; a++) {
    for (let b = a + 1; b < clouds.length; b++) {
      for (let i = 0; i < clouds[a].length; i++) cost += (clouds[a][i] - clouds[b][i]) ** 2;
    }
  }
  return cost;
}

/** A fixed equal-mass joint plan, in input order, for continuous barycentric particle mixing. */
export function alignParticleClouds(input: readonly Float64Array[]): Float64Array[] {
  if (input.length < 2 || input.length > 3) throw new RangeError('Joint transport requires two or three shapes.');
  for (const cloud of input) checkCloud(cloud);
  const count = Math.min(maxParticleCount, Math.max(...input.map(cloud => cloud.length / 3)));
  // Canonical ordering gives the same correspondence under a permutation of shapes or particles.
  const marginals = input.map((cloud, index) => {
    const points = cloud.length === 3 * count ? cloud : cloudSamples(cloud, count);
    return { points: permute(points, pointOrder(points)), index };
  });
  marginals.sort((a, b) => compareClouds(a.points, b.points));
  const size = marginals.length;
  const scale = Math.max(...marginals.map(({ points }) => absoluteScale(points))) || 1;
  const normalized = marginals.map(({ points }) => centered(points, scale));
  const identity = Uint32Array.from({ length: count }, (_, i) => i);
  const pairs: Uint32Array[][] = normalized.map((_, a) => normalized.map((_, b) => a === b ? identity : new Uint32Array(0)));
  for (let a = 0; a < size; a++) {
    for (let b = a + 1; b < size; b++) {
      pairs[a][b] = matching(normalized[a], normalized[b]);
      pairs[b][a] = inverse(pairs[a][b]);
    }
  }

  // Try every reference's pairwise matchings and choose the lowest complete joint cost.
  let permutations = pairs[0].slice();
  let aligned = normalized.map((cloud, i) => permute(cloud, permutations[i]));
  let cost = squaredJointCost(aligned);
  for (let reference = 1; reference < size; reference++) {
    const alternative = normalized.map((cloud, i) => permute(cloud, pairs[reference][i]));
    const candidateCost = squaredJointCost(alternative);
    if (candidateCost < cost - 64 * Number.EPSILON * Math.max(cost, candidateCost)) {
      cost = candidateCost;
      permutations = pairs[reference].slice();
      aligned = alternative;
    }
  }

  // Exact coordinate updates for the sum of pairwise squared distances, with a bounded solve budget.
  const mean = new Float64Array(3 * count);
  for (let sweep = 0; size === 3 && sweep < 2; sweep++) {
    let improved = false;
    for (let active = 0; active < size; active++) {
      const others = aligned.filter((_, i) => i !== active);
      for (let i = 0; i < mean.length; i++) mean[i] = (others[0][i] + others[1][i]) / 2;
      const proposed = matching(mean, normalized[active]);
      const candidate = permute(normalized[active], proposed);
      const meanSpread = absoluteScale(mean) || 1;
      const activeSpread = absoluteScale(normalized[active]) || 1;
      let gain = 0, magnitude = 0;
      for (let i = 0; i < mean.length; i++) {
        const contribution = (mean[i] / meanSpread) * ((candidate[i] - aligned[active][i]) / activeSpread);
        gain += contribution;
        magnitude += Math.abs(contribution);
      }
      // Evaluate only terms affected by this update, rejecting ties and roundoff-sized changes.
      if (gain > 64 * Number.EPSILON * magnitude) {
        aligned[active] = candidate;
        permutations[active] = proposed;
        improved = true;
      }
    }
    if (!improved) break;
  }

  const result: Float64Array[] = [];
  marginals.forEach(({ points, index }, i) => { result[index] = permute(points, permutations[i]); });
  return result;
}
