type Vec3 = [number, number, number];

interface Frame {
  tangent: Vec3;
  bitangent: Vec3;
  normal: Vec3;
  ab: [number, number];
  ac: [number, number];
  area: number;
  scale: number;
}

interface Segment {
  from: Float64Array;
  to: Float64Array;
  fromWork: Float64Array;
  toWork: Float64Array;
  fromCentroids: Float64Array;
  toCentroids: Float64Array;
  local: Float64Array;
  scale: number;
}

// A triangle packs its axis-angle, two principal stretch directions, two log
// stretches, its source log scale, and the two source edges in the stretch basis.
const LOCAL_SIZE = 17;

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function triangleFrame(positions: Float64Array, a: number, b: number, c: number): Frame | undefined {
  const ab: Vec3 = [positions[b] - positions[a], positions[b + 1] - positions[a + 1], positions[b + 2] - positions[a + 2]];
  const ac: Vec3 = [positions[c] - positions[a], positions[c + 1] - positions[a + 1], positions[c + 2] - positions[a + 2]];
  const bc: Vec3 = [positions[c] - positions[b], positions[c + 1] - positions[b + 1], positions[c + 2] - positions[b + 2]];
  const lengths = [Math.hypot(...ab), Math.hypot(...ac), Math.hypot(...bc)];
  const scale = Math.max(...lengths);
  if (!(scale > 0) || !Number.isFinite(scale)) return;

  const longest = [ab, ac, bc][lengths.indexOf(scale)];
  const tangent: Vec3 = [longest[0] / scale, longest[1] / scale, longest[2] / scale];
  for (let axis = 0; axis < 3; axis++) {
    ab[axis] /= scale;
    ac[axis] /= scale;
  }
  const crossProduct = cross(ab, ac);
  const area = Math.hypot(...crossProduct);
  if (!(area > 1e-10)) return;
  const normal: Vec3 = [crossProduct[0] / area, crossProduct[1] / area, crossProduct[2] / area];
  const bitangent = cross(normal, tangent);
  return {
    tangent, bitangent, normal, area, scale,
    ab: [dot(ab, tangent), dot(ab, bitangent)],
    ac: [dot(ac, tangent), dot(ac, bitangent)],
  };
}

function rotationAxisAngle(source: Frame, target: Frame, cosine: number, sine: number): [number, number, number, number] {
  // Lift the in-plane polar rotation to world coordinates in the two oriented frames.
  const matrix = new Float64Array(9);
  for (let row = 0; row < 3; row++) {
    const u = target.tangent[row] * cosine + target.bitangent[row] * sine;
    const v = target.bitangent[row] * cosine - target.tangent[row] * sine;
    for (let column = 0; column < 3; column++) {
      matrix[row * 3 + column] = u * source.tangent[column] + v * source.bitangent[column] +
        target.normal[row] * source.normal[column];
    }
  }
  const [xx, xy, xz, yx, yy, yz, zx, zy, zz] = matrix;
  const trace = xx + yy + zz;
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const scale = 2 * Math.sqrt(1 + trace);
    [x, y, z, w] = [(zy - yz) / scale, (xz - zx) / scale, (yx - xy) / scale, scale / 4];
  } else if (xx >= yy && xx >= zz) {
    const scale = 2 * Math.sqrt(1 + xx - yy - zz);
    [x, y, z, w] = [scale / 4, (xy + yx) / scale, (xz + zx) / scale, (zy - yz) / scale];
  } else if (yy >= zz) {
    const scale = 2 * Math.sqrt(1 + yy - xx - zz);
    [x, y, z, w] = [(xy + yx) / scale, scale / 4, (yz + zy) / scale, (xz - zx) / scale];
  } else {
    const scale = 2 * Math.sqrt(1 + zz - xx - yy);
    [x, y, z, w] = [(xz + zx) / scale, (yz + zy) / scale, scale / 4, (yx - xy) / scale];
  }
  const length = Math.hypot(x, y, z);
  if (length < 1e-14) return [1, 0, 0, 0];
  // At exactly pi, both axes describe the same endpoint. Pick the same sign across rigid faces.
  const atHalfTurn = Math.abs(w) < 1e-12;
  const firstNonzero = [x, y, z].find((value) => Math.abs(value) > 1e-8) ?? z;
  const sign = (atHalfTurn ? firstNonzero : w) < 0 ? -1 : 1;
  return [sign * x / length, sign * y / length, sign * z / length, 2 * Math.atan2(length, atHalfTurn ? 0 : Math.abs(w))];
}

function prepareTriangle(source: Frame, target: Frame, local: Float64Array, offset: number): void {
  const [ax, ay] = source.ab;
  const [bx, by] = source.ac;
  const [cx, cy] = target.ab;
  const [dx, dy] = target.ac;

  // F is the deformation gradient in the two tangent frames, with scale handled in log space.
  const f00 = (cx * by - dx * ay) / source.area;
  const f01 = (dx * ax - cx * bx) / source.area;
  const f10 = (cy * by - dy * ay) / source.area;
  const f11 = (dy * ax - cy * bx) / source.area;
  const trace = Math.hypot(f00 + f11, f10 - f01);
  const cos = (f00 + f11) / trace;
  const sin = (f10 - f01) / trace;
  const s00 = cos * f00 + sin * f10;
  const s11 = -sin * f01 + cos * f11;
  const s01 = 0.5 * (cos * f01 + sin * f11 - sin * f00 + cos * f10);
  const spread = Math.hypot(s00 - s11, 2 * s01);
  const maxStretch = (trace + spread) / 2;
  const minStretch = target.area / (source.area * maxStretch);
  if (!(minStretch > 0) || !(maxStretch / minStretch < 1e10)) return;

  const angle = 0.5 * Math.atan2(2 * s01, s00 - s11);
  const u = Math.cos(angle);
  const v = Math.sin(angle);
  const scaleLog = Math.log(target.scale) - Math.log(source.scale);
  const rotation = rotationAxisAngle(source, target, cos, sin);
  local.set([
    ...rotation,
    source.tangent[0] * u + source.bitangent[0] * v,
    source.tangent[1] * u + source.bitangent[1] * v,
    source.tangent[2] * u + source.bitangent[2] * v,
    source.bitangent[0] * u - source.tangent[0] * v,
    source.bitangent[1] * u - source.tangent[1] * v,
    source.bitangent[2] * u - source.tangent[2] * v,
    Math.log(maxStretch) + scaleLog, Math.log(minStretch) + scaleLog, Math.log(source.scale),
    ax * u + ay * v, ay * u - ax * v,
    bx * u + by * v, by * u - bx * v,
  ], offset);
}

function linearBlend(from: Float64Array, to: Float64Array, t: number): Float64Array {
  const output = new Float64Array(from.length);
  for (let i = 0; i < output.length; i++) output[i] = (1 - t) * from[i] + t * to[i];
  return output;
}

/** Triangle deformation-gradient interpolation with a weighted graph reconstruction. */
export class PoseInterpolator {
  private readonly coordinateCount: number;
  private readonly triangles: Uint32Array;
  private readonly triangleEdges: Int32Array;
  private readonly edgeFrom: Uint32Array;
  private readonly edgeTo: Uint32Array;
  private readonly edgeWeight: Uint32Array;
  private readonly inverseDegree: Float64Array;
  private readonly visitOrder: Uint32Array;
  private readonly parentEdge: Int32Array;
  private readonly component: Uint32Array;
  private readonly inverseComponentSize: Float64Array;
  private segment: Segment | undefined;

  constructor(indices: Uint32Array, vertexCount: number) {
    if (!Number.isSafeInteger(vertexCount * vertexCount) || !Number.isInteger(vertexCount) ||
      vertexCount < 0 || indices.length % 3 !== 0) {
      throw new RangeError('Expected a vertex count and triangle indices.');
    }
    this.coordinateCount = vertexCount * 3;
    const edges = new Map<number, number>();
    const edgeFrom: number[] = [];
    const edgeTo: number[] = [];
    const edgeWeight: number[] = [];
    const triangles: number[] = [];
    const triangleEdges: number[] = [];
    const adjacent: number[][] = Array.from({ length: vertexCount }, () => []);
    const addEdge = (a: number, b: number): number => {
      const from = Math.min(a, b);
      const to = Math.max(a, b);
      const key = from * vertexCount + to;
      let edge = edges.get(key);
      if (edge === undefined) {
        edge = edgeFrom.length;
        edges.set(key, edge);
        edgeFrom.push(from * 3);
        edgeTo.push(to * 3);
        edgeWeight.push(0);
        adjacent[from].push(edge);
        adjacent[to].push(edge);
      }
      edgeWeight[edge]++;
      return a === from ? edge + 1 : -(edge + 1);
    };
    for (let i = 0; i < indices.length; i += 3) {
      const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
      if (a >= vertexCount || b >= vertexCount || c >= vertexCount) {
        throw new RangeError('A triangle refers to a missing vertex.');
      }
      if (a === b || b === c || c === a) continue;
      triangles.push(a * 3, b * 3, c * 3);
      triangleEdges.push(addEdge(a, b), addEdge(a, c), addEdge(b, c));
    }
    this.triangles = Uint32Array.from(triangles);
    this.triangleEdges = Int32Array.from(triangleEdges);
    this.edgeFrom = Uint32Array.from(edgeFrom);
    this.edgeTo = Uint32Array.from(edgeTo);
    this.edgeWeight = Uint32Array.from(edgeWeight);
    const degree = new Float64Array(vertexCount);
    for (let edge = 0; edge < edgeFrom.length; edge++) {
      degree[edgeFrom[edge] / 3] += edgeWeight[edge];
      degree[edgeTo[edge] / 3] += edgeWeight[edge];
    }
    this.inverseDegree = degree.map((value) => value > 0 ? 1 / value : 0);

    this.visitOrder = new Uint32Array(vertexCount);
    this.parentEdge = new Int32Array(vertexCount).fill(-1);
    this.component = new Uint32Array(vertexCount);
    const seen = new Uint8Array(vertexCount);
    const sizes: number[] = [];
    let visited = 0;
    for (let vertex = 0; vertex < vertexCount; vertex++) {
      if (seen[vertex]) continue;
      const start = visited;
      this.visitOrder[visited++] = vertex;
      seen[vertex] = 1;
      for (let i = start; i < visited; i++) {
        const current = this.visitOrder[i];
        this.component[current] = sizes.length;
        for (const edge of adjacent[current]) {
          const left = edgeFrom[edge] / 3;
          const next = current === left ? edgeTo[edge] / 3 : left;
          if (seen[next]) continue;
          seen[next] = 1;
          this.parentEdge[next] = edge;
          this.visitOrder[visited++] = next;
        }
      }
      sizes.push(visited - start);
    }
    this.inverseComponentSize = Float64Array.from(sizes, (size) => 1 / size);
  }

  interpolate(from: Float64Array, to: Float64Array, t: number, method: 'shape' | 'linear' = 'shape'): Float64Array {
    if (from.length !== this.coordinateCount || to.length !== this.coordinateCount) {
      throw new RangeError('Poses must have the same vertex count and order as the mesh.');
    }
    if (!Number.isFinite(t)) throw new RangeError('The interpolation value must be finite.');
    if (t <= 0 || from === to) return from.slice();
    if (t >= 1) return to.slice();
    if (method === 'linear' || this.triangles.length === 0) return linearBlend(from, to, t);

    // The caller keeps these pose buffers immutable while they are used for a segment.
    const segment = this.segment?.from === from && this.segment.to === to
      ? this.segment : this.prepareSegment(from, to);
    const deltas = this.blendTriangleEdges(segment, t);
    const output = new Float64Array(this.coordinateCount);

    // Integrating a spanning tree reproduces compatible edge fields immediately.
    for (const vertex of this.visitOrder) {
      const edge = this.parentEdge[vertex];
      if (edge < 0) continue;
      const child = vertex * 3;
      const forward = child === this.edgeTo[edge];
      const parent = forward ? this.edgeFrom[edge] : this.edgeTo[edge];
      const factor = (forward ? 1 : -1) / this.edgeWeight[edge];
      for (let axis = 0; axis < 3; axis++) {
        output[child + axis] = output[parent + axis] + factor * deltas[edge * 3 + axis];
      }
    }
    this.reconcileEdges(output, deltas);

    const centroids = this.centroids(output);
    for (let vertex = 0; vertex < this.inverseDegree.length; vertex++) {
      const part = this.component[vertex] * 3;
      for (let axis = 0; axis < 3; axis++) {
        const i = vertex * 3 + axis;
        const mean = (1 - t) * segment.fromCentroids[part + axis] + t * segment.toCentroids[part + axis];
        const position = (output[i] - centroids[part + axis] + mean) * segment.scale;
        output[i] = this.inverseDegree[vertex] && Number.isFinite(position) ? position : (1 - t) * from[i] + t * to[i];
      }
    }
    return output;
  }

  private prepareSegment(from: Float64Array, to: Float64Array): Segment {
    let maxPosition = 0;
    for (let i = 0; i < from.length; i++) {
      maxPosition = Math.max(maxPosition, Math.abs(from[i]), Math.abs(to[i]));
    }
    if (!Number.isFinite(maxPosition)) throw new RangeError('Pose coordinates must be finite.');
    const scale = (maxPosition > 1e100 || (maxPosition > 0 && maxPosition < 1e-100)) ? maxPosition : 1;
    const fromWork = scale === 1 ? from : from.map((value) => value / scale);
    const toWork = scale === 1 ? to : to.map((value) => value / scale);
    const local = new Float64Array(this.triangles.length / 3 * LOCAL_SIZE);
    const halfTurnAxes = new Map<number, Vec3>();
    for (let i = 0; i < this.triangles.length; i += 3) {
      const offset = i / 3 * LOCAL_SIZE;
      local[offset + 3] = Number.NaN;
      const [a, b, c] = [this.triangles[i], this.triangles[i + 1], this.triangles[i + 2]];
      const source = triangleFrame(fromWork, a, b, c);
      const target = triangleFrame(toWork, a, b, c);
      if (source && target) prepareTriangle(source, target, local, offset);
      if (local[offset + 3] === Math.PI) {
        const part = this.component[a / 3];
        const axis: Vec3 = [local[offset], local[offset + 1], local[offset + 2]];
        const reference = halfTurnAxes.get(part);
        if (!reference) halfTurnAxes.set(part, axis);
        else if (dot(axis, reference) < -0.999) {
          // Keep the same half-turn branch where neighboring geometry agrees on the axis.
          for (let coordinate = 0; coordinate < 3; coordinate++) local[offset + coordinate] *= -1;
        }
      }
    }
    this.segment = {
      from, to, fromWork, toWork, local, scale,
      fromCentroids: this.centroids(fromWork), toCentroids: this.centroids(toWork),
    };
    return this.segment;
  }

  private blendTriangleEdges(segment: Segment, t: number): Float64Array {
    const { local, fromWork, toWork } = segment;
    const deltas = new Float64Array(this.edgeFrom.length * 3);
    const triangleDeltas = new Float64Array(6);
    for (let i = 0; i < this.triangles.length; i += 3) {
      const offset = i / 3 * LOCAL_SIZE;
      if (Number.isNaN(local[offset + 3])) {
        // A collapsed or extremely skinny face still contributes finite linear edge targets.
        const a = this.triangles[i];
        for (let side = 0; side < 2; side++) {
          const b = this.triangles[i + side + 1];
          for (let axis = 0; axis < 3; axis++) {
            triangleDeltas[side * 3 + axis] = (1 - t) * (fromWork[b + axis] - fromWork[a + axis]) +
              t * (toWork[b + axis] - toWork[a + axis]);
          }
        }
      } else {
        const rx = local[offset];
        const ry = local[offset + 1];
        const rz = local[offset + 2];
        const theta = t * local[offset + 3];
        const cos = Math.cos(theta);
        const sin = Math.sin(theta);
        const logScale = local[offset + 12];
        const stretchU = Math.exp(logScale + t * local[offset + 10]);
        const stretchV = Math.exp(logScale + t * local[offset + 11]);
        for (let side = 0; side < 2; side++) {
          const u = local[offset + 13 + side * 2] * stretchU;
          const v = local[offset + 14 + side * 2] * stretchV;
          const x = local[offset + 4] * u + local[offset + 7] * v;
          const y = local[offset + 5] * u + local[offset + 8] * v;
          const z = local[offset + 6] * u + local[offset + 9] * v;
          const along = (1 - cos) * (rx * x + ry * y + rz * z);
          triangleDeltas[side * 3] = cos * x + sin * (ry * z - rz * y) + along * rx;
          triangleDeltas[side * 3 + 1] = cos * y + sin * (rz * x - rx * z) + along * ry;
          triangleDeltas[side * 3 + 2] = cos * z + sin * (rx * y - ry * x) + along * rz;
        }
      }
      for (let side = 0; side < 3; side++) {
        const directedEdge = this.triangleEdges[i + side];
        const edge = (Math.abs(directedEdge) - 1) * 3;
        const sign = Math.sign(directedEdge);
        for (let axis = 0; axis < 3; axis++) {
          const d = side === 2 ? triangleDeltas[3 + axis] - triangleDeltas[axis] : triangleDeltas[side * 3 + axis];
          deltas[edge + axis] += sign * d;
        }
      }
    }
    return deltas;
  }

  private centroids(positions: Float64Array): Float64Array {
    const centroids = new Float64Array(this.inverseComponentSize.length * 3);
    for (let vertex = 0; vertex < this.component.length; vertex++) {
      const part = this.component[vertex];
      const inverseSize = this.inverseComponentSize[part];
      for (let axis = 0; axis < 3; axis++) centroids[part * 3 + axis] += positions[vertex * 3 + axis] * inverseSize;
    }
    return centroids;
  }

  private reconcileEdges(output: Float64Array, deltas: Float64Array): void {
    // Minimize weighted squared edge errors. The Laplacian's null space is one
    // translation per component, so project the preconditioned vectors to zero mean.
    const { edgeFrom, edgeTo, edgeWeight, inverseDegree, component, inverseComponentSize } = this;
    const residual = new Float64Array(output.length);
    let edgeEnergy = 0;
    for (let edge = 0; edge < edgeFrom.length; edge++) {
      const a = edgeFrom[edge];
      const b = edgeTo[edge];
      const weight = edgeWeight[edge];
      for (let axis = 0; axis < 3; axis++) {
        const target = deltas[edge * 3 + axis];
        const error = target - weight * (output[b + axis] - output[a + axis]);
        residual[a + axis] -= error;
        residual[b + axis] += error;
        edgeEnergy += target * (target / weight);
      }
    }
    let errorSquared = 0;
    for (const value of residual) errorSquared += value * value;
    const tolerance = Math.max(errorSquared * 1e-12, edgeEnergy * 1e-24);
    if (!(errorSquared > tolerance)) return;

    const step = new Float64Array(output.length);
    const preconditioned = new Float64Array(output.length);
    const application = new Float64Array(output.length);
    const sums = new Float64Array(inverseComponentSize.length * 3);
    let previous = 0;
    const maxIterations = Math.min(192, 24 + 2 * Math.ceil(Math.sqrt(inverseDegree.length)));
    for (let iteration = 0; iteration < maxIterations; iteration++) {
      sums.fill(0);
      for (let vertex = 0; vertex < inverseDegree.length; vertex++) {
        const part = component[vertex];
        for (let axis = 0; axis < 3; axis++) {
          const index = vertex * 3 + axis;
          preconditioned[index] = residual[index] * inverseDegree[vertex];
          sums[part * 3 + axis] += preconditioned[index] * inverseComponentSize[part];
        }
      }
      let product = 0;
      for (let vertex = 0; vertex < inverseDegree.length; vertex++) {
        const part = component[vertex] * 3;
        for (let axis = 0; axis < 3; axis++) {
          const index = vertex * 3 + axis;
          preconditioned[index] -= sums[part + axis];
          product += residual[index] * preconditioned[index];
        }
      }
      if (!(product > 0)) break;
      const beta = previous ? product / previous : 0;
      for (let i = 0; i < step.length; i++) step[i] = preconditioned[i] + beta * step[i];

      application.fill(0);
      let denominator = 0;
      for (let edge = 0; edge < edgeFrom.length; edge++) {
        const a = edgeFrom[edge];
        const b = edgeTo[edge];
        for (let axis = 0; axis < 3; axis++) {
          const diff = step[b + axis] - step[a + axis];
          const weighted = edgeWeight[edge] * diff;
          application[a + axis] -= weighted;
          application[b + axis] += weighted;
          denominator += diff * weighted;
        }
      }
      const alpha = product / denominator;
      if (!Number.isFinite(alpha)) break;
      errorSquared = 0;
      for (let i = 0; i < output.length; i++) {
        output[i] += alpha * step[i];
        residual[i] -= alpha * application[i];
        errorSquared += residual[i] * residual[i];
      }
      if (!(errorSquared > tolerance)) break;
      previous = product;
    }
  }
}
