import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PoseInterpolator } from '../src/algorithms/interpolation.ts';
import { demos, legacyDemo } from '../src/demos.ts';
import { persistProject, point, restoreLegacySamples, restoreProject } from '../src/project.ts';
import { halfTurn, linearReference } from '../src/study.ts';

const rest = Float64Array.of(6, 3, -8, 10, 3, -8, 6, 7, -8, 6, 3, -4);
const triangles = Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3);

function distance(positions, from, to) {
  const a = point(positions, from);
  const b = point(positions, to);
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

test('the half-turn keeps rigid lengths while its vertex-linear midpoint collapses to the centroid axis', () => {
  const turned = halfTurn(rest);
  assert.deepEqual(turned, Float64Array.of(8, 3, -6, 4, 3, -6, 8, 7, -6, 8, 3, -10));
  assert.deepEqual(halfTurn(turned), rest);
  const linearMidpoint = linearReference([rest, turned], [5, 5]);
  assert.deepEqual(linearMidpoint, Float64Array.of(7, 3, -7, 7, 3, -7, 7, 7, -7, 7, 3, -7));
  assert.equal(distance(linearMidpoint, 0, 1), 0);

  const interpolator = new PoseInterpolator(triangles, rest.length / 3);
  const shapeMidpoint = interpolator.interpolate(rest, turned, .5, 'shape');
  for (let a = 0; a < 4; a++) {
    for (let b = a + 1; b < 4; b++) {
      const initial = distance(rest, a, b);
      assert.equal(distance(turned, a, b), initial);
      assert.ok(Math.abs(distance(shapeMidpoint, a, b) - initial) < 1e-9);
    }
  }
});

test('the N-way linear reference normalizes the weights across all poses', () => {
  const turned = halfTurn(rest);
  const shifted = rest.map((value, index) => value + [4, -2, 8][index % 3]);
  const expected = rest.map((value, index) => (2 * value + turned[index] + 5 * shifted[index]) / 8);
  assert.deepEqual(linearReference([rest, turned, shifted], [2, 1, 5]), expected);
  assert.deepEqual(linearReference([shifted, rest, turned], [50, 20, 10]), expected);
  assert.deepEqual(linearReference([rest, turned, shifted], [0, 5, 0]), turned);
});

test('legacy and connected Penguin poses reopen and save independently', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = {
    getItem(key) { return this[key] ?? null; },
    setItem(key, value) { this[key] = value; },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  });

  const original = legacyDemo('penguin');
  const connected = demos.find(demo => demo.id === 'penguin').build();
  assert.notEqual(original.positions.length, connected.positions.length);
  const oldPose = {
    id: 'old-pose', name: 'Old pose', handles: original.handles, offsets: original.poses[0].offsets,
    positions: Array.from(original.positions),
  };
  const oldKey = 'pose-studio/v1/penguin';
  const oldData = JSON.stringify({ poses: [oldPose], selected: oldPose.id });
  storage.setItem(oldKey, oldData);
  assert.equal(restoreProject(connected.id, connected), null);

  const [legacy] = restoreLegacySamples(legacyDemo);
  assert.equal(legacy.mesh.id, 'legacy-penguin');
  assert.deepEqual(legacy.mesh.indices, original.indices);
  assert.equal(legacy.selected, oldPose.id);
  assert.deepEqual(legacy.poses[0].positions, original.positions);

  const newPose = {
    id: 'connected-pose', name: 'Connected pose', handles: connected.handles, offsets: connected.poses[0].offsets,
    positions: connected.positions.slice(),
    rig: {
      method: 'dq', rest: connected.positions, rotations: connected.handles.map(() => [0, 0, 0]),
      radius: .5, strength: 1,
    },
  };
  assert.ok(persistProject({ mesh: connected, poses: [newPose], selected: newPose.id, drafts: new Map() }));
  assert.equal(storage.getItem(oldKey), oldData);
  const reopened = restoreProject(connected.id, connected);
  assert.equal(reopened.selected, newPose.id);
  assert.deepEqual(reopened.poses, [newPose]);

  legacy.poses[0].name = 'Updated legacy pose';
  assert.ok(persistProject(legacy));
  assert.equal(restoreLegacySamples(legacyDemo)[0].poses[0].name, 'Updated legacy pose');
  assert.deepEqual(restoreProject(connected.id, connected).poses, [newPose]);
});
