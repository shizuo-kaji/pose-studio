export type BlendPoint = readonly [x: number, y: number];

export interface BlendCoordinates {
  point: BlendPoint;
  weights: number[];
}

interface Boundary {
  edge: number;
  t: number;
  point: BlendPoint;
  distance: number;
}

/** Unit-radius vertices in screen coordinates, in the same order as the poses. */
export function blendPolygon(count: number): BlendPoint[] {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('The pose count must be a nonnegative integer.');
  if (count === 1) return [[0, 0]];
  if (count === 2) return [[-1, 0], [1, 0]];
  return Array.from({ length: count }, (_, index) => {
    const angle = -Math.PI / 2 + 2 * Math.PI * index / count;
    return [Math.cos(angle), Math.sin(angle)];
  });
}

export function normalizedBlendWeights(weights: readonly number[]): number[] {
  let max = 0;
  for (const weight of weights) {
    if (!Number.isFinite(weight) || weight < 0) throw new RangeError('Pose weights must be finite and nonnegative.');
    max = Math.max(max, weight);
  }
  // An otherwise empty blend previews the first saved pose.
  if (max === 0) return weights.map((_, index) => Number(index === 0));
  const scaled = weights.map(weight => weight / max);
  const sum = scaled.reduce((total, weight) => total + weight, 0);
  return scaled.map(weight => weight / sum);
}

function nearestOnEdge(query: BlendPoint, from: BlendPoint, to: BlendPoint, edge: number): Boundary {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = Math.hypot(dx, dy);
  const distanceAlong = length ? (query[0] - from[0]) * (dx / length) + (query[1] - from[1]) * (dy / length) : 0;
  const relative = length ? distanceAlong / length : 0;
  const epsilon = 8 * Number.EPSILON;
  const t = relative <= epsilon ? 0 : relative >= 1 - epsilon ? 1 : relative;
  const point: BlendPoint = t === 0 ? from : t === 1 ? to : [from[0] + t * dx, from[1] + t * dy];
  return { edge, t, point, distance: Math.hypot(point[0] - query[0], point[1] - query[1]) };
}

function boundaryCoordinates(vertices: readonly BlendPoint[], boundary: Boundary): BlendCoordinates {
  const weights = Array<number>(vertices.length).fill(0);
  weights[boundary.edge] = 1 - boundary.t;
  weights[(boundary.edge + 1) % vertices.length] = boundary.t;
  return { point: boundary.point, weights };
}

/** Floater mean value coordinates on a convex domain, projected onto its boundary when outside. */
export function weightsAtBlendPoint(vertices: readonly BlendPoint[], query: BlendPoint): BlendCoordinates {
  if (!Number.isFinite(query[0]) || !Number.isFinite(query[1])) throw new RangeError('The blend point must be finite.');
  const count = vertices.length;
  if (count === 0) return { point: [0, 0], weights: [] };
  if (count === 1) return { point: vertices[0], weights: [1] };
  if (count === 2) return boundaryCoordinates(vertices, nearestOnEdge(query, vertices[0], vertices[1], 0));

  let orientation = 0;
  let extent = 0;
  for (let i = 0; i < count; i++) {
    const a = vertices[i], b = vertices[(i + 1) % count];
    const ax = a[0] - vertices[0][0], ay = a[1] - vertices[0][1];
    const bx = b[0] - vertices[0][0], by = b[1] - vertices[0][1];
    orientation += ax * by - ay * bx;
    extent = Math.max(extent, Math.hypot(b[0] - a[0], b[1] - a[1]));
  }

  const tolerance = extent * 1e-12;
  let closest = nearestOnEdge(query, vertices[0], vertices[1], 0);
  let outside = false;
  for (let i = 0; i < count; i++) {
    const a = vertices[i], b = vertices[(i + 1) % count];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const signedDistance = Math.sign(orientation) * (dx * (query[1] - a[1]) - dy * (query[0] - a[0]));
    if (signedDistance < -tolerance * Math.hypot(dx, dy)) outside = true;
    const boundary = i === 0 ? closest : nearestOnEdge(query, a, b, i);
    if (boundary.distance < closest.distance) closest = boundary;
  }
  if (outside || closest.distance <= tolerance || orientation === 0) return boundaryCoordinates(vertices, closest);

  const radii = vertices.map(vertex => Math.hypot(vertex[0] - query[0], vertex[1] - query[1]));
  const tangents = vertices.map((vertex, i) => {
    const next = (i + 1) % count;
    const ax = (vertex[0] - query[0]) / radii[i], ay = (vertex[1] - query[1]) / radii[i];
    const bx = (vertices[next][0] - query[0]) / radii[next], by = (vertices[next][1] - query[1]) / radii[next];
    const sine = Math.abs(ax * by - ay * bx);
    const cosine = ax * bx + ay * by;
    // The equivalent formula on the obtuse side avoids subtracting nearly equal values at pi.
    return cosine >= 0 ? sine / (1 + cosine) : (1 - cosine) / sine;
  });
  const weights = radii.map((radius, i) => (tangents[(i + count - 1) % count] + tangents[i]) / radius);
  if (weights.some(weight => !Number.isFinite(weight))) return boundaryCoordinates(vertices, closest);
  return { point: query, weights: normalizedBlendWeights(weights) };
}

/** Place arbitrary slider weights at their centroid and check whether the map yields those weights. */
export function locateBlendWeights(vertices: readonly BlendPoint[], values: readonly number[]) {
  if (vertices.length !== values.length) throw new RangeError('Every pose must have a weight.');
  const weights = normalizedBlendWeights(values);
  let x = 0, y = 0;
  for (let i = 0; i < vertices.length; i++) {
    x += weights[i] * vertices[i][0];
    y += weights[i] * vertices[i][1];
  }
  const { point, weights: spatialWeights } = weightsAtBlendPoint(vertices, [x, y]);
  const exact = weights.every((weight, i) => Math.abs(weight - spatialWeights[i]) < 1e-6);
  return { point, weights, exact };
}
