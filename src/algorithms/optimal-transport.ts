import type { SurfaceTexture, TransportInput } from '../engine';

export const defaultParticleCount = 384;
export const maxParticleCount = 768;
export const detailParticlesPerSample = 8;

type Triangle = readonly [number, number, number];
interface ParticleData {
  positions: Float64Array;
  colors?: Float64Array;
}
interface ParticleCloud extends ParticleData {
  detail?: ParticleData;
}

const neutralColor = [.58, .69, .9] as const;
const srgbToLinear = Float64Array.from({ length: 256 }, (_, byte) => {
  const value = byte / 255;
  return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
});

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

function cloudSamples(cloud: ParticleCloud, count: number): ParticleCloud {
  const { positions } = cloud;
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
  const sampleOrder = Uint32Array.from({ length: count }, (_, i) =>
    order[Math.floor((i + .5) * inputCount / count)].index);
  return permuteCloud(cloud, sampleOrder);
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

function textureColor(texture: SurfaceTexture, u: number, v: number) {
  const { width, height, pixels } = texture;
  const repeat = texture.wrap === 'repeat';
  const unit = (value: number) => repeat ? value - Math.floor(value) : Math.min(1, Math.max(0, value));
  const texel = (index: number, size: number) => repeat ? (index + size) % size : Math.min(size - 1, Math.max(0, index));
  // UVs originate at the bottom left. Image pixels originate at the top left.
  const x = unit(u) * width - .5;
  const y = (1 - unit(v)) * height - .5;
  const left = Math.floor(x), top = Math.floor(y);
  const sample = (i: number, j: number) => 4 * (width * texel(j, height) + texel(i, width));
  const a = sample(left, top), b = sample(left + 1, top);
  const c = sample(left, top + 1), d = sample(left + 1, top + 1);
  const tx = x - left, ty = y - top;
  const w0 = (1 - tx) * (1 - ty) * pixels[a + 3] / 255;
  const w1 = tx * (1 - ty) * pixels[b + 3] / 255;
  const w2 = (1 - tx) * ty * pixels[c + 3] / 255;
  const w3 = tx * ty * pixels[d + 3] / 255;
  const color = [0, 1, 2].map(axis =>
    w0 * srgbToLinear[pixels[a + axis]] + w1 * srgbToLinear[pixels[b + axis]] +
    w2 * srgbToLinear[pixels[c + axis]] + w3 * srgbToLinear[pixels[d + axis]]);
  return { color, alpha: Math.min(1, w0 + w1 + w2 + w3) };
}

function surfaceSamples(
  positions: Float64Array, indices: Uint32Array, colors: Float32Array | undefined,
  texture: SurfaceTexture | undefined, count: number,
): ParticleCloud | null {
  const scale = absoluteScale(positions) || 1;
  const points = positions.map(value => value / scale);
  const faces: { corners: Triangle; area: number }[] = [];
  const compare = (a: number, b: number) => comparePoint(positions, indices[a], indices[b]);
  for (let i = 0; i < indices.length; i += 3) {
    const corners: [number, number, number] = [i, i + 1, i + 2];
    corners.sort(compare);
    const [a, b, c] = corners.map(corner => indices[corner] * 3);
    if (Math.max(a, b, c) >= points.length) throw new RangeError('A triangle refers to a missing vertex.');
    const x = points[b] - points[a], y = points[b + 1] - points[a + 1], z = points[b + 2] - points[a + 2];
    const u = points[c] - points[a], v = points[c + 1] - points[a + 1], w = points[c + 2] - points[a + 2];
    const area = Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u);
    if (area > 0) faces.push({ corners, area });
  }
  if (!faces.length) return null;
  faces.sort(({ corners: a }, { corners: b }) => compare(a[0], b[0]) || compare(a[1], b[1]) || compare(a[2], b[2]));
  const total = faces.reduce((sum, face) => sum + face.area, 0);

  const result = new Float64Array(count * 3);
  const rgb = colors || texture ? new Float64Array(count * 3) : undefined;
  const uv = texture?.uv;
  let face = 0;
  let mass = faces[0].area;
  for (let sample = 0; sample < count; sample++) {
    const target = total * ((sample + .5) / count);
    while (face + 1 < faces.length && mass < target) mass += faces[++face].area;
    const [i, j, k] = faces[face].corners;
    const a = 3 * indices[i], b = 3 * indices[j], c = 3 * indices[k];
    // Uniform triangle area coordinates, stratified across the total surface area.
    const root = Math.sqrt(radicalInverse(sample + 1, 2));
    const slide = radicalInverse(sample + 1, 3);
    const w0 = 1 - root, w1 = root * (1 - slide), w2 = root * slide;
    let mapped: ReturnType<typeof textureColor> | undefined;
    if (texture && uv) {
      const u = w0 * uv[2 * i] + w1 * uv[2 * j] + w2 * uv[2 * k];
      const v = w0 * uv[2 * i + 1] + w1 * uv[2 * j + 1] + w2 * uv[2 * k + 1];
      if (Number.isFinite(u) && Number.isFinite(v)) mapped = textureColor(texture, u, v);
    }
    for (let axis = 0; axis < 3; axis++) {
      const x = points[a + axis], y = points[b + axis], z = points[c + axis];
      const value = x * w0 + y * w1 + z * w2;
      result[3 * sample + axis] = scale * Math.min(Math.max(x, y, z), Math.max(Math.min(x, y, z), value));
      if (rgb) {
        const base = colors ? w0 * colors[a + axis] + w1 * colors[b + axis] + w2 * colors[c + axis] : 1;
        const background = colors ? base : neutralColor[axis];
        // Alpha changes appearance without discarding the equal-mass particle.
        rgb[3 * sample + axis] = mapped ? base * mapped.color[axis] + (1 - mapped.alpha) * background : background;
      }
    }
  }
  return { positions: result, colors: rgb };
}

/** Group extra surface samples by nearest carrier and give each group the same number of display points. */
function surfaceDetail(carriers: ParticleData, samples?: ParticleData): ParticleData {
  const { positions, colors } = carriers;
  const count = positions.length / 3;
  const groups: number[][] = Array.from({ length: count }, () => []);
  if (samples) {
    const scale = Math.max(absoluteScale(positions), absoluteScale(samples.positions)) || 1;
    const coarse = positions.map(value => value / scale);
    for (let sample = 0; sample < samples.positions.length / 3; sample++) {
      const x = samples.positions[3 * sample] / scale;
      const y = samples.positions[3 * sample + 1] / scale;
      const z = samples.positions[3 * sample + 2] / scale;
      let best = 0;
      let distance = Infinity;
      for (let index = 0; index < count; index++) {
        const dx = x - coarse[3 * index], dy = y - coarse[3 * index + 1], dz = z - coarse[3 * index + 2];
        const squaredDistance = dx * dx + dy * dy + dz * dz;
        if (squaredDistance < distance) {
          distance = squaredDistance;
          best = index;
        }
      }
      groups[best].push(sample);
    }
  }

  const detailPositions = new Float64Array(positions.length * detailParticlesPerSample);
  const detailColors = colors || samples?.colors ? new Float64Array(detailPositions.length) : undefined;
  for (const [index, group] of groups.entries()) {
    const sampled = samples && group.length ? samples : carriers;
    // Spatial order within a group supplies reproducible subpaths across matched carriers.
    if (sampled === samples) group.sort((a, b) => comparePoint(sampled.positions, a, b));
    for (let slot = 0; slot < detailParticlesPerSample; slot++) {
      const original = group.length ? group[Math.floor((slot + .5) * group.length / detailParticlesPerSample)] : index;
      const target = 3 * (index * detailParticlesPerSample + slot);
      for (let axis = 0; axis < 3; axis++) {
        detailPositions[target + axis] = sampled.positions[3 * original + axis];
        if (detailColors) detailColors[target + axis] = sampled.colors?.[3 * original + axis] ?? neutralColor[axis];
      }
    }
  }
  return { positions: detailPositions, colors: detailColors };
}

/** Area-based equal-mass particles for triangles or deterministic empirical samples for an unordered cloud. */
export function sampleParticles(
  positions: Float64Array,
  indices?: Uint32Array,
  count = defaultParticleCount,
): Float64Array {
  return sampleParticleData({ positions, indices }, count).positions;
}

export function sampleParticleData(input: TransportInput, count = defaultParticleCount, displayDetail = false): ParticleCloud {
  const { positions, indices, colors, texture } = input;
  checkCloud(positions);
  if (!Number.isInteger(count) || count < 1 || count > maxParticleCount) {
    throw new RangeError(`Particle count must be between 1 and ${maxParticleCount}.`);
  }
  if (colors && (colors.length !== positions.length || !colors.every(Number.isFinite))) {
    throw new RangeError('Expected one finite RGB color per vertex.');
  }
  if (indices?.length) {
    if (indices.length % 3 !== 0) throw new RangeError('Expected packed XYZ positions and triangle indices.');
    if (texture && (!Number.isSafeInteger(texture.width) || !Number.isSafeInteger(texture.height)
      || texture.width < 1 || texture.height < 1 || texture.pixels.length !== 4 * texture.width * texture.height
      || texture.uv.length !== 2 * indices.length)) {
      throw new RangeError('Expected a texture image and one UV pair per triangle corner.');
    }
    const samples = surfaceSamples(positions, indices, colors, texture, count);
    if (samples) {
      if (displayDetail) {
        const candidates = surfaceSamples(positions, indices, colors, texture, 2 * count * detailParticlesPerSample);
        samples.detail = surfaceDetail(samples, candidates ?? undefined);
      }
      return samples;
    }
  }
  const samples = cloudSamples({ positions, colors: colors ? Float64Array.from(colors) : undefined }, count);
  if (displayDetail) samples.detail = surfaceDetail(samples);
  return samples;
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

function permute(positions: Float64Array, order: ArrayLike<number>, block = 3): Float64Array {
  const result = new Float64Array(block * order.length);
  for (let i = 0; i < order.length; i++) {
    const index = block * order[i];
    for (let offset = 0; offset < block; offset++) result[block * i + offset] = positions[index + offset];
  }
  return result;
}

function permuteData(cloud: ParticleData, order: ArrayLike<number>, block = 3): ParticleData {
  return {
    positions: permute(cloud.positions, order, block),
    colors: cloud.colors && permute(cloud.colors, order, block),
  };
}

function permuteCloud(cloud: ParticleCloud, order: ArrayLike<number>): ParticleCloud {
  const result: ParticleCloud = permuteData(cloud, order);
  if (cloud.detail) result.detail = permuteData(cloud.detail, order, 3 * detailParticlesPerSample);
  return result;
}

const identityOrder = (count: number) => Uint32Array.from({ length: count }, (_, i) => i);

function inverse(order: ArrayLike<number>): Uint32Array {
  const result = new Uint32Array(order.length);
  for (let i = 0; i < order.length; i++) result[order[i]] = i;
  return result;
}

function matching(from: Float64Array, to: Float64Array): Uint32Array {
  const size = from.length / 3;
  const fromSpread = absoluteScale(from), toSpread = absoluteScale(to);
  if (!fromSpread || !toSpread || from.every((value, i) => value === to[i])) {
    return identityOrder(size);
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

function matchOrder(from: Float64Array, to: Float64Array): Uint32Array {
  if (from.every((value, i) => value === to[i])) return identityOrder(from.length / 3);

  // The centering translations are independent of the assignment and remove large constant terms.
  const scale = Math.max(absoluteScale(from), absoluteScale(to)) || 1;
  const fromOrder = pointOrder(from);
  const toOrder = pointOrder(to);
  const a = centered(permute(from, fromOrder), scale);
  const b = centered(permute(to, toOrder), scale);
  const orderedMatches = matching(a, b);
  return inverse(fromOrder).map(row => toOrder[orderedMatches[row]]);
}

function alignPair(from: ParticleCloud, to: ParticleCloud): [ParticleCloud, ParticleCloud] {
  const fromCount = from.positions.length / 3;
  const toCount = to.positions.length / 3;
  const count = Math.min(maxParticleCount, Math.max(fromCount, toCount));
  const start = fromCount === count ? permuteCloud(from, identityOrder(count)) : cloudSamples(from, count);
  const target = toCount === count ? to : cloudSamples(to, count);
  return [start, permuteCloud(target, matchOrder(start.positions, target.positions))];
}

/** Balanced point-cloud transport prepared once for displacement interpolation. */
export class ParticleTransport {
  private readonly start: Float64Array;
  private readonly end: Float64Array;

  constructor(from: Float64Array, to: Float64Array) {
    checkCloud(from);
    checkCloud(to);
    const [start, end] = alignPair({ positions: from }, { positions: to });
    this.start = start.positions;
    this.end = end.positions;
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
  for (const positions of input) checkCloud(positions);
  return alignJoint(input.map(positions => ({ positions }))).map(cloud => cloud.positions);
}

function alignJoint(input: readonly ParticleCloud[]): ParticleCloud[] {
  if (input.length < 2 || input.length > 3) throw new RangeError('Joint transport requires two or three shapes.');
  const count = Math.min(maxParticleCount, Math.max(...input.map(cloud => cloud.positions.length / 3)));
  // Canonical ordering gives the same correspondence under a permutation of shapes or particles.
  const marginals = input.map((inputCloud, index) => {
    const cloud = inputCloud.positions.length === 3 * count ? inputCloud : cloudSamples(inputCloud, count);
    return { cloud: permuteCloud(cloud, pointOrder(cloud.positions)), index };
  });
  marginals.sort((a, b) => compareClouds(a.cloud.positions, b.cloud.positions));
  const size = marginals.length;
  const scale = Math.max(...marginals.map(({ cloud }) => absoluteScale(cloud.positions))) || 1;
  const normalized = marginals.map(({ cloud }) => centered(cloud.positions, scale));
  const identity = identityOrder(count);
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

  const result: ParticleCloud[] = [];
  marginals.forEach(({ cloud, index }, i) => { result[index] = permuteCloud(cloud, permutations[i]); });
  return result;
}

function particleColors(cloud: ParticleData): Float64Array {
  return cloud.colors ?? Float64Array.from({ length: cloud.positions.length }, (_, i) => neutralColor[i % 3]);
}

/** Worker reply in input order. Coarse positions, optional RGB, then optional display-only positions and RGB. */
export function prepareParticleTransport(input: readonly TransportInput[], joint = input.length === 3): Float64Array[] {
  if (!joint && input.length !== 2) throw new RangeError('Pair transport requires two shapes.');
  const displayDetail = input.some(shape => shape.indices?.length && (shape.colors || shape.texture));
  const clouds = input.map(shape => sampleParticleData(shape, defaultParticleCount, displayDetail));
  const aligned = joint ? alignJoint(clouds) : alignPair(clouds[0], clouds[1]);
  const positions = aligned.map(cloud => cloud.positions);
  if (!input.some(shape => shape.colors || shape.texture)) return positions;
  const result = positions.concat(aligned.map(particleColors));
  if (displayDetail) {
    const detail = aligned.map(cloud => cloud.detail!);
    result.push(...detail.map(cloud => cloud.positions), ...detail.map(particleColors));
  }
  return result;
}
