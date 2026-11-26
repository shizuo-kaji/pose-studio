import assert from 'node:assert/strict';
import test from 'node:test';
import { ShapeFlow } from '../src/algorithms/shape-flow.ts';

const cube = Float64Array.from([-1, 1].flatMap(x => [-1, 1].flatMap(y => [-1, 1].map(z => [x, y, z]))).flat());

function near(actual, expected, tolerance = 1e-11) {
  assert.equal(actual.length, expected.length);
  assert.ok(actual.every(Number.isFinite));
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) < tolerance, `coordinate ${i}: ${actual[i]} vs ${expected[i]}`);
  }
}

function rigidX90(points) {
  return points.map((value, i) => i % 3 === 0 ? value + 4 :
    i % 3 === 1 ? -points[i + 1] - 3 : points[i - 1] + 5);
}

test('flow starts exactly at the source and leaves globally rigid target changes neutral', () => {
  const target = rigidX90(cube);
  const flow = new ShapeFlow(cube, target);
  assert.deepEqual(flow.flow(0), cube);
  near(flow.flow(.37), cube);
  near(flow.flow(1), cube);
  assert.notDeepEqual(flow.flow(1), target);
  assert.deepEqual(new ShapeFlow(cube, cube.slice()).flow(.5), cube);
});

test('the affine term follows the original Shape Flow gradient even with zero attraction', () => {
  const initialScale = [1.9, .59, 1.31];
  const source = cube.map((value, i) => value * initialScale[i % 3]);
  const flow = new ShapeFlow(source, cube);
  const duration = .22;
  const attraction = 0;
  const reference = initialScale.slice();
  const timeStep = duration / 10_000;
  // With a cube target and a diagonal fit, F^T F and the target covariance are
  // diagonal. The original Maya update reduces to these three scalar equations.
  for (let step = 0; step < 10_000; step++) {
    const normProduct = Math.hypot(...reference) * Math.sqrt(3);
    const derivative = reference.map(value => attraction * (1 - value) - normProduct * value * (value ** 2 - 1));
    for (let i = 0; i < 3; i++) reference[i] += timeStep * derivative[i];
  }
  const result = flow.flow(duration, { attraction });
  near(result, cube.map((value, i) => value * reference[i % 3]), .015);
  const end = flow.flow(1, { attraction });
  near(end, cube, .004);
  assert.notDeepEqual(end, source);
});

test('orthogonal source detail decays continuously with adjustable attraction and deterministic scrubbing', () => {
  const source = cube.map((value, i) => i % 3 === 2 ? value + .23 * cube[i - 2] * cube[i - 1] : value);
  const flow = new ShapeFlow(source, cube);
  const time = .37, attraction = 2.5;
  const before = flow.flow(time, { attraction });
  const expected = cube.map((value, i) => value + Math.exp(-attraction * time) * (source[i] - value));
  near(before, expected);
  near(flow.flow(.8, { attraction: 0 }), source);
  const faster = flow.flow(time, { attraction: 10 });
  assert.ok(Math.abs(faster[2] - cube[2]) < Math.abs(before[2] - cube[2]));
  assert.deepEqual(flow.flow(time, { attraction }), before);
  // Finite flow time keeps a measurable fraction of source detail.
  assert.ok(Math.abs(flow.flow(1, { attraction })[2] - cube[2]) > .01);
});

test('planar and thin targets remain finite and preserve the source centroid and orientation', () => {
  const source = rigidX90(cube.map((value, i) => value * [1.7, .8, 2.3][i % 3]));
  for (const thickness of [0, 1e-8, 1e-3]) {
    const target = cube.map((value, i) => i % 3 === 2 ? thickness * value : value);
    const flow = new ShapeFlow(source, target);
    const result = flow.flow(1);
    const centroid = [0, 1, 2].map(axis => result.reduce((sum, value, i) => i % 3 === axis ? sum + value / 8 : sum, 0));
    near(centroid, [4, -3, 5]);
    assert.ok(Math.abs(result[1] + 3) < .03);
    assert.ok(Math.abs(result[2] - 5) > .9);
  }
  const pointTarget = cube.map((_, i) => [2, -3, .75][i % 3]);
  assert.deepEqual(new ShapeFlow(source, pointTarget).flow(1), source);
});

test('flow is equivariant under uniform world scaling and rejects invalid pose data and settings', () => {
  const source = cube.map((value, i) => value * [1.5, .7, 1.3][i % 3] + [4, -1, 7][i % 3]);
  const amount = .23;
  const expected = new ShapeFlow(source, cube).flow(amount);
  for (const factor of [1e-200, 1e200]) {
    const flow = new ShapeFlow(source.map(value => value * factor), cube.map(value => value * factor));
    near(flow.flow(amount).map(value => value / factor), expected);
  }
  const transformedTarget = rigidX90(cube).map((value, i) => value + [1e13, -1e13, 1e13][i % 3]);
  near(new ShapeFlow(source, transformedTarget).flow(amount), expected);
  assert.throws(() => new ShapeFlow(source, new Float64Array(5)), /matching finite XYZ/);
  const flow = new ShapeFlow(source, cube);
  assert.throws(() => flow.flow(NaN), /amount must be finite/);
  assert.throws(() => flow.flow(.5, { attraction: 11 }), /attraction must be between 0 and 10/);
});
