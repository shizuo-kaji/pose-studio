import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SurfaceWeights } from '../src/algorithms/surface-weights.ts';
import { dualQuaternionSkinning, probeDeformation } from '../src/algorithms/rig-deformation.ts';
import { PoissonMlsDeformer } from '../src/algorithms/poisson-mls.ts';

const zero = [0, 0, 0];
const point = (positions, index) => Array.from(positions.subarray(3 * index, 3 * index + 3));
const near = (a, b, epsilon = 1e-8) => assert.ok(Math.abs(a - b) < epsilon, `${a} != ${b}`);

function foldedRibbon() {
  const positions = [];
  const faces = [];
  const columns = Array.from({ length: 9 }, (_, i) => [i, 0])
    .concat(Array.from({ length: 9 }, (_, i) => [8 - i, .02]));
  for (const [i, [x, z]] of columns.entries()) {
    positions.push(x, 0, z, x, 1, z);
    const p = 2 * i;
    if (i > 0) faces.push(p - 2, p, p + 1, p - 2, p + 1, p - 1);
  }
  const opposite = positions.length / 3 - 2;
  // This detached triangle has a corner exactly coincident with the moving seed.
  const island = positions.length / 3;
  positions.push(0, 0, 0, 1, -.15, 0, 0, -1, 0);
  faces.push(island, island + 1, island + 2);
  return { rest: Float64Array.from(positions), faces: Uint32Array.from(faces), opposite, island };
}

test('screened weights respect the indexed surface, decay along folds, and spread farther with radius', () => {
  const { rest, faces, opposite, island } = foldedRibbon();
  const solver = new SurfaceWeights(rest, faces);
  const control = { anchor: zero, vertex: 0 };
  const small = solver.forControls([control], .7).fields[0];
  const large = solver.forControls([control], 2).fields[0];
  assert.equal(small[0], 1);
  assert.ok(small[2] > .05);
  assert.ok(small[opposite] < .001 * small[2]);
  assert.ok(large[2] > small[2]);
  assert.ok(large[opposite] > small[opposite]);
  assert.ok(large.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
  assert.deepEqual(large.subarray(island), new Float64Array(3));
});

test('surface weights cache bind seeds across poses, including reordered controls and coincident geometry', () => {
  const { rest, faces, island } = foldedRibbon();
  const solver = new SurfaceWeights(rest, faces);
  const a = { anchor: zero, vertex: 0, offset: zero };
  const b = { anchor: zero, vertex: island, offset: zero };
  const first = solver.forControls([a, b], .7);
  const edited = solver.forControls([b, { ...a, offset: [1, 2, 3] }], .7);
  assert.equal(first.fields[0], edited.fields[1]);
  assert.equal(first.fields[1], edited.fields[0]);
  assert.equal(first.fields[0][0], 1);
  assert.equal(first.fields[0][island], 0);
  assert.equal(first.fields[1][0], 0);
  assert.equal(first.fields[1][island], 1);
  assert.deepEqual(solver.forControls([{ anchor: zero }], .7).vertices, [0]);
  const repeat = solver.forControls([a, a, b], .7);
  assert.equal(repeat.fields[0], repeat.fields[1]);
  assert.equal(repeat.fields[0][0], .5);
  assert.ok(repeat.fields[0].every((value, i) => 2 * value + repeat.fields[2][i] <= 1 + 1e-14));
});

test('DQ and Probe move their bind seed exactly while leaving disjoint and folded-over regions stable', () => {
  const { rest, faces, island, opposite } = foldedRibbon();
  const solver = new SurfaceWeights(rest, faces);
  const radius = .7;
  const control = { anchor: zero, vertex: 0, offset: [.25, -.5, 1], rotation: zero };
  const influence = solver.forControls([control], radius);
  const dq = dualQuaternionSkinning(rest, [control], radius, influence);
  const probe = probeDeformation(rest, [control], radius, 1, influence);
  for (const points of [dq, probe]) {
    assert.deepEqual(point(points, 0), control.offset);
    assert.deepEqual(points.subarray(3 * island), rest.subarray(3 * island));
    assert.ok(Math.abs(points[3 * opposite + 2] - rest[3 * opposite + 2]) < 1e-3);
    near(points[3 * 2 + 2], influence.fields[0][2]);
  }
  const rotation = { ...control, offset: zero, rotation: [0, 0, 90], scale: [2, 1, 1] };
  const rotated = probeDeformation(rest, [rotation], radius, 1, influence);
  const w = influence.fields[0][2];
  near(rotated[6], 2 ** w * Math.cos(w * Math.PI / 2));
  near(rotated[7], 2 ** w * Math.sin(w * Math.PI / 2));
  assert.deepEqual(dualQuaternionSkinning(rest, [{ ...control, offset: zero }], radius, influence), rest);
  assert.deepEqual(probeDeformation(rest, [rotation], radius, 0, influence), rest);
});

test('Poisson hard anchors use only the chosen bind vertex, even at coincident seams', () => {
  const { rest, faces, island } = foldedRibbon();
  const weights = new SurfaceWeights(rest, faces);
  const poisson = new PoissonMlsDeformer(rest, faces);
  const radius = .7;
  const control = { anchor: zero, vertex: island, offset: [0, 0, .75], rotation: [90, 0, 0] };
  const influence = weights.forControls([control], radius);
  const result = poisson.deform([control], radius, 1, 120, influence);
  assert.deepEqual(result.subarray(0, 3 * island), rest.subarray(0, 3 * island));
  assert.deepEqual(point(result, island), control.offset);
  assert.ok(Math.abs(result[3 * island + 4] - rest[3 * island + 4]) > 1e-4);
  assert.deepEqual(poisson.deform([{ ...control, offset: zero, rotation: zero }], radius, 1, 120, influence), rest);
  const euclidean = poisson.deform([control], radius, 1);
  assert.deepEqual(point(euclidean, island), control.offset);
  assert.notDeepEqual(point(euclidean, 0), control.offset);
});
