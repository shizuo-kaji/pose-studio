import assert from 'node:assert/strict';
import test from 'node:test';
import { blendPolygon, locateBlendWeights, normalizedBlendWeights, weightsAtBlendPoint } from '../src/algorithms/blend-coordinates.ts';

function close(a, b, tolerance = 1e-12) {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < tolerance, `${a[i]} differs from ${b[i]}`);
}

test('the empty, point, and segment control domains have defined coordinates', () => {
  assert.deepEqual(weightsAtBlendPoint(blendPolygon(0), [1, 2]), { point: [0, 0], weights: [] });
  assert.deepEqual(weightsAtBlendPoint(blendPolygon(1), [1, 2]), { point: [0, 0], weights: [1] });
  assert.deepEqual(weightsAtBlendPoint(blendPolygon(2), [-.5, 2]), { point: [-.5, 0], weights: [.75, .25] });
  assert.deepEqual(weightsAtBlendPoint(blendPolygon(2), [2, 2]), { point: [1, 0], weights: [0, 1] });
});

test('polygon vertices and edges maintain exact endpoint and support weights', () => {
  for (const count of [3, 4, 5, 8, 16, 37]) {
    const vertices = blendPolygon(count);
    for (let i = 0; i < count; i++) {
      const vertex = vertices[i], next = (i + 1) % count;
      const oneHot = vertices.map((_, index) => Number(index === i));
      assert.deepEqual(weightsAtBlendPoint(vertices, vertex).weights, oneHot);
      const middle = vertex.map((value, axis) => .7 * value + .3 * vertices[next][axis]);
      const expected = vertices.map((_, index) => index === i ? .7 : index === next ? .3 : 0);
      const { point, weights } = weightsAtBlendPoint(vertices, middle);
      close(point, middle);
      close(weights, expected);
      for (let j = 0; j < count; j++) if (j !== i && j !== next) assert.equal(weights[j], 0);
    }
  }
});

test('interior weights are continuous, nonnegative, and reproduce the point in either winding', () => {
  for (const count of [3, 4, 6, 12, 24]) {
    const vertices = blendPolygon(count);
    const interior = [.173, .09];
    const { weights } = weightsAtBlendPoint(vertices, interior);
    assert.ok(weights.every(weight => weight > 0));
    assert.ok(Math.abs(weights.reduce((sum, weight) => sum + weight, 0) - 1) < 1e-12);
    const position = [0, 1].map(axis => weights.reduce((sum, weight, i) => sum + weight * vertices[i][axis], 0));
    close(position, interior);
    close(weightsAtBlendPoint(vertices.toReversed(), interior).weights.toReversed(), weights);
    close(weightsAtBlendPoint(vertices, [interior[0] + 1e-6, interior[1]]).weights, weights, 1e-5);
    const edge = [0, 1].map(axis => .5 * (vertices[0][axis] + vertices[1][axis]));
    const nearEdge = edge.map(value => value * (1 - 1e-8));
    close(weightsAtBlendPoint(vertices, nearEdge).weights, weightsAtBlendPoint(vertices, edge).weights, 1e-7);
    const nearCorner = vertices[0].map(value => value * (1 - 1e-8));
    close(weightsAtBlendPoint(vertices, nearCorner).weights, weightsAtBlendPoint(vertices, vertices[0]).weights, 1e-7);
  }
});

test('outside clicks project to the closest point of the convex domain', () => {
  const square = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  close(weightsAtBlendPoint(square, [.5, -3]).point, [.5, -1]);
  close(weightsAtBlendPoint(square, [.5, -3]).weights, [.25, .75, 0, 0]);
  assert.deepEqual(weightsAtBlendPoint(square, [-3, 4]), { point: [-1, 1], weights: [0, 0, 0, 1] });
});

test('arbitrary slider weights place the handle at the centroid without changing the weights', () => {
  const triangle = blendPolygon(3);
  assert.ok(locateBlendWeights(triangle, [20, 23, 5]).exact);
  const square = blendPolygon(4);
  const offMap = locateBlendWeights(square, [1, 0, 1, 0]);
  close(offMap.point, [0, 0]);
  assert.deepEqual(offMap.weights, [.5, 0, .5, 0]);
  assert.equal(offMap.exact, false);
  const spatial = weightsAtBlendPoint(square, [.24, -.23]);
  const roundTrip = locateBlendWeights(square, spatial.weights);
  assert.ok(roundTrip.exact);
  close(roundTrip.point, spatial.point);
  assert.deepEqual(normalizedBlendWeights([1e308, 1e308, 0]), [.5, .5, 0]);
  assert.deepEqual(normalizedBlendWeights([0, 0, 0]), [1, 0, 0]);
  assert.throws(() => normalizedBlendWeights([1, -1]), RangeError);
});
