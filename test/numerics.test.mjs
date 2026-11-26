import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SurfaceDeformer } from '../src/algorithms/deformation.ts';
import { PoseInterpolator } from '../src/algorithms/interpolation.ts';
import { demos } from '../src/demos.ts';
import { exportObj, importObj, point, toConstraints } from '../src/project.ts';

const tetrahedron = new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]);
const faces = new Uint32Array([0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3]);

function centroid(positions) {
  const c = [0, 0, 0];
  for (const [index, value] of positions.entries()) c[index % 3] += value;
  return c.map(value => value / (positions.length / 3));
}

function distance(positions, a, b) {
  return Math.hypot(...point(positions, a).map((value, axis) => value - positions[b * 3 + axis]));
}

test('shape interpolation preserves translation, 180° rigid rotation and exact endpoints', () => {
  const interpolator = new PoseInterpolator(faces, 4);
  const translated = tetrahedron.map((value, index) => value + [1, 2, 3][index % 3]);
  const moved = interpolator.interpolate(tetrahedron, translated, .5);
  assert.ok(moved.every((value, index) => Math.abs(value - (tetrahedron[index] + [.5, 1, 1.5][index % 3])) < 1e-10));

  const rotated = tetrahedron.map((value, index) => {
    const axis = index % 3;
    return (axis === 1 ? value : -value) + [1, 2, 3][axis];
  });
  const middle = interpolator.interpolate(tetrahedron, rotated, .5, 'shape');
  assert.deepEqual(interpolator.interpolate(tetrahedron, rotated, 0), tetrahedron);
  assert.deepEqual(interpolator.interpolate(tetrahedron, rotated, 1), rotated);
  for (let a = 0; a < 4; a++) {
    for (let b = a + 1; b < 4; b++) {
      assert.ok(Math.abs(distance(middle, a, b) - distance(tetrahedron, a, b)) < 1e-9);
    }
  }
  const start = centroid(tetrahedron);
  const end = centroid(rotated);
  assert.ok(centroid(middle).every((value, axis) => Math.abs(value - (start[axis] + end[axis]) / 2) < 1e-10));
  assert.ok(distance(interpolator.interpolate(tetrahedron, rotated, .5, 'linear'), 0, 1) < 1e-10);
});

for (const demo of demos) {
  test(`${demo.name} poses can be deformed and then interpolated`, () => {
    const mesh = demo.build();
    const deformer = new SurfaceDeformer(mesh.positions, mesh.indices);
    const poses = mesh.poses.slice(1).map(pose => {
      const constraints = toConstraints(mesh.positions, mesh.handles, pose.offsets);
      const edited = deformer.solve(constraints, { iterations: 12 });
      for (const { index, position } of constraints) assert.deepEqual(point(edited, index), position);
      assert.ok(edited.every(Number.isFinite));
      const fixed = new Set(constraints.map(constraint => constraint.index));
      assert.ok(edited.some((value, index) => !fixed.has(Math.floor(index / 3)) && Math.abs(value - mesh.positions[index]) > 1e-4));
      return edited;
    });
    const interpolator = new PoseInterpolator(mesh.indices, mesh.positions.length / 3);
    const middle = interpolator.interpolate(poses[0], poses[1], .5);
    assert.ok(middle.every(Number.isFinite));
    assert.deepEqual(interpolator.interpolate(poses[0], poses[1], 0), poses[0]);
    assert.deepEqual(interpolator.interpolate(poses[0], poses[1], 1), poses[1]);
    assert.ok(middle.some((value, index) => Math.abs(value - poses[0][index]) > 1e-4));
  });
}

test('triangle OBJ import preserves indexing and original coordinates on export', () => {
  const source = 'v 10 15 -4\nv 14 15 -4\nv 10 19 -4\nf -3 -2 -1\n';
  const first = importObj(source, 'triangle.obj');
  const second = importObj(source, 'triangle.obj');
  assert.notEqual(first.id, second.id);
  assert.deepEqual([...first.indices], [0, 1, 2]);
  assert.match(exportObj(first, first.positions), /v 10 15 -4\nv 14 15 -4\nv 10 19 -4\nf 1 2 3/);
  assert.throws(() => importObj(source.replace('f -3 -2 -1', 'f 1 2 3 1'), 'quad.obj'), /Triangulate/);
});
