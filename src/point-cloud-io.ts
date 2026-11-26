export interface PointCloudAsset {
  name: string;
  positions: Float64Array;
  indices: Uint32Array;
}

const capacity = 12_000;

/** Import OBJ vertices or plain XYZ rows into the same centered workspace as surface meshes. */
export function importPointCloud(source: string, filename: string): PointCloudAsset {
  const format = /\.(obj|xyz)$/i.exec(filename.trim())?.[1].toLowerCase();
  if (!format) throw new Error('Choose an OBJ or XYZ file for the point cloud.');
  const coordinates: number[] = [];
  const faces: { indices: number[]; line: number }[] = [];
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
      if (coordinates.length > capacity * 3) throw new Error(`Point-cloud files support up to ${capacity.toLocaleString()} points.`);
    } else if (tag === 'f') {
      if (tokens.length !== 3) throw new Error(`Face on line ${line} has ${tokens.length} corners. Triangulate the mesh before importing.`);
      const count = coordinates.length / 3;
      const indices = tokens.map((token) => {
        const vertex = token.split('/', 1)[0];
        if (!/^[+-]?\d+$/.test(vertex)) return -1;
        const value = Number(vertex);
        return value > 0 ? value - 1 : value < 0 ? count + value : -1;
      });
      if (new Set(indices).size !== 3 || indices.some((vertex) => !Number.isSafeInteger(vertex) || vertex < 0)) {
        throw new Error(`Face indices are invalid on line ${line}.`);
      }
      faces.push({ indices, line });
      if (faces.length > capacity * 6) throw new Error('This OBJ has too many faces for interactive editing.');
    }
  }
  if (coordinates.length === 0) throw new Error('The point-cloud file contains no vertices.');

  const length = coordinates.length / 3;
  const indices = new Uint32Array(3 * faces.length);
  for (const [i, face] of faces.entries()) {
    if (face.indices.some((vertex) => vertex >= length)) throw new Error(`Face refers to a missing vertex on line ${face.line}.`);
    indices.set(face.indices, 3 * i);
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
  return { name, positions, indices };
}

/** Write the displayed positions as vertex-only OBJ in workspace coordinates. */
export function exportPointCloudObj(positions: Float64Array, name = 'Point cloud'): string {
  if (!positions.length || positions.length % 3 !== 0 || !positions.every(Number.isFinite)) {
    throw new Error('The point cloud needs finite XYZ positions to export.');
  }
  const object = name.trim().replace(/[\s#]+/g, '_') || 'point_cloud';
  const lines = ['# Pose Studio point cloud', `o ${object}`];
  for (let i = 0; i < positions.length; i += 3) lines.push(`v ${positions[i]} ${positions[i + 1]} ${positions[i + 2]}`);
  return lines.join('\n') + '\n';
}
