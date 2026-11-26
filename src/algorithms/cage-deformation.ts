type Point = readonly [number, number, number];
export type CageTriangle = readonly [number, number, number];

export const boxCageFaces: readonly CageTriangle[] = [
  [0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6],
  [0, 1, 5], [0, 5, 4], [2, 6, 7], [2, 7, 3],
  [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5],
] as const;

export interface CageVertexInsertion {
  index: number;
  anchor: Point;
  parents: CageTriangle;
  weights: Point;
  triangles: readonly CageTriangle[];
}

/** Split a bind face at the same barycentric position picked on its posed counterpart. */
export function insertCageVertex(
  corners: readonly Point[], triangles: readonly CageTriangle[], faceIndex: number, barycentric: Point,
): CageVertexInsertion | undefined {
  const parents = triangles[faceIndex];
  if (!parents || barycentric.some((value) => !Number.isFinite(value) || value < -1e-6)) return;
  const sum = barycentric[0] + barycentric[1] + barycentric[2];
  if (!(sum > 0) || !Number.isFinite(sum)) return;
  // Near-edge clicks share one new vertex across both incident faces. Near a
  // corner there is already a control and an extra vertex would form slivers.
  const snap = 0.025;
  const kept = barycentric.map((value) => value < snap * sum ? 0 : value);
  const active = kept.flatMap((value, i) => value > 0 ? [parents[i]] : []);
  if (active.length < 2) return;
  const keptSum = kept[0] + kept[1] + kept[2];
  const weights: Point = [kept[0] / keptSum, kept[1] / keptSum, kept[2] / keptSum];
  if (parents.some((parent) => !corners[parent])) return;
  const [a, b, c] = parents.map((parent) => corners[parent]);
  const interpolate = (axis: number) => a[axis] + weights[1] * (b[axis] - a[axis]) + weights[2] * (c[axis] - a[axis]);
  const anchor: Point = [interpolate(0), interpolate(1), interpolate(2)];
  if (!anchor.every(Number.isFinite) || corners.some((point) => point.every((value, axis) => value === anchor[axis]))) return;

  const index = corners.length;
  let updated: readonly CageTriangle[];
  if (active.length === 3) {
    const [a, b, c] = parents;
    updated = [...triangles.slice(0, faceIndex), [a, b, index], [b, c, index], [c, a, index], ...triangles.slice(faceIndex + 1)];
  } else {
    const [start, end] = active;
    let splitCount = 0;
    updated = triangles.flatMap((face): readonly CageTriangle[] => {
      if (!face.includes(start) || !face.includes(end)) return [face];
      splitCount++;
      const first = face.indexOf(start);
      const next = (first + 1) % 3;
      const [a, b, c] = face[next] === end
        ? [start, end, face[(first + 2) % 3]] : [end, start, face[next]];
      return [[a, index, c], [index, b, c]];
    });
    if (splitCount !== 2) return;
  }
  return { index, anchor, parents, weights, triangles: updated };
}

export function validCageTopology(count: number, triangles: readonly CageTriangle[]): boolean {
  if (!Number.isInteger(count) || count < 4 || !Number.isSafeInteger(count * count) || triangles.length < 4) return false;
  const edges = new Map<number, number>();
  const paired = new Set<number>();
  const links = Array.from({ length: count }, () => new Map<number, number>());
  const neighbors = Array.from({ length: triangles.length }, () => [] as number[]);
  for (const [face, triangle] of triangles.entries()) {
    if (triangle.length !== 3 || new Set(triangle).size !== 3 || triangle.some((i) => !Number.isInteger(i) || i < 0 || i >= count)) return false;
    for (let i = 0; i < 3; i++) {
      const a = triangle[i];
      const b = triangle[(i + 1) % 3];
      const c = triangle[(i + 2) % 3];
      const edge = Math.min(a, b) * count + Math.max(a, b);
      if (paired.has(edge) || links[a].has(b)) return false;
      const first = edges.get(edge);
      const signedFace = (face + 1) * (a < b ? 1 : -1);
      if (first === undefined) edges.set(edge, signedFace);
      else {
        if (Math.sign(first) === Math.sign(signedFace)) return false;
        const other = Math.abs(first) - 1;
        neighbors[face].push(other);
        neighbors[other].push(face);
        paired.add(edge);
      }
      links[a].set(b, c);
    }
  }
  if (edges.size !== paired.size || count - edges.size + triangles.length !== 2) return false;
  const visited = new Set([0]);
  for (const face of visited) for (const adjacent of neighbors[face]) visited.add(adjacent);
  if (visited.size !== triangles.length) return false;

  // Each vertex must have one circular fan; a pinched surface is not a cage.
  for (const link of links) {
    if (link.size < 3) return false;
    const first = link.keys().next().value!;
    let current = first;
    for (let i = 0; i < link.size; i++) {
      const next = link.get(current);
      if (next === undefined || (i + 1 < link.size && next === first)) return false;
      current = next;
    }
    if (current !== first) return false;
  }
  return true;
}

function subtract(a: Point, b: Point): Point {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale(a: Point, s: number): Point {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function dot(a: Point, b: Point): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Point, b: Point): Point {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function checkPositions(rest: Float64Array): void {
  if (!rest.length || rest.length % 3 !== 0 || !rest.every(Number.isFinite)) {
    throw new RangeError('A cage needs a nonempty array of finite XYZ positions.');
  }
}

/** Corners have index x + 2*y + 4*z, with a set bit selecting the upper coordinate. */
export function boxCage(rest: Float64Array): readonly Point[] {
  checkPositions(rest);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < rest.length; i++) {
    min[i % 3] = Math.min(min[i % 3], rest[i]);
    max[i % 3] = Math.max(max[i % 3], rest[i]);
  }
  const span = min.map((value, i) => max[i] - value);
  const size = Math.max(...span) || 1;
  if (!Number.isFinite(size)) throw new RangeError('The mesh dimensions exceed the cage numeric range.');
  const padding = span.map((width, i) => Math.max(
    size * 0.065,
    width * 0.11,
    Math.max(Math.abs(min[i]), Math.abs(max[i])) * Number.EPSILON * 4,
  ));
  return Array.from({ length: 8 }, (_, corner) => {
    const coordinate = (axis: number) => corner & (1 << axis) ? max[axis] + padding[axis] : min[axis] - padding[axis];
    return [coordinate(0), coordinate(1), coordinate(2)];
  });
}

const tolerance = 1e-10;

function boundaryCoordinates(point: Point, corners: readonly Point[], triangles: readonly CageTriangle[], weights: Float64Array): boolean {
  for (const [a, b, c] of triangles) {
    const e = subtract(corners[b], corners[a]);
    const f = subtract(corners[c], corners[a]);
    const displacement = subtract(point, corners[a]);
    const normal = cross(e, f);
    const area = Math.hypot(...normal);
    if (Math.abs(dot(normal, displacement)) > tolerance * area) continue;

    const normalSquared = area * area;
    const u = dot(cross(displacement, f), normal) / normalSquared;
    const v = dot(cross(e, displacement), normal) / normalSquared;
    const w = 1 - u - v;
    if (Math.min(u, v, w) < -tolerance) continue;
    const positive = [w, u, v].map((value) => Math.max(0, value));
    const sum = positive[0] + positive[1] + positive[2];
    weights[a] = positive[0] / sum;
    weights[b] = positive[1] / sum;
    weights[c] = positive[2] / sum;
    return true;
  }
  return false;
}

function meanValueCoordinates(point: Point, corners: readonly Point[], triangles: readonly CageTriangle[], weights: Float64Array): void {
  const rays = corners.map((corner) => subtract(corner, point));
  const distances = rays.map((ray) => Math.hypot(...ray));
  const nearestCorner = distances.findIndex((distance) => distance <= tolerance);
  if (nearestCorner !== -1) {
    weights[nearestCorner] = 1;
    return;
  }
  if (boundaryCoordinates(point, corners, triangles, weights)) return;
  const directions = rays.map((ray, i) => scale(ray, 1 / distances[i]));

  // Integrate each triangle's spherical projection (Ju, Schaefer & Warren, 2005).
  // atan2 with great-circle edge normals stays accurate for small spherical angles.
  for (const triangle of triangles) {
    const unitRays = triangle.map((index) => directions[index]);
    const normals = unitRays.map((_, i) => cross(unitRays[(i + 1) % 3], unitRays[(i + 2) % 3]));
    const sines = normals.map((normal) => Math.hypot(...normal));
    const edgeAngles = sines.map((sine, i) => Math.atan2(sine, dot(unitRays[(i + 1) % 3], unitRays[(i + 2) % 3])));
    const normalizedNormals = normals.map((normal, i) => scale(normal, 1 / sines[i]));
    for (let i = 0; i < 3; i++) {
      const j = (i + 1) % 3;
      const k = (i + 2) % 3;
      const integral = edgeAngles[i] + edgeAngles[j] * dot(normalizedNormals[i], normalizedNormals[j])
        + edgeAngles[k] * dot(normalizedNormals[i], normalizedNormals[k]);
      weights[triangle[i]] += integral / (distances[triangle[i]] * dot(unitRays[i], normalizedNormals[i]));
    }
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!(sum > 0) || !Number.isFinite(sum)) throw new RangeError('The cage could not bind the mesh vertex.');
  for (let i = 0; i < weights.length; i++) weights[i] /= sum;
}

/** Mean value deformation of a mesh enclosed by a triangulated convex bind cage. */
export class CageDeformer {
  private readonly rest: Float64Array;
  private readonly weights: Float64Array;
  private readonly cageSize: number;

  constructor(rest: Float64Array, cage: readonly Point[] = boxCage(rest), triangles: readonly CageTriangle[] = boxCageFaces) {
    checkPositions(rest);
    if (cage.some((corner) => corner.length !== 3 || !corner.every(Number.isFinite)) || !validCageTopology(cage.length, triangles)) {
      throw new RangeError('Expected an oriented, closed cage with finite vertices.');
    }
    const center = cage[0];
    const range = cage.reduce((range, corner) => Math.max(range, ...subtract(corner, center).map(Math.abs)), 0);
    if (!(range > 0) || !Number.isFinite(range)) throw new RangeError('The cage must enclose a finite volume.');
    const normalized = (point: Point): Point => [(point[0] - center[0]) / range, (point[1] - center[1]) / range, (point[2] - center[2]) / range];
    const corners = cage.map(normalized);
    const planes = triangles.map(([a, b, c]) => {
      const normal = cross(subtract(corners[b], corners[a]), subtract(corners[c], corners[a]));
      const area = Math.hypot(...normal);
      if (area <= tolerance ** 2) throw new RangeError('The cage contains a degenerate triangle.');
      const unit = scale(normal, 1 / area);
      const plane = dot(unit, corners[a]);
      if (corners.some((corner) => dot(unit, corner) > plane + tolerance)
        || !corners.some((corner) => dot(unit, corner) < plane - tolerance)) {
        throw new RangeError('Cage corners must define an outward-facing, convex volume.');
      }
      return { unit, plane };
    });
    this.rest = rest.slice();
    this.cageSize = cage.length;
    this.weights = new Float64Array((rest.length / 3) * this.cageSize);
    for (let i = 0; i < rest.length; i += 3) {
      const point = normalized([rest[i], rest[i + 1], rest[i + 2]]);
      if (planes.some(({ unit, plane }) => dot(unit, point) > plane + tolerance)) {
        throw new RangeError(`Mesh vertex ${i / 3} lies outside the cage.`);
      }
      const start = (i / 3) * this.cageSize;
      meanValueCoordinates(point, corners, triangles, this.weights.subarray(start, start + this.cageSize));
    }
  }

  deform(offsets: readonly Point[]): Float64Array {
    if (offsets.length !== this.cageSize || offsets.some((point) => point.length !== 3 || !point.every(Number.isFinite))) {
      throw new RangeError('Expected one finite XYZ offset per cage vertex.');
    }
    const firstOffset = offsets[0];
    if (offsets.every((point) => point.every((value, axis) => value === firstOffset[axis]))) {
      if (firstOffset.every((value) => value === 0)) return this.rest.slice();
      const shifted = this.rest.map((value, i) => value + firstOffset[i % 3]);
      if (!shifted.every(Number.isFinite)) throw new RangeError('The cage produced an out-of-range position.');
      return shifted;
    }

    const result = this.rest.slice();
    for (let i = 0; i < result.length; i += 3) {
      const start = (i / 3) * this.cageSize;
      for (let j = 0; j < this.cageSize; j++) {
        const weight = this.weights[start + j];
        for (let axis = 0; axis < 3; axis++) result[i + axis] += offsets[j][axis] * weight;
      }
    }
    if (!result.every(Number.isFinite)) throw new RangeError('The cage produced an out-of-range position.');
    return result;
  }
}
