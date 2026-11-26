import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demos, legacyDemo } from '../src/demos.ts';

for (const demo of demos) {
  test(`${demo.name} has a single, consistently oriented, closed manifold surface`, () => {
    const { positions, indices, colors, handles, poses } = demo.build();
    const vertexCount = positions.length / 3;
    const faceCount = indices.length / 3;
    assert.ok(positions.every(Number.isFinite));
    assert.equal(colors.length, positions.length);
    assert.ok(colors.every((value) => value >= 0 && value <= 1));

    const edges = new Map();
    const links = Array.from({ length: vertexCount }, () => new Map());
    const neighbors = Array.from({ length: faceCount }, () => []);
    for (let face = 0; face < faceCount; face++) {
      const triangle = indices.subarray(3 * face, 3 * face + 3);
      assert.equal(new Set(triangle).size, 3);
      assert.ok(triangle.every((vertex) => vertex < vertexCount));
      const [a, b, c] = triangle.map((vertex) => 3 * vertex);
      const e = positions.subarray(b, b + 3).map((value, axis) => value - positions[a + axis]);
      const f = positions.subarray(c, c + 3).map((value, axis) => value - positions[a + axis]);
      const normal = e.map((_, i) => e[(i + 1) % 3] * f[(i + 2) % 3] - e[(i + 2) % 3] * f[(i + 1) % 3]);
      assert.ok(Math.hypot(...normal) > 1e-10);

      for (let corner = 0; corner < 3; corner++) {
        const u = triangle[corner];
        const v = triangle[(corner + 1) % 3];
        const w = triangle[(corner + 2) % 3];
        const key = Math.min(u, v) * vertexCount + Math.max(u, v);
        const edge = edges.get(key) ?? [];
        edge.push({ face, u, v });
        edges.set(key, edge);
        assert.ok(!links[u].has(v));
        links[u].set(v, w);
      }
    }

    for (const edge of edges.values()) {
      assert.equal(edge.length, 2);
      const [a, b] = edge;
      assert.equal(a.u, b.v);
      assert.equal(a.v, b.u);
      neighbors[a.face].push(b.face);
      neighbors[b.face].push(a.face);
    }
    const visited = new Set([0]);
    for (const face of visited) for (const next of neighbors[face]) visited.add(next);
    assert.equal(visited.size, faceCount);
    assert.equal(vertexCount - edges.size + faceCount, 2);

    for (const link of links) {
      assert.ok(link.size >= 3);
      const first = link.keys().next().value;
      let current = first;
      for (let i = 0; i < link.size; i++) {
        current = link.get(current);
        assert.notEqual(current, undefined);
        if (i + 1 < link.size) assert.notEqual(current, first);
      }
      assert.equal(current, first);
    }

    const controlled = handles.flatMap((handle) => [handle.index, ...(handle.followers ?? [])]);
    assert.equal(new Set(controlled).size, controlled.length);
    assert.ok(controlled.every((vertex) => vertex >= 0 && vertex < vertexCount));
    assert.equal(poses.length, 4);
    assert.equal(new Set(poses.map((pose) => JSON.stringify(pose.offsets))).size, 4);
    for (const pose of poses) {
      assert.equal(pose.offsets.length, handles.length);
      assert.ok(pose.offsets.every((offset, i) => offset.every((value) => Number.isFinite(value) && (!handles[i].pinned || value === 0))));
    }
  });
}

test('legacy sample bindings remain available for existing Penguin and Sprout projects', () => {
  for (const [id, vertices, triangles] of [['penguin', 3064, 6080], ['sprout', 1566, 3116]]) {
    const original = legacyDemo(id);
    const current = demos.find((demo) => demo.id === id).build();
    assert.equal(original.positions.length / 3, vertices);
    assert.equal(original.indices.length / 3, triangles);
    assert.deepEqual(original.handles.map((handle) => handle.name), current.handles.map((handle) => handle.name));
    assert.deepEqual(original.poses, current.poses.slice(0, 3));
  }
});
