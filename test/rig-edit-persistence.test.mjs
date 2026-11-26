import assert from 'node:assert/strict';
import test from 'node:test';
import { boxCage, boxCageFaces, CageDeformer, insertCageVertex } from '../src/algorithms/cage-deformation.ts';
import { probeDeformation } from '../src/algorithms/rig-deformation.ts';
import { importObj, persistProject, point, restoreProject } from '../src/project.ts';

const bind = Float64Array.of(-.4, -.5, -.3, .6, -.5, -.3, -.4, .5, -.3, -.4, -.5, .7);
const indices = Uint32Array.of(0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3);
const zero = [0, 0, 0];

function mockStorage(t) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, String(value)),
    },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  });
  return values;
}

function makeProject(id, poses) {
  return {
    mesh: {
      id, name: 'Tetrahedron', description: 'Persistence fixture',
      positions: bind.map(value => value + 2), indices,
      colors: new Float32Array(bind.length),
      handles: [], poses: [], sourceSpace: { center: zero, extent: 1 },
    },
    poses,
    selected: poses.at(-1).id,
    drafts: new Map(),
  };
}

function near(actual, expected, tolerance = 1e-12) {
  assert.equal(actual.length, expected.length);
  assert.ok(actual.every(Number.isFinite));
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) < tolerance, `coordinate ${i}: ${actual[i]} vs ${expected[i]}`);
  }
}

function affineOffset([x, y, z]) {
  return [.25 * y + .025, -.10 * x + .06 * z, .21 * z + .17];
}

function expectedAffine(rest) {
  return rest.map((value, i) => value + affineOffset(point(rest, Math.floor(i / 3)))[i % 3]);
}

test('a colored imported mesh and its saved Laplacian probe remain usable after a reload', t => {
  mockStorage(t);
  const mesh = importObj([
    'v 0 0 0 255 0 0', 'v 1 0 0 0 255 0', 'v 0 1 0 0 0 255', 'f 1 2 3',
  ].join('\n'), 'rgb.obj');
  const pose = {
    id: 'painted', name: 'Painted', handles: [{ name: 'Tip', index: 0 }], offsets: [zero],
    positions: mesh.positions,
    rig: { method: 'probe', weightMode: 'laplacian', rest: mesh.positions, rotations: [zero], radius: .4, strength: 1 },
  };
  assert.ok(persistProject({ mesh, poses: [pose], selected: pose.id, drafts: new Map() }));
  const saved = restoreProject(mesh.id);
  assert.deepEqual(saved.mesh.colors, Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1));
  assert.equal(saved.poses[0].rig.weightMode, 'laplacian');
});

function cagePose(corners, offsets, faces) {
  return {
    id: 'cage', name: 'Cage',
    handles: corners.map((anchor, i) => ({ index: -i - 1, name: `Corner ${i + 1}`, anchor })),
    offsets,
    positions: expectedAffine(bind),
    rig: {
      method: 'cage', rest: bind.slice(), rotations: corners.map(() => zero), radius: 1, strength: 1,
      ...(faces && { cageFaces: faces }),
    },
  };
}

function applyCage(pose, offsets = pose.offsets) {
  return new CageDeformer(pose.rig.rest, pose.handles.map(handle => handle.anchor), pose.rig.cageFaces).deform(offsets);
}

function applyProbe(pose) {
  const { rest, radius, strength, rotations, scales } = pose.rig;
  return probeDeformation(rest, pose.handles.map((handle, i) => ({
    anchor: handle.anchor ?? point(rest, handle.index),
    offset: pose.offsets[i], rotation: rotations[i], scale: scales?.[i],
  })), radius, strength);
}

function probePose(scales) {
  const pose = {
    id: 'probe', name: 'Probe', positions: bind.slice(),
    handles: [{ index: 0, name: 'Surface probe' }, { index: -1, anchor: [.1, .1, .12], name: 'Interior probe' }],
    offsets: [[.12, -.04, .02], [.04, -.05, .10]],
    rig: {
      method: 'probe', rest: bind.slice(), rotations: [[0, 20, 0], [0, 0, 55]], radius: 1.5, strength: .75,
      ...(scales && { scales }),
    },
  };
  return { ...pose, positions: applyProbe(pose) };
}

test('refined cage points, connected faces and inherited offsets survive a local storage roundtrip', t => {
  mockStorage(t);
  const corners = [...boxCage(bind)];
  const offsets = corners.map(affineOffset);
  let faces = boxCageFaces;
  for (const [faceIndex, weights] of [[0, [.2, .3, .5]], [1, [0, .25, .75]]]) {
    const added = insertCageVertex(corners, faces, faceIndex, weights);
    assert.ok(added);
    const inherited = zero.map((_, axis) => added.parents.reduce((sum, parent, corner) =>
      sum + added.weights[corner] * offsets[parent][axis], 0));
    near(inherited, affineOffset(added.anchor));
    corners.push(added.anchor);
    offsets.push(inherited);
    faces = added.triangles;
  }
  assert.equal(corners.length, 10);
  assert.equal(faces.length, 16);
  const pose = cagePose(corners, offsets, faces);
  const project = makeProject('imported-refined-cage', [pose]);
  assert.ok(persistProject(project));

  const restored = restoreProject(project.mesh.id);
  assert.equal(restored.selected, pose.id);
  const [saved] = restored.poses;
  assert.deepEqual(saved, pose);
  near(applyCage(saved), expectedAffine(bind));

  const moved = saved.offsets.map((offset, i) => i === 9 ? [offset[0], offset[1] + .4, offset[2]] : offset);
  const deformed = applyCage(saved, moved);
  assert.ok(deformed.every(Number.isFinite));
  assert.ok(deformed.some((value, i) => Math.abs(value - saved.positions[i]) > 1e-5));
});

test('Probe scales restore with their specific controls and affect later deformation', t => {
  mockStorage(t);
  const pose = probePose([[2, .6, 1.25], [.7, 2.2, .85]]);
  const project = makeProject('imported-scaled-probe', [pose]);
  assert.ok(persistProject(project));
  const [saved] = restoreProject(project.mesh.id).poses;
  assert.deepEqual(saved, pose);
  assert.deepEqual(applyProbe(saved), pose.positions);
  const changed = { ...saved, rig: { ...saved.rig, scales: [[1, 1, 1], saved.rig.scales[1]] } };
  assert.notDeepEqual(applyProbe(changed), pose.positions);
});

test('legacy 8-corner Cage and unscaled Probe saves still restore and deform', t => {
  const storage = mockStorage(t);
  const corners = boxCage(bind);
  const cage = cagePose(corners, corners.map(affineOffset));
  const probe = probePose();
  const project = makeProject('imported-legacy-rigs', [cage, probe]);
  storage.set(`pose-studio/v1/${project.mesh.id}`, JSON.stringify({
    selected: project.selected,
    mesh: { ...project.mesh, positions: [...project.mesh.positions], indices: [...indices] },
    poses: [cage, probe].map(pose => ({
      ...pose, positions: [...pose.positions], rig: { ...pose.rig, rest: [...pose.rig.rest] },
    })),
  }));
  const restored = restoreProject(project.mesh.id);
  assert.equal(restored.selected, probe.id);
  const [savedCage, savedProbe] = restored.poses;
  assert.equal(savedCage.handles.length, 8);
  assert.equal(savedCage.rig.cageFaces, undefined);
  assert.equal(savedProbe.rig.scales, undefined);
  near(applyCage(savedCage), expectedAffine(bind));
  assert.deepEqual(applyProbe(savedProbe), probe.positions);
  const unit = { ...savedProbe, rig: { ...savedProbe.rig, scales: [[1, 1, 1], [1, 1, 1]] } };
  assert.deepEqual(applyProbe(savedProbe), applyProbe(unit));
});
