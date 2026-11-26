import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boxCage, CageDeformer } from '../src/algorithms/cage-deformation.ts';
import { SphereCollisionDeformer } from '../src/algorithms/collision.ts';
import { PoissonMlsDeformer } from '../src/algorithms/poisson-mls.ts';
import { PoseBlender } from '../src/algorithms/pose-blending.ts';
import { dualQuaternionSkinning, probeDeformation } from '../src/algorithms/rig-deformation.ts';
import { persistProject, restoreImports } from '../src/project.ts';

const zero = [0, 0, 0];
const tetrahedron = Float64Array.of(0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3);
const tetrahedronFaces = Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3);

function point(positions, index) {
  return [...positions.subarray(3 * index, 3 * index + 3)];
}

function near(actual, expected, tolerance = 1e-9) {
  assert.equal(actual.length, expected.length);
  for (const [i, value] of actual.entries()) {
    assert.ok(Math.abs(value - expected[i]) <= tolerance, `coordinate ${i}: ${value} != ${expected[i]}`);
  }
}

test('dual quaternion skinning applies a rigid half-turn about an offset pivot', () => {
  const anchor = [2, 3, 4];
  const offset = [.25, -.5, 1];
  const rest = Float64Array.of(2, 3, 4, 3, 3, 4, 2, 5, 4, 2, 3, 7);
  const joint = { anchor, offset, rotation: [0, 0, 180] };
  const expected = [2.25, 2.5, 5, 1.25, 2.5, 5, 2.25, .5, 5, 2.25, 2.5, 8];
  near(dualQuaternionSkinning(rest, [joint], .25), expected);
  near(dualQuaternionSkinning(rest, [joint, { ...joint, rotation: [0, 0, -180] }], .25), expected);
});

test('probe falloff vanishes at and beyond its radius', () => {
  const rest = Float64Array.of(0, 0, 0, .5, 0, 0, 1, 0, 0, 3, 0, 0);
  const probe = { anchor: zero, offset: [0, 2, 0], rotation: zero };
  const result = probeDeformation(rest, [probe], 1, .5);
  near(point(result, 0), [0, 1, 0]);
  near(point(result, 1), [.5, .5, 0]);
  assert.deepEqual(result.subarray(6), rest.subarray(6));
});

test('sphere collision removes vertex penetrations and leaves a disjoint mesh unchanged', () => {
  const rest = Float64Array.of(0, 0, 0, .3, .1, 0, 2, 0, 0, 0, 2, 0);
  const topology = Uint32Array.of(0, 1, 3, 1, 2, 3);
  const collision = new SphereCollisionDeformer(rest, topology);
  const result = collision.deform(zero, 1, 1);
  for (let i = 0; i < 4; i++) assert.ok(Math.hypot(...point(result, i)) >= 1);
  assert.deepEqual(collision.deform([10, 10, 10], 1, 1), rest);
});

test('cage MVC reproduces affine fields and has linear triangle boundary coordinates', () => {
  const cage = Array.from({ length: 8 }, (_, i) => [i & 1, (i >> 1) & 1, i >> 2]);
  const rest = Float64Array.of(0, 0, 0, .5, 0, 0, .25, .75, 0, .5, .35, .4, 1, 1, 1);
  const kernel = new CageDeformer(rest, cage);
  const boundary = kernel.deform([[0, 0, 4], ...Array(7).fill(zero)]);
  near(point(boundary, 0), [0, 0, 4]);
  near(point(boundary, 1), [.5, 0, 2]);
  near(point(boundary, 2), [.25, .75, 1]);
  near(point(boundary, 4), [1, 1, 1]);

  const affine = ([x, y, z]) => [1 + .3 * y, -.2 * x + .2 * z, .2 + x - .4 * y];
  const expected = rest.map((value, i) => value + affine(point(rest, Math.floor(i / 3)))[i % 3]);
  near(kernel.deform(cage.map(affine)), expected);
  near(new CageDeformer(rest).deform(boxCage(rest).map(affine)), expected);
});

test('Poisson MLS handles coplanar controls and respects the selected influence radius', () => {
  const rest = Float64Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, .5, .5, 0);
  const topology = Uint32Array.of(0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4);
  const solver = new PoissonMlsDeformer(rest, topology);
  const offsets = [[0, 0, 2], [0, 0, .25], [0, 0, .4], [0, 0, .15]];
  const controls = offsets.map((offset, i) => ({ anchor: point(rest, i), offset, rotation: zero, pinned: i === 0 }));
  const result = solver.deform(controls, .75, 1);
  assert.ok(result.every(Number.isFinite));
  assert.deepEqual(point(result, 0), point(rest, 0));
  assert.deepEqual(point(result, 2), [1, 1, .4]);
  assert.ok(result[14] > .03);
  assert.deepEqual(solver.deform([], .1, 1), rest);

  const shift = [.25, -.5, 1];
  const translated = controls.map(({ anchor }) => ({ anchor, offset: shift, rotation: zero }));
  near(solver.deform(translated, 1000, 1), rest.map((value, i) => value + shift[i % 3]));

  const disconnected = Float64Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 10, 0, 0, 11, 0, 0, 10, 1, 0);
  const local = new PoissonMlsDeformer(disconnected, Uint32Array.of(0, 1, 2, 3, 4, 5));
  const single = { anchor: zero, offset: [.3, 0, 0], rotation: zero };
  const pure = local.deform([single], .25, 1);
  const nearlyPure = local.deform([{ ...single, rotation: [0, 0, .0001] }], .25, 1);
  assert.deepEqual(pure.subarray(9), disconnected.subarray(9));
  assert.deepEqual(nearlyPure.subarray(9), disconnected.subarray(9));
  near(pure, nearlyPure, 1e-5);
});

test('N-way blending is invariant to pose permutation and reproduces one-hot targets', () => {
  const blender = new PoseBlender(tetrahedron, tetrahedronFaces);
  const b = tetrahedron.map((value, i) => value * 1.2 + (i % 3 === 0 ? 2 : 0));
  const c = tetrahedron.map((value, i) => .75 * value - (i % 3 === 2 ? .5 : 0));
  const mix = blender.nway([tetrahedron, b, c], [.2, .6, .2]);
  assert.ok(mix.every(Number.isFinite));
  assert.notDeepEqual(mix, b);
  assert.deepEqual(blender.nway([c, tetrahedron, b], [.2, .2, .6]), mix);
  assert.deepEqual(blender.nway([tetrahedron, b, c], [0, 0, 1]), c);
});

test('shape matching keeps exact endpoints and rigid edge lengths through a half-turn', () => {
  const blender = new PoseBlender(tetrahedron, tetrahedronFaces);
  const target = tetrahedron.map((value, i) => (i % 3 === 1 ? value : -value) + [2, 1, -3][i % 3]);
  assert.deepEqual(blender.shapeMatching(tetrahedron, target, 0), tetrahedron);
  assert.deepEqual(blender.shapeMatching(tetrahedron, target, 1), target);
  const middle = blender.shapeMatching(tetrahedron, target, .5);
  for (let a = 0; a < 4; a++) {
    for (let b = a + 1; b < 4; b++) {
      const length = (mesh) => Math.hypot(...point(mesh, a).map((value, axis) => value - mesh[3 * b + axis]));
      near([length(middle)], [length(tetrahedron)]);
    }
  }
});

test('saved advanced poses can reopen with their bind shape and controls', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const entries = {
    getItem(key) { return this[key] ?? null; },
    setItem(key, value) { this[key] = value; },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: entries, configurable: true });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  });

  const pose = {
    id: 'test',
    name: 'Cage pose',
    positions: tetrahedron.slice(),
    handles: [{ name: 'Corner', index: -1, anchor: [0, 1, 0] }],
    offsets: [[.1, .2, .3]],
    rig: { method: 'cage', rest: tetrahedron.slice(), rotations: [[0, 0, 0]], radius: 1, strength: 1 },
  };
  const project = {
    mesh: { id: 'imported', name: 'Imported mesh', positions: tetrahedron, indices: tetrahedronFaces,
      sourceSpace: { center: [0, 0, 0], extent: 1 } },
    poses: [pose],
    selected: pose.id,
  };
  assert.ok(persistProject(project));
  const [restored] = restoreImports();
  assert.equal(restored.mesh.id, 'imported');
  assert.deepEqual(restored.poses[0], pose);
});
