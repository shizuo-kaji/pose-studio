import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exportPointCloudObj, importPointCloud, importTexturedObj } from '../src/point-cloud-io.ts';
import { importTransportFiles } from '../src/transport-import.ts';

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

test('OBJ and XYZ decode vertex RGB to linear light and OBJ exports it in sRGB', () => {
  const obj = importPointCloud('v 0 0 0 1 .5 0\nv 1 0 0 0 .2 1\n', 'color.obj');
  assert.ok(Math.abs(obj.colors[1] - 0.2140411405) < 1e-7);
  const xyz = importPointCloud('0 0 0 1 0 0\n1 0 0 255 128 0\n', 'byte-color.xyz');
  assert.ok(Math.abs(xyz.colors[0] - 0.000303527) < 1e-7, 'The full file uses an 8-bit RGB scale');
  assert.ok(Math.abs(xyz.colors[4] - 0.2158605001) < 1e-7);
  assert.equal(importPointCloud('0 0 0\n', 'uncolored.xyz').colors, undefined);

  const text = exportPointCloudObj(obj.positions, 'color blend', obj.colors);
  assert.match(text, /^v -1.5 0 0 1.000000 0.500000 0.000000$/m);
  const reopened = importPointCloud(text, 'color.obj');
  assert.deepEqual(reopened.colors, obj.colors);
  assert.throws(() => exportPointCloudObj(obj.positions, 'wrong', Float32Array.of(1, 1, 1)), /one finite RGB color/);
});

const chart = [
  'mtllib "Materials/Robot Paint.mtl"',
  'v 0 0 0', 'v 1 0 0', 'v 1 1 0', 'v 0 1 0',
  'vt 0 0', 'vt 1 0', 'vt 1 1', 'vt 0 1', 'vt .25 .75',
  'usemtl Colored Robot',
  'f 1/1 2/2 3/3',
  'f -4/-1 -2/-3 -1/-2',
].join('\n');
const material = 'newmtl Colored Robot\nmap_Kd -s .5 .25 1 -o .125 .25 0 -clamp on "maps/Robot Diffuse.png"\n';
const file = (content, name) => new File([content], name);

test('OBJ texture coordinates retain negative references and per-corner seams', () => {
  const { asset, uv, materials, libraries } = importTexturedObj(chart, 'chart.obj');
  assert.deepEqual(asset.indices, Uint32Array.of(0, 1, 2, 0, 2, 3));
  assert.deepEqual(uv, Float32Array.of(0, 0, 1, 0, 1, 1, .25, .75, 1, 1, 0, 1));
  assert.deepEqual(materials, ['Colored Robot']);
  assert.deepEqual(libraries, ['"Materials/Robot Paint.mtl"']);
  assert.throws(() => importTexturedObj(chart.replace('1/1', '1//1'), 'chart.obj'), /valid UV coordinates on line 12/);
  assert.equal(importPointCloud(chart.replace('1/1', '1//1'), 'legacy.obj').texture, undefined);
});

function mockImage(t, width, height, pixels) {
  const calls = [];
  const image = { width, height, close: () => calls.push('closed') };
  const globals = {
    createImageBitmap: async (source) => { calls.push(source.name); return image; },
    OffscreenCanvas: class {
      constructor(drawWidth, drawHeight) { calls.push([drawWidth, drawHeight]); }
      getContext(mode, options) {
        assert.equal(mode, '2d');
        assert.equal(options.colorSpace, 'srgb');
        return {
          drawImage(source, x, y, w, h) { assert.equal(source, image); calls.push([x, y, w, h]); },
          getImageData(x, y, w, h) { return { data: pixels ?? new Uint8ClampedArray(4 * w * h) }; },
        };
      }
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  return calls;
}

test('local OBJ plus image works directly or uses an MTL base-color path and UV transform', async (t) => {
  const pixels = Uint8ClampedArray.of(255, 12, 0, 255, 20, 250, 180, 255);
  const calls = mockImage(t, 2, 1, pixels);
  const mesh = file(chart, 'Robot.obj');
  const diffuse = file('', 'Robot Diffuse.png');
  const direct = await importTransportFiles([mesh, diffuse]);
  assert.deepEqual(direct.texture, { uv: importTexturedObj(chart, mesh.name).uv, wrap: 'repeat', width: 2, height: 1, pixels });
  const viaMtl = await importTransportFiles([diffuse, file(material, 'Robot Paint.mtl'), mesh]);
  assert.deepEqual(viaMtl.texture.uv, Float32Array.of(.125, .25, .625, .25, .625, .5, .25, .4375, .625, .5, .125, .5));
  assert.equal(viaMtl.texture.wrap, 'clamp');
  assert.deepEqual(viaMtl.texture.pixels, pixels);
  const repeating = await importTransportFiles([diffuse, file(material.replace('-clamp on', '-clamp off'), 'Robot Paint.mtl'), mesh]);
  assert.equal(repeating.texture.wrap, 'repeat');
  assert.deepEqual(calls, Array.from({ length: 3 }, () => ['Robot Diffuse.png', [2, 1], [0, 0, 2, 1], 'closed']).flat());
});

test('texture decoding preserves aspect ratio within the retained pixel limit', async (t) => {
  mockImage(t, 2048, 1024);
  const { texture } = await importTransportFiles([file(chart, 'Robot.obj'), file('', 'diffuse.webp')]);
  assert.equal(texture.width, 1024);
  assert.equal(texture.height, 512);
  assert.equal(texture.pixels.byteLength, 1024 * 512 * 4);
});

test('missing sidecars and invalid combinations report useful local-file errors', async () => {
  const mesh = file(chart, 'Robot.obj');
  const mtl = file(material, 'Robot Paint.mtl');
  const diffuse = file('', 'Robot Diffuse.png');
  assert.equal((await importTransportFiles([mesh])).texture, undefined);
  await assert.rejects(importTransportFiles([mesh, mtl]), /Select the map_Kd image “Robot Diffuse.png”/);
  await assert.rejects(importTransportFiles([mesh, mtl, file('', 'wrong.png')]), /Select the map_Kd image/);
  await assert.rejects(importTransportFiles([mesh, file(material, 'wrong.mtl'), diffuse]), /MTL file referenced by the OBJ/);
  await assert.rejects(importTransportFiles([file(chart.replace('f -4', 'usemtl Another\nf -4'), 'robot.obj'), mtl, diffuse]), /supports one material/);
  await assert.rejects(importTransportFiles([mesh, file('newmtl Colored Robot\n', mtl.name), diffuse]), /needs a map_Kd base-color image/);
  await assert.rejects(importTransportFiles([file('0 0 0\n', 'cloud.xyz'), diffuse]), /Only OBJ/);
  await assert.rejects(importTransportFiles([mesh, diffuse, file('', 'other.jpg')]), /one optional MTL file and one/);
  await assert.rejects(importTransportFiles([new File([new Uint8Array(10_000_001)], 'large.xyz')]), /10 MB or smaller/);
});
