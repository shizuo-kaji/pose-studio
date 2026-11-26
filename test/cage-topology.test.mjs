import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxCageFaces, CageDeformer, insertCageVertex, validCageTopology } from '../src/algorithms/cage-deformation.ts';

const corners = Array.from({ length: 8 }, (_, i) => [i & 1, (i >> 1) & 1, i >> 2]);
const offsets = Array.from({ length: 8 }, (_, i) => [.3 * Math.sin(i * 1.3), .15 * Math.cos(i * 1.8), .3 * Math.sin(i * 3.4)]);
const rest = Float64Array.of(0, 0, 0, 1, 1, 1, .3, .5, .1, .2, .7, .2, .25, 0, .2, .5, 0, 0, .1, .1, .9);

function refine(points, triangles, motion, face, coordinates) {
  const insertion = insertCageVertex(points, triangles, face, coordinates);
  assert.ok(insertion);
  const inherited = [0, 1, 2].map((axis) => insertion.parents.reduce(
    (sum, i, j) => sum + insertion.weights[j] * motion[i][axis], 0,
  ));
  return { ...insertion, corners: [...points, insertion.anchor], offsets: [...motion, inherited] };
}

function near(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) assert.ok(Math.abs(actual[i] - expected[i]) < 1e-12, `coordinate ${i} changed during insertion`);
}

test('refining a cage face preserves its non-affine deformation and adds a movable control', () => {
  const before = new CageDeformer(rest, corners).deform(offsets);
  const refined = refine(corners, boxCageFaces, offsets, 4, [.3, .45, .25]);
  assert.equal(refined.index, 8);
  assert.deepEqual(refined.anchor, [.7, 0, .25]);
  assert.equal(refined.triangles.length, 14);
  assert.equal(refined.triangles.filter((face) => face.includes(8)).length, 3);
  assert.ok(validCageTopology(9, refined.triangles));

  const kernel = new CageDeformer(rest, refined.corners, refined.triangles);
  near(kernel.deform(refined.offsets), before);
  const moved = [...refined.offsets.slice(0, -1), [refined.offsets[8][0], refined.offsets[8][1] - .4, refined.offsets[8][2]]];
  const after = kernel.deform(moved);
  near(after.subarray(0, 6), before.subarray(0, 6));
  assert.ok(after[7] < before[7] - .002);
  assert.ok(after[13] < before[13] - .03);
});

test('a near-edge pick splits both incident faces at one shared cage vertex', () => {
  const refined = refine(corners, boxCageFaces, offsets, 4, [.52, .47, .01]);
  assert.equal(refined.anchor[2], 0);
  assert.equal(refined.weights[2], 0);
  assert.equal(refined.triangles.filter((face) => face.includes(8)).length, 4);
  assert.ok(!refined.triangles.some((face) => face.includes(0) && face.includes(1)));
  assert.ok(validCageTopology(9, refined.triangles));

  const before = new CageDeformer(rest, corners).deform(offsets);
  near(new CageDeformer(rest, refined.corners, refined.triangles).deform(refined.offsets), before);
  const face = refined.triangles.findIndex((triangle) => triangle.includes(8));
  const weights = refined.triangles[face].map((vertex) => vertex === 8 ? .992 : .004);
  assert.equal(insertCageVertex(refined.corners, refined.triangles, face, weights), undefined);

  const again = refine(refined.corners, refined.triangles, refined.offsets, face, [.33, .33, .34]);
  assert.ok(validCageTopology(10, again.triangles));
  near(new CageDeformer(rest, again.corners, again.triangles).deform(again.offsets), before);
});

test('a cage rejects open, inconsistently oriented, or unreferenced topology', () => {
  assert.throws(() => new CageDeformer(rest, corners, boxCageFaces.slice(1)), /oriented, closed cage/);
  const [[a, b, c], ...faces] = boxCageFaces;
  assert.equal(validCageTopology(8, [[a, c, b], ...faces]), false);
  assert.equal(validCageTopology(9, boxCageFaces), false);
});
