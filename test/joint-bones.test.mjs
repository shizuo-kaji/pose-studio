import assert from 'node:assert/strict';
import test from 'node:test';
import { jointBones } from '../src/algorithms/joint-bones.ts';
import { demos, legacyDemo } from '../src/demos.ts';

function names(bones, handles) {
  return bones.map(([a, b]) => [handles[a].name, handles[b].name].sort().join(' / ')).sort();
}

function expected(pairs) {
  return pairs.map(pair => pair.toSorted().join(' / ')).sort();
}

test('bundled and legacy rigs show their anatomical joint trees', () => {
  const authored = {
    penguin: [['Belly', 'Head'], ['Belly', 'Left flipper'], ['Belly', 'Right flipper'], ['Belly', 'Feet']],
    spiral: [['Base', 'Lower bend'], ['Lower bend', 'Upper bend'], ['Upper bend', 'Tip']],
    sprout: [['Pot', 'Left fork'], ['Left fork', 'Right fork'], ['Right fork', 'Stem'],
      ['Left fork', 'Left leaf'], ['Right fork', 'Right leaf']],
  };
  for (const demo of demos) {
    const mesh = demo.build();
    const handles = mesh.handles.map(({ index, name }) => ({ index, name }));
    const result = jointBones(mesh.id, mesh.positions, mesh.indices, handles);
    assert.deepEqual(result.map(([from, to]) => [handles[from].name, handles[to].name]), authored[mesh.id]);
    const legacy = legacyDemo(mesh.id);
    if (legacy) {
      const old = jointBones(`legacy-${mesh.id}`, legacy.positions, legacy.indices, legacy.handles);
      assert.deepEqual(old.map(([from, to]) => [legacy.handles[from].name, legacy.handles[to].name]), authored[mesh.id]);
    }
  }
});

test('a removed authored joint reconnects its surviving branches even on legacy mesh islands', () => {
  const mesh = legacyDemo('penguin');
  const handles = mesh.handles.filter(handle => handle.name !== 'Belly');
  const bones = jointBones('legacy-penguin', mesh.positions, mesh.indices, handles);
  assert.equal(bones.length, handles.length - 1);
  assert.equal(new Set(bones.flat()).size, handles.length);
  const restored = JSON.parse(JSON.stringify(handles.toReversed()));
  const after = jointBones('legacy-penguin', mesh.positions.slice(), mesh.indices.slice(), restored);
  assert.deepEqual(names(after, restored), names(bones, handles));
});

function foldedRibbon() {
  const spine = [[0, 0], [0, 1], [0, 2], [.1, 2], [.1, 1], [.1, 0]];
  const rest = Float64Array.from(spine.flatMap(([x, y]) => [x, y, 0, x, y, .05]));
  const indices = Uint32Array.from(spine.slice(1).flatMap((_, strip) => {
    const a = 2 * strip;
    return [a, a + 2, a + 1, a + 1, a + 2, a + 3];
  }));
  return { rest, indices };
}

test('imported joints follow bind-surface connections as handles are added or removed', () => {
  const { rest, indices } = foldedRibbon();
  // The two tips are only 0.1 apart in space but almost the whole mesh length apart along the surface.
  const a = { index: 0, name: 'First tip' }, b = { index: 4, name: 'Turn' }, c = { index: 10, name: 'Second tip' };
  const handles = [a, b, c];
  const bones = jointBones('imported-ribbon', rest, indices, handles);
  assert.deepEqual(names(bones, handles), expected([['First tip', 'Turn'], ['Turn', 'Second tip']]));
  assert.strictEqual(jointBones('imported-ribbon', rest, indices, handles), bones);

  const changed = [c, { index: 2, name: 'New joint' }, b, a];
  const next = jointBones('imported-ribbon', rest, indices, changed);
  assert.deepEqual(names(next, changed), expected([['First tip', 'New joint'], ['New joint', 'Turn'], ['Turn', 'Second tip']]));
  const remaining = changed.filter(handle => handle !== b);
  const after = jointBones('imported-ribbon', rest, indices, remaining);
  assert.deepEqual(names(after, remaining), expected([['First tip', 'New joint'], ['New joint', 'Second tip']]));
});

test('imported bone guides keep separate mesh islands and isolated joints separate', () => {
  const rest = Float64Array.of(
    0, 0, 0, 1, 0, 0, 0, 1, 0,
    0, 0, .01, 1, 0, .01, 0, 1, .01,
    0, 0, -.01,
  );
  const indices = Uint32Array.of(0, 1, 2, 3, 4, 5);
  const handles = [
    { index: 4, name: 'Bottom right' },
    { index: 0, name: 'Top left' },
    { index: 6, name: 'Isolated' },
    { index: 3, name: 'Bottom left' },
    { index: -1, name: 'Top right', anchor: [.8, 0, -.02] },
  ];
  const bones = jointBones('imported-islands', rest, indices, handles);
  assert.deepEqual(names(bones, handles), expected([['Bottom left', 'Bottom right'], ['Top left', 'Top right']]));
  assert.ok(bones.every(bone => bone.every(offset => offset >= 0 && offset < handles.length)));
});
