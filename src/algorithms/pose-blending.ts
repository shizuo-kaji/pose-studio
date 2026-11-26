interface Frame {
  scale: number;
  centers: Float64Array;
  rotations: Float64Array;
  clusterCenters: Float64Array;
  clusterRotations: Float64Array;
  detail: Float64Array;
}

interface Candidate {
  positions: Float64Array;
  frame: Frame;
  hash: number;
  weight: number;
  positionWeight: number;
}

type RotationField = 'rotations' | 'clusterRotations';

const IDENTITY = [1, 0, 0, 0];
const JACOBI_EPSILON = 1e-12;

function outerProduct(matrix: Float64Array, offset: number, px: number, py: number, pz: number,
  qx: number, qy: number, qz: number) {
  matrix[offset] += px * qx;
  matrix[offset + 1] += px * qy;
  matrix[offset + 2] += px * qz;
  matrix[offset + 3] += py * qx;
  matrix[offset + 4] += py * qy;
  matrix[offset + 5] += py * qz;
  matrix[offset + 6] += pz * qx;
  matrix[offset + 7] += pz * qy;
  matrix[offset + 8] += pz * qz;
}

function canonicalize(q: Float64Array) {
  // Use a consistent sign for exact half-turns, with w first in every quaternion.
  const first = Math.abs(q[0]) > JACOBI_EPSILON ? q[0] :
    q.subarray(1).find((value) => Math.abs(value) > 1e-8) ?? 1;
  if (Math.abs(q[0]) <= JACOBI_EPSILON) q[0] = 0;
  if (first < 0) for (let i = 0; i < 4; i++) q[i] = -q[i];
}

function dominantQuaternion(matrix: Float64Array, vectors: Float64Array, output: Float64Array) {
  vectors.fill(0);
  vectors[0] = vectors[5] = vectors[10] = vectors[15] = 1;
  for (let sweep = 0; sweep < 8; sweep++) {
    let changed = false;
    for (let a = 0; a < 3; a++) for (let b = a + 1; b < 4; b++) {
      const cross = matrix[a * 4 + b];
      if (Math.abs(cross) <= JACOBI_EPSILON) continue;
      changed = true;
      const tau = (matrix[b * 5] - matrix[a * 5]) / (2 * cross);
      const tangent = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.hypot(1, tau));
      const cos = 1 / Math.hypot(1, tangent);
      const sin = tangent * cos;
      matrix[a * 5] -= tangent * cross;
      matrix[b * 5] += tangent * cross;
      matrix[a * 4 + b] = matrix[b * 4 + a] = 0;
      for (let row = 0; row < 4; row++) {
        if (row !== a && row !== b) {
          const first = matrix[row * 4 + a];
          const second = matrix[row * 4 + b];
          matrix[a * 4 + row] = matrix[row * 4 + a] = cos * first - sin * second;
          matrix[b * 4 + row] = matrix[row * 4 + b] = sin * first + cos * second;
        }
        const first = vectors[row * 4 + a];
        const second = vectors[row * 4 + b];
        vectors[row * 4 + a] = cos * first - sin * second;
        vectors[row * 4 + b] = sin * first + cos * second;
      }
    }
    if (!changed) break;
  }
  let strongest = 0;
  for (let i = 1; i < 4; i++) if (matrix[i * 5] > matrix[strongest * 5]) strongest = i;

  // Project identity into a repeated leading eigenspace for collinear clusters.
  output.fill(0);
  for (let i = 0; i < 4; i++) {
    if (matrix[strongest * 5] - matrix[i * 5] > 1e-10) continue;
    for (let axis = 0; axis < 4; axis++) output[axis] += vectors[i] * vectors[4 * axis + i];
  }
  const norm = Math.hypot(output[0], output[1], output[2], output[3]);
  for (let i = 0; i < 4; i++) output[i] = norm > 1e-9 ? output[i] / norm : vectors[4 * i + strongest];
  canonicalize(output);
}

class Rotations {
  private readonly matrix = new Float64Array(16);
  private readonly vectors = new Float64Array(16);
  private readonly quaternion = new Float64Array(4);
  private readonly reference = new Float64Array(4);

  fit(covariance: Float64Array) {
    let scale = 0;
    for (const value of covariance) scale = Math.max(scale, Math.abs(value));
    const q = this.quaternion;
    if (!(scale > 0)) {
      q.set(IDENTITY);
      return q;
    }
    // Horn's symmetric quaternion system fits a proper rotation, including planar samples.
    const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = covariance;
    const m = this.matrix;
    m[0] = (xx + yy + zz) / scale;
    m[1] = m[4] = (yz - zy) / scale;
    m[2] = m[8] = (zx - xz) / scale;
    m[3] = m[12] = (xy - yx) / scale;
    m[5] = (xx - yy - zz) / scale;
    m[6] = m[9] = (xy + yx) / scale;
    m[7] = m[13] = (xz + zx) / scale;
    m[10] = (yy - xx - zz) / scale;
    m[11] = m[14] = (yz + zy) / scale;
    m[15] = (zz - xx - yy) / scale;
    dominantQuaternion(m, this.vectors, q);
    return q;
  }

  blend(candidates: readonly Candidate[], field: RotationField, offset: number, pairwise: boolean) {
    const q = this.quaternion;
    if (pairwise) {
      const a = candidates[0].frame[field];
      const b = candidates[1].frame[field];
      const t = candidates[1].weight;
      let dot = 0;
      for (let i = offset; i < offset + 4; i++) dot += a[i] * b[i];
      const sign = dot < -JACOBI_EPSILON ? -1 : 1;
      const angle = Math.acos(Math.max(-1, Math.min(1, sign * dot)));
      const sine = Math.sin(angle);
      const left = angle < 1e-6 ? 1 - t : Math.sin((1 - t) * angle) / sine;
      const right = angle < 1e-6 ? t : Math.sin(t * angle) / sine;
      for (let i = 0; i < 4; i++) q[i] = left * a[offset + i] + sign * right * b[offset + i];
    } else {
      // Fit the sign-independent quaternion mean, then lift each sample into its hemisphere.
      const m = this.matrix;
      m.fill(0);
      for (const { frame, weight } of candidates) {
        const r = frame[field];
        for (let i = 0; i < 4; i++) for (let j = i; j < 4; j++) {
          m[i * 4 + j] += weight * r[offset + i] * r[offset + j];
        }
      }
      for (let i = 1; i < 4; i++) for (let j = 0; j < i; j++) m[i * 4 + j] = m[j * 4 + i];
      dominantQuaternion(m, this.vectors, this.reference);
      q.fill(0);
      for (const { frame, weight } of candidates) {
        const r = frame[field];
        let dot = 0;
        for (let i = 0; i < 4; i++) dot += this.reference[i] * r[offset + i];
        const signedWeight = dot < -JACOBI_EPSILON ? -weight : weight;
        for (let i = 0; i < 4; i++) q[i] += signedWeight * r[offset + i];
      }
      if (Math.hypot(q[0], q[1], q[2], q[3]) < 1e-12) q.set(this.reference);
    }
    const norm = Math.hypot(q[0], q[1], q[2], q[3]);
    for (let i = 0; i < 4; i++) q[i] /= norm;
    return q;
  }
}

function rotationMatrix(q: Float64Array, offset: number, matrix: Float64Array, inverse = false) {
  const s = inverse ? -1 : 1;
  const w = q[offset];
  const x = s * q[offset + 1];
  const y = s * q[offset + 2];
  const z = s * q[offset + 3];
  matrix.set([
    1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
    2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
    2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
  ]);
}

function hashPositions(positions: Float64Array) {
  const words = new Uint32Array(positions.buffer, positions.byteOffset, positions.length * 2);
  let hash = 2166136261;
  for (const word of words) hash = Math.imul(hash ^ word, 16777619);
  return hash >>> 0;
}

function compareCandidates(a: Candidate, b: Candidate): number {
  if (a.hash !== b.hash) return a.hash - b.hash;
  if (a.positions !== b.positions) {
    for (let i = 0; i < a.positions.length; i++) {
      if (a.positions[i] !== b.positions[i]) return a.positions[i] < b.positions[i] ? -1 : 1;
    }
  }
  return a.weight - b.weight;
}

/** Pose-relative matching over overlapping one-ring neighborhoods. */
export class PoseBlender {
  private readonly rest: Float64Array;
  private readonly component: Uint32Array;
  private readonly componentSizes: number[];
  private readonly clusterStarts: Uint32Array;
  private readonly clusterMembers: Uint32Array;
  private readonly restFrame: Frame;
  private readonly rotation = new Rotations();
  private readonly prepared = new WeakMap<Float64Array, { frame: Frame; hash: number }>();
  private pair?: { from: Float64Array; to: Float64Array; candidates: Candidate[] };

  constructor(rest: Float64Array, indices: Uint32Array) {
    if (rest.length % 3 !== 0 || indices.length % 3 !== 0) {
      throw new RangeError('Expected packed XYZ positions and triangle indices.');
    }
    this.rest = rest;
    const count = rest.length / 3;
    const adjacency = Array.from({ length: count }, () => new Set<number>());
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      if (a >= count || b >= count || c >= count) throw new RangeError('A triangle refers to a missing vertex.');
      if (a === b || b === c || a === c) continue;
      adjacency[a].add(b).add(c);
      adjacency[b].add(a).add(c);
      adjacency[c].add(a).add(b);
    }
    this.component = new Uint32Array(count).fill(0xffffffff);
    this.componentSizes = [];
    this.clusterStarts = new Uint32Array(count + 1);
    const members: number[] = [];
    for (let i = 0; i < count; i++) {
      this.clusterStarts[i] = members.length;
      members.push(i, ...[...adjacency[i]].sort((a, b) => a - b));
      if (this.component[i] !== 0xffffffff) continue;
      const part = this.componentSizes.length;
      const queue = [i];
      this.component[i] = part;
      for (let v = 0; v < queue.length; v++) {
        for (const neighbor of adjacency[queue[v]]) {
          if (this.component[neighbor] !== 0xffffffff) continue;
          this.component[neighbor] = part;
          queue.push(neighbor);
        }
      }
      this.componentSizes.push(queue.length);
    }
    this.clusterStarts[count] = members.length;
    this.clusterMembers = Uint32Array.from(members);
    this.restFrame = this.prepare(rest);
    this.prepared.set(rest, { frame: this.restFrame, hash: hashPositions(rest) });
  }

  nway(poses: readonly Float64Array[], weights: readonly number[]): Float64Array {
    if (poses.length !== weights.length) throw new RangeError('Every pose must have a weight.');
    let max = 0;
    let active = 0;
    let last = 0;
    for (let i = 0; i < weights.length; i++) {
      this.validateSize(poses[i]);
      const weight = weights[i];
      if (!Number.isFinite(weight) || weight < 0) throw new RangeError('Pose weights must be finite and nonnegative.');
      if (weight > 0) {
        max = Math.max(max, weight);
        active++;
        last = i;
      }
    }
    if (active === 0) return this.rest.slice();
    if (active === 1) return poses[last].slice();

    const candidates: Candidate[] = [];
    for (let i = 0; i < poses.length; i++) {
      if (weights[i] === 0) continue;
      const positions = poses[i];
      let prepared = this.prepared.get(positions);
      if (!prepared) {
        prepared = { frame: this.prepare(positions, this.restFrame), hash: hashPositions(positions) };
        this.prepared.set(positions, prepared);
      }
      candidates.push({ positions, ...prepared, weight: weights[i] / max, positionWeight: 0 });
    }
    // Canonical summation order keeps the result identical when callers reorder poses.
    candidates.sort(compareCandidates);
    let sum = 0;
    for (const candidate of candidates) sum += candidate.weight;
    for (const candidate of candidates) candidate.weight /= sum;
    return this.match(candidates, false);
  }

  shapeMatching(from: Float64Array, to: Float64Array, t: number): Float64Array {
    this.validateSize(from);
    this.validateSize(to);
    if (!Number.isFinite(t)) throw new RangeError('The interpolation value must be finite.');
    if (t <= 0 || from === to) return from.slice();
    if (t >= 1) return to.slice();
    if (this.pair?.from !== from || this.pair.to !== to) {
      const source = this.prepare(from);
      const target = this.prepare(to, source);
      this.pair = {
        from, to,
        candidates: [
          { positions: from, frame: source, hash: 0, weight: 0, positionWeight: 0 },
          { positions: to, frame: target, hash: 0, weight: 0, positionWeight: 0 },
        ],
      };
    }
    const candidates = this.pair.candidates;
    candidates[0].weight = 1 - t;
    candidates[1].weight = t;
    return this.match(candidates, true);
  }

  private validateSize(positions: Float64Array) {
    if (positions.length !== this.rest.length) throw new RangeError('Pose vertices must match the rest mesh.');
  }

  private prepare(positions: Float64Array, reference?: Frame): Frame {
    const { component, componentSizes, clusterStarts, clusterMembers, rotation } = this;
    let magnitude = 0;
    for (const coordinate of positions) magnitude = Math.max(magnitude, Math.abs(coordinate));
    if (!Number.isFinite(magnitude)) throw new RangeError('Pose coordinates must be finite.');
    const scale = magnitude > 1e100 || (magnitude > 0 && magnitude < 1e-100) ? magnitude : 1;

    const centers = new Float64Array(componentSizes.length * 3);
    const rotations = new Float64Array(componentSizes.length * 4);
    const aligned = new Float64Array(positions.length);
    for (let i = 0; i < component.length; i++) {
      const part = component[i];
      for (let axis = 0; axis < 3; axis++) centers[part * 3 + axis] += positions[i * 3 + axis] / scale / componentSizes[part];
    }
    for (let i = 0; i < component.length; i++) {
      const part = component[i] * 3;
      for (let axis = 0; axis < 3; axis++) aligned[i * 3 + axis] = positions[i * 3 + axis] / scale - centers[part + axis];
    }

    const transform = new Float64Array(9);
    if (reference) {
      const moments = new Float64Array(componentSizes.length * 9);
      for (let i = 0; i < component.length; i++) {
        const sample = clusterStarts[i] * 3;
        const center = i * 3;
        outerProduct(moments, component[i] * 9,
          reference.detail[sample] + reference.clusterCenters[center],
          reference.detail[sample + 1] + reference.clusterCenters[center + 1],
          reference.detail[sample + 2] + reference.clusterCenters[center + 2],
          aligned[center], aligned[center + 1], aligned[center + 2]);
      }
      for (let part = 0; part < componentSizes.length; part++) {
        rotations.set(rotation.fit(moments.subarray(9 * part, 9 * (part + 1))), part * 4);
      }
      // Remove the component's rigid rotation before fitting overlapping local rotations.
      const componentMatrices = new Float64Array(componentSizes.length * 9);
      for (let part = 0; part < componentSizes.length; part++) {
        rotationMatrix(rotations, part * 4, transform, true);
        componentMatrices.set(transform, part * 9);
      }
      for (let i = 0; i < component.length; i++) {
        const order = component[i] * 9;
        const p = 3 * i;
        const x = aligned[p], y = aligned[p + 1], z = aligned[p + 2];
        for (let axis = 0; axis < 3; axis++) {
          const row = order + axis * 3;
          aligned[p + axis] = componentMatrices[row] * x + componentMatrices[row + 1] * y + componentMatrices[row + 2] * z;
        }
      }
    } else {
      for (let part = 0; part < componentSizes.length; part++) rotations.set(IDENTITY, part * 4);
    }

    const clusterCenters = new Float64Array(positions.length);
    const clusterRotations = new Float64Array(component.length * 4);
    const detail = new Float64Array(clusterMembers.length * 3);
    const moment = new Float64Array(9);
    for (let vertex = 0; vertex < component.length; vertex++) {
      const start = clusterStarts[vertex], end = clusterStarts[vertex + 1];
      const center = vertex * 3;
      for (let i = start; i < end; i++) {
        const p = clusterMembers[i] * 3;
        const weight = (i === start ? 2 : 1) / (end - start + 1);
        for (let axis = 0; axis < 3; axis++) clusterCenters[center + axis] += weight * aligned[p + axis];
      }
      moment.fill(0);
      for (let i = start; i < end; i++) {
        const p = clusterMembers[i] * 3;
        const sample = i * 3;
        const x = detail[sample] = aligned[p] - clusterCenters[center];
        const y = detail[sample + 1] = aligned[p + 1] - clusterCenters[center + 1];
        const z = detail[sample + 2] = aligned[p + 2] - clusterCenters[center + 2];
        if (reference) {
          const weight = i === start ? 2 : 1;
          outerProduct(moment, 0, reference.detail[sample], reference.detail[sample + 1], reference.detail[sample + 2],
            weight * x, weight * y, weight * z);
        }
      }
      const q = reference ? rotation.fit(moment) : IDENTITY;
      clusterRotations.set(q, vertex * 4);
      if (!reference) continue;
      rotationMatrix(clusterRotations, vertex * 4, transform, true);
      for (let i = start * 3; i < end * 3; i += 3) {
        const x = detail[i], y = detail[i + 1], z = detail[i + 2];
        for (let axis = 0; axis < 3; axis++) {
          detail[i + axis] = transform[3 * axis] * x + transform[3 * axis + 1] * y + transform[3 * axis + 2] * z;
        }
      }
    }
    return { scale, centers, rotations, clusterCenters, clusterRotations, detail };
  }

  private match(candidates: readonly Candidate[], pairwise: boolean) {
    const { component, componentSizes, clusterStarts, clusterMembers, rotation } = this;
    let scale = 0;
    for (const candidate of candidates) scale = Math.max(scale, candidate.frame.scale);
    for (const candidate of candidates) candidate.positionWeight = candidate.weight * (candidate.frame.scale / scale);
    const output = new Float64Array(this.rest.length);
    const transform = new Float64Array(9);
    const center = new Float64Array(3);
    for (let vertex = 0; vertex < component.length; vertex++) {
      const start = clusterStarts[vertex], end = clusterStarts[vertex + 1];
      if (end === start + 1) continue;
      rotationMatrix(rotation.blend(candidates, 'clusterRotations', vertex * 4, pairwise), 0, transform);
      center.fill(0);
      for (const { frame, positionWeight } of candidates) {
        for (let axis = 0; axis < 3; axis++) center[axis] += positionWeight * frame.clusterCenters[vertex * 3 + axis];
      }
      // Each cluster contributes a pose-relative goal to every member; overlaps average the goals.
      for (let i = start; i < end; i++) {
        const offset = i * 3;
        let x = 0, y = 0, z = 0;
        for (const { frame, positionWeight } of candidates) {
          x += positionWeight * frame.detail[offset];
          y += positionWeight * frame.detail[offset + 1];
          z += positionWeight * frame.detail[offset + 2];
        }
        const p = clusterMembers[i] * 3;
        const weight = i === start ? 2 : 1;
        for (let axis = 0; axis < 3; axis++) {
          output[p + axis] += weight * (center[axis] + transform[3 * axis] * x +
            transform[3 * axis + 1] * y + transform[3 * axis + 2] * z);
        }
      }
    }
    const componentMatrices = new Float64Array(componentSizes.length * 9);
    const componentCenters = new Float64Array(componentSizes.length * 3);
    const consensusCenters = new Float64Array(componentCenters.length);
    for (let part = 0; part < componentSizes.length; part++) {
      rotationMatrix(rotation.blend(candidates, 'rotations', part * 4, pairwise), 0, transform);
      componentMatrices.set(transform, part * 9);
      for (const { frame, positionWeight } of candidates) {
        for (let axis = 0; axis < 3; axis++) componentCenters[part * 3 + axis] += positionWeight * frame.centers[part * 3 + axis];
      }
    }
    // Different vertices receive different numbers of cluster goals. Remove any
    // centroid drift after averaging so translation follows the saved poses exactly.
    for (let vertex = 0; vertex < component.length; vertex++) {
      const part = component[vertex];
      const count = clusterStarts[vertex + 1] - clusterStarts[vertex];
      for (let axis = 0; axis < 3; axis++) {
        const coordinate = vertex * 3 + axis;
        output[coordinate] /= count + 1;
        consensusCenters[part * 3 + axis] += output[coordinate] / componentSizes[part];
      }
    }
    for (let vertex = 0; vertex < component.length; vertex++) {
      const part = component[vertex];
      const p = vertex * 3;
      const x = output[p] - consensusCenters[3 * part];
      const y = output[p + 1] - consensusCenters[3 * part + 1];
      const z = output[p + 2] - consensusCenters[3 * part + 2];
      for (let axis = 0; axis < 3; axis++) {
        const row = 9 * part + 3 * axis;
        const value = scale * (componentCenters[3 * part + axis] + componentMatrices[row] * x +
          componentMatrices[row + 1] * y + componentMatrices[row + 2] * z);
        output[p + axis] = Number.isFinite(value) ? value : candidates.reduce((sum, candidate) =>
          sum + candidate.weight * candidate.positions[p + axis], 0);
      }
    }
    return output;
  }
}
