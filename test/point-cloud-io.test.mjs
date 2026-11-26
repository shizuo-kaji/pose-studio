import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportPointCloudObj, importPointCloud } from '../src/point-cloud-io.ts';

test('vertex-only OBJ imports ordered, normalized points without inventing a surface', () => {
  const cloud = importPointCloud('\uFEFF# Sample\r\nv 10 20 30\r\nv 16 20 30 1\r\nvt 0 0\r\nv 10 22 30 # end\r\n', 'My points.OBJ');
  assert.equal(cloud.name, 'My points');
  assert.deepEqual(cloud.positions, Float64Array.of(-1.5, -.5, 0, 1.5, -.5, 0, -1.5, .5, 0));
  assert.equal(cloud.indices.length, 0);
});

test('triangle OBJ retains positive and negative vertex indices for area sampling', () => {
  const source = 'v -1 -1 0\nv 1 -1 0\nv 1 1 0\nv -1 1 0\nf 1/1/1 2/2/1 3/3/1\nf -4 -2 -1\n';
  const cloud = importPointCloud(source, 'square.obj');
  assert.deepEqual(cloud.indices, Uint32Array.of(0, 1, 2, 0, 2, 3));
  assert.deepEqual(cloud.positions, Float64Array.of(-1.5, -1.5, 0, 1.5, -1.5, 0, 1.5, 1.5, 0, -1.5, 1.5, 0));
  assert.throws(() => importPointCloud(`${source}f 1 2 3 4\n`, 'quad.obj'), /Triangulate/);
  assert.throws(() => importPointCloud(`${source}f 1 2 5\n`, 'broken.obj'), /missing vertex/);
});

test('XYZ accepts whitespace, scientific notation and trailing columns and rejects invalid rows', () => {
  const cloud = importPointCloud('# position / optional color\n 1e2  5\t2 255 0 45\n 1.04e2 5 2 # second point\n', 'data.xyz');
  assert.deepEqual(cloud.positions, Float64Array.of(-1.5, 0, 0, 1.5, 0, 0));
  assert.deepEqual(importPointCloud('4 8 12\n', 'single.xyz').positions, Float64Array.of(0, 0, 0));
  assert.throws(() => importPointCloud('1 2 3\n2 NaN 6', 'broken.xyz'), /invalid on line 2/);
  assert.throws(() => importPointCloud('# only a comment', 'empty.xyz'), /no vertices/);
  assert.throws(() => importPointCloud('1 2 3', 'wrong.txt'), /OBJ or XYZ/);
});

test('normalization is finite across very large and subnormal coordinate spans', () => {
  for (const source of ['-1.7976931348623157e308 0 0\n1.7976931348623157e308 0 0', '0 0 0\n5e-324 0 0']) {
    assert.deepEqual(importPointCloud(source, 'span.xyz').positions, Float64Array.of(-1.5, 0, 0, 1.5, 0, 0));
  }
});

test('point-cloud export writes only displayed workspace vertices and a sanitized object name', () => {
  const text = exportPointCloudObj(Float64Array.of(3, 2, 1, 4.5, -3, 1e-9), 'First # part\nf 1 2 3');
  assert.equal(text, '# Pose Studio point cloud\no First_part_f_1_2_3\nv 3 2 1\nv 4.5 -3 1e-9\n');
  assert.throws(() => exportPointCloudObj(Float64Array.of(1, 2)), /finite XYZ/);
  assert.throws(() => exportPointCloudObj(Float64Array.of(0, 0, Infinity)), /finite XYZ/);
});
