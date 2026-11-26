import type { SurfaceTexture } from './surface-texture';
import { appendVertexColor, vertexColors } from './vertex-colors.ts';

export interface PointCloudAsset {
  name: string;
  positions: Float64Array;
  indices: Uint32Array;
  colors?: Float32Array;
  texture?: SurfaceTexture;
}

const capacity = 12_000;

interface ObjFace {
  indices: number[];
  textureIndices?: number[];
  material?: string;
  line: number;
}

interface TexturedObj {
  asset: PointCloudAsset;
  uv: Float32Array;
  materials: readonly (string | undefined)[];
  libraries: readonly string[];
}

function objIndex(token: string | undefined, count: number): number {
  if (!token || !/^[+-]?\d+$/.test(token)) return -1;
  const value = Number(token);
  return value > 0 ? value - 1 : value < 0 ? count + value : -1;
}

/** Import OBJ vertices or plain XYZ rows into the same centered workspace as surface meshes. */
export function importPointCloud(source: string, filename: string): PointCloudAsset {
  return parsePointCloud(source, filename, false).asset;
}

/** Read per-face-corner texture coordinates without merging OBJ UV seams. */
export function importTexturedObj(source: string, filename: string): TexturedObj {
  const { asset, uv, materials, libraries } = parsePointCloud(source, filename, true);
  if (!uv) throw new Error('Textured OBJ needs a UV coordinate on every face corner.');
  return { asset, uv, materials, libraries };
}

function parsePointCloud(source: string, filename: string, textured: boolean) {
  const format = /\.(obj|xyz)$/i.exec(filename.trim())?.[1].toLowerCase();
  if (!format) throw new Error('Choose an OBJ or XYZ file for the point cloud.');
  const coordinates: number[] = [];
  const channels: number[] = [];
  const faces: ObjFace[] = [];
  const textureCoordinates: number[] = [];
  const libraries: string[] = [];
  let material: string | undefined;
  for (const [index, raw] of source.split(/\r\n?|\n/).entries()) {
    const text = raw.split('#', 1)[0].trim();
    if (!text) continue;
    const tokens = text.split(/\s+/);
    const tag = format === 'obj' ? tokens.shift() : 'v';
    const line = index + 1;
    if (tag === 'v') {
      const xyz = tokens.slice(0, 3).map(Number);
      if (xyz.length !== 3 || !xyz.every(Number.isFinite)) throw new Error(`Point coordinates are invalid on line ${line}.`);
      coordinates.push(...xyz);
      appendVertexColor(channels, tokens);
      if (coordinates.length > capacity * 3) throw new Error(`Point-cloud files support up to ${capacity.toLocaleString()} points.`);
    } else if (tag === 'f') {
      if (tokens.length !== 3) throw new Error(`Face on line ${line} has ${tokens.length} corners. Triangulate the mesh before importing.`);
      const count = coordinates.length / 3;
      const indices = tokens.map((token) => objIndex(token.split('/', 1)[0], count));
      if (new Set(indices).size !== 3 || indices.some((vertex) => !Number.isSafeInteger(vertex) || vertex < 0)) {
        throw new Error(`Face indices are invalid on line ${line}.`);
      }
      const textureIndices = textured ? tokens.map((token) => objIndex(token.split('/')[1], textureCoordinates.length / 2)) : undefined;
      faces.push({ indices, line, textureIndices, material });
      if (faces.length > capacity * 6) throw new Error('This OBJ has too many faces for interactive editing.');
    } else if (textured && tag === 'vt') {
      const u = Number(tokens[0]);
      const v = Number(tokens[1]);
      textureCoordinates.push(u, v);
    } else if (textured && (tag === 'usemtl' || tag === 'mtllib')) {
      const name = text.slice(tag.length).trim();
      if (tag === 'usemtl') material = name || undefined;
      else if (name) libraries.push(name);
    }
  }
  if (coordinates.length === 0) throw new Error('The point-cloud file contains no vertices.');

  const length = coordinates.length / 3;
  const indices = new Uint32Array(3 * faces.length);
  const uv = textured && faces.length > 0 ? new Float32Array(6 * faces.length) : undefined;
  const materials = new Set<string | undefined>();
  for (const [i, face] of faces.entries()) {
    if (face.indices.some((vertex) => vertex >= length)) throw new Error(`Face refers to a missing vertex on line ${face.line}.`);
    indices.set(face.indices, 3 * i);
    if (!uv) continue;
    const corners = face.textureIndices!;
    for (const [corner, index] of corners.entries()) {
      const u = Math.fround(textureCoordinates[2 * index]);
      const v = Math.fround(textureCoordinates[2 * index + 1]);
      if (!Number.isSafeInteger(index) || index < 0 || !Number.isFinite(u) || !Number.isFinite(v)) {
        throw new Error(`Face needs valid UV coordinates on line ${face.line}.`);
      }
      uv.set([u, v], 6 * i + 2 * corner);
    }
    materials.add(face.material);
  }

  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < coordinates.length; i++) {
    min[i % 3] = Math.min(min[i % 3], coordinates[i]);
    max[i % 3] = Math.max(max[i % 3], coordinates[i]);
  }
  // Taking the full span first preserves distinct points with very small coordinates.
  const widths = max.map((value, axis) => value - min[axis]);
  const finiteSpan = Math.max(...widths);
  const halved = !Number.isFinite(finiteSpan);
  const width = halved ? Math.max(...max.map((value, axis) => value / 2 - min[axis] / 2)) : finiteSpan;
  const positions = width > 0 ? Float64Array.from(coordinates, (value, i) => {
    const axis = i % 3;
    const fromMin = halved ? value / 2 - min[axis] / 2 : value - min[axis];
    const axisWidth = halved ? max[axis] / 2 - min[axis] / 2 : widths[axis];
    return 3 * (fromMin / width - 0.5 * (axisWidth / width));
  }) : new Float64Array(coordinates.length);
  const name = filename.replace(/\.(obj|xyz)\s*$/i, '').trim() || 'Imported points';
  const colors = vertexColors(channels);
  return { asset: { name, positions, indices, ...(colors ? { colors } : {}) }, uv, materials: [...materials], libraries };
}

/** Write the displayed positions and optional linear RGB as vertex-only OBJ. */
export function exportPointCloudObj(positions: Float64Array, name = 'Point cloud', colors?: Float32Array): string {
  if (!positions.length || positions.length % 3 !== 0 || !positions.every(Number.isFinite)) {
    throw new Error('The point cloud needs finite XYZ positions to export.');
  }
  if (colors && (colors.length !== positions.length || !colors.every(Number.isFinite))) {
    throw new Error('Expected one finite RGB color per vertex.');
  }
  const object = name.trim().replace(/[\s#]+/g, '_') || 'point_cloud';
  const lines = ['# Pose Studio point cloud', `o ${object}`];
  const toSrgb = (value: number) => {
    const linear = Math.min(1, Math.max(0, value));
    return (linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055).toFixed(6);
  };
  for (let i = 0; i < positions.length; i += 3) {
    const rgb = colors ? ` ${toSrgb(colors[i])} ${toSrgb(colors[i + 1])} ${toSrgb(colors[i + 2])}` : '';
    lines.push(`v ${positions[i]} ${positions[i + 1]} ${positions[i + 2]}${rgb}`);
  }
  return lines.join('\n') + '\n';
}
