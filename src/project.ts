import type { Constraint } from './algorithms/deformation';
import type { CageTriangle } from './algorithms/cage-deformation';
import type { DemoHandle, DemoMesh } from './demos';
import type { Vec3 } from './viewport';
import { appendVertexColor, vertexColors } from './vertex-colors.ts';

export interface EditablePose {
  handles: readonly StudioHandle[];
  offsets: readonly Vec3[];
  positions: Float64Array;
  rig?: EditRig;
}

export type DeformMethod = 'arap' | 'dq' | 'collision' | 'probe' | 'cage' | 'poisson' | 'flow';
export type WeightMode = 'euclidean' | 'laplacian';

export interface StudioHandle extends DemoHandle {
  anchor?: Vec3;
}

export interface EditRig {
  method: DeformMethod;
  weightMode?: WeightMode;
  rest: Float64Array;
  rotations: readonly Vec3[];
  scales?: readonly Vec3[];
  cageFaces?: readonly CageTriangle[];
  flowTarget?: string;
  flowAmount?: number;
  radius: number;
  strength: number;
}

export interface Pose extends EditablePose {
  id: string;
  name: string;
  automaticName?: boolean;
}

export interface StudioMesh extends DemoMesh {
  sourceSpace?: { center: Vec3; extent: number };
  hasVertexColors?: boolean;
}

export interface Project {
  mesh: StudioMesh;
  poses: Pose[];
  selected: string;
  drafts: Map<string, EditablePose>;
}

const storageVersion = 'pose-studio/v1';
const rebuiltSamples = ['penguin', 'sprout'];

function projectKey(id: string) {
  if (id.startsWith('legacy-')) return `${storageVersion}/${id.slice('legacy-'.length)}`;
  if (rebuiltSamples.includes(id)) return `${storageVersion}/connected/${id}`;
  return `${storageVersion}/${id}`;
}
export const origin: Vec3 = [0, 0, 0];
export const unitScale: Vec3 = [1, 1, 1];

export function point(positions: Float64Array, index: number): Vec3 {
  return [positions[3 * index], positions[3 * index + 1], positions[3 * index + 2]];
}

export function constraintPosition(rest: Float64Array, index: number, offset: Vec3): Vec3 {
  const [x, y, z] = point(rest, index);
  return [x + offset[0], y + offset[1], z + offset[2]];
}

export function toConstraints(rest: Float64Array, handles: readonly DemoHandle[], offsets: readonly Vec3[]): Constraint[] {
  const result = new Map<number, Constraint>();
  for (let i = 0; i < handles.length; i++) {
    const handle = handles[i];
    const offset = offsets[i] ?? origin;
    for (const index of handle.followers ?? []) {
      result.set(index, { index, position: constraintPosition(rest, index, offset) });
    }
    result.set(handle.index, { index: handle.index, position: constraintPosition(rest, handle.index, offset) });
  }
  return [...result.values()];
}

export function importObj(source: string, filename: string): StudioMesh {
  const vertices: number[] = [];
  const channels: number[] = [];
  const faces: { indices: number[]; line: number }[] = [];
  const capacity = 12000;
  for (const [line, raw] of source.split(/\r?\n/).entries()) {
    const value = raw.split('#', 1)[0].trim();
    if (!value) continue;
    const [tag, ...parts] = value.split(/\s+/);
    if (tag === 'v') {
      if (parts.length < 3 || parts.slice(0, 3).some(part => !Number.isFinite(Number(part)))) {
        throw new Error(`Vertex coordinates are invalid on line ${line + 1}.`);
      }
      vertices.push(...parts.slice(0, 3).map(Number));
      appendVertexColor(channels, parts);
      if (vertices.length > capacity * 3) throw new Error(`This editor supports OBJ files up to ${capacity.toLocaleString()} vertices.`);
    } else if (tag === 'f') {
      if (parts.length !== 3) throw new Error(`Face on line ${line + 1} has ${parts.length} corners. Triangulate the mesh before importing.`);
      const count = vertices.length / 3;
      const indices = parts.map(part => {
        const value = part.split('/')[0];
        if (!/^[+-]?\d+$/.test(value)) return -1;
        const index = Number(value);
        return index > 0 ? index - 1 : index < 0 ? count + index : -1;
      });
      if (new Set(indices).size !== 3 || indices.some(index => !Number.isSafeInteger(index) || index < 0)) {
        throw new Error(`Face indices are invalid on line ${line + 1}.`);
      }
      faces.push({ indices, line: line + 1 });
      if (faces.length > capacity * 6) throw new Error('This OBJ has too many faces for interactive editing.');
    }
  }
  if (vertices.length < 9 || !faces.length) throw new Error('The OBJ has no triangular surface.');
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i++) {
    min[i % 3] = Math.min(min[i % 3], vertices[i]);
    max[i % 3] = Math.max(max[i % 3], vertices[i]);
  }
  const center: Vec3 = [min[0] / 2 + max[0] / 2, min[1] / 2 + max[1] / 2, min[2] / 2 + max[2] / 2];
  const extent = Math.max(...max.map((value, axis) => value / 2 - min[axis] / 2));
  if (!(extent > 0) || !Number.isFinite(extent)) throw new Error('This OBJ has no usable spatial extent.');
  const positions = Float64Array.from(vertices, (value, i) => (value - center[i % 3]) / extent * 1.5);
  const colors = vertexColors(channels);
  const triangles: number[] = [];
  for (const { indices: [a, b, c], line } of faces) {
    if (Math.max(a, b, c) >= vertices.length / 3) throw new Error(`Face refers to a missing vertex on line ${line}.`);
    const [x, y, z] = point(positions, a);
    const [bx, by, bz] = point(positions, b);
    const [cx, cy, cz] = point(positions, c);
    const ax = bx - x, ay = by - y, az = bz - z;
    const dx = cx - x, dy = cy - y, dz = cz - z;
    if (Math.hypot(ay * dz - az * dy, az * dx - ax * dz, ax * dy - ay * dx) <= 1e-14) {
      throw new Error(`Face on line ${line} has near-zero area. Clean the mesh before importing.`);
    }
    triangles.push(a, b, c);
  }
  return {
    id: `imported-${crypto.randomUUID()}`,
    name: filename.replace(/\.obj$/i, '').trim() || 'Imported mesh',
    description: 'Imported OBJ · Add surface handles to start shaping it.',
    positions,
    colors: colors ?? defaultImportColors(positions),
    hasVertexColors: Boolean(colors),
    indices: Uint32Array.from(triangles),
    handles: [],
    poses: [{ name: 'Rest', offsets: [] }],
    sourceSpace: { center, extent },
  };
}

function defaultImportColors(positions: ArrayLike<number>) {
  return Float32Array.from(positions, (_, i) => [.27, .31, .60][i % 3]);
}

export function exportObj(mesh: StudioMesh, positions: Float64Array) {
  const lines = ['# Pose Studio', `o ${mesh.name.replace(/[\s#]+/g, '_')}`];
  const space = mesh.sourceSpace;
  for (let j = 0; j < positions.length; j += 3) {
    const coords = [positions[j], positions[j + 1], positions[j + 2]];
    const exported = space ? coords.map((value, axis) => value / 1.5 * space.extent + space.center[axis]) : coords;
    if (!exported.every(Number.isFinite)) throw new Error('The edited coordinates exceed the range that can be exported.');
    lines.push(`v ${exported.join(' ')}`);
  }
  for (let j = 0; j < mesh.indices.length; j += 3) {
    lines.push(`f ${mesh.indices[j] + 1} ${mesh.indices[j + 1] + 1} ${mesh.indices[j + 2] + 1}`);
  }
  return lines.join('\n') + '\n';
}

interface StoredPose extends Omit<Pose, 'positions' | 'rig'> {
  positions: number[];
  rig?: Omit<EditRig, 'rest'> & { rest: number[] };
}
interface StoredMesh {
  name: string;
  colors?: number[];
  positions: number[];
  indices: number[];
  sourceSpace: StudioMesh['sourceSpace'];
}
interface StoredProject { poses: StoredPose[]; selected: string; mesh?: StoredMesh }

export function persistProject(project: Project) {
  try {
    const { mesh } = project;
    const stored: StoredProject = {
      selected: project.selected,
      poses: project.poses.map(({ positions, rig, ...pose }) => ({
        ...pose,
        positions: Array.from(positions),
        rig: rig ? { ...rig, rest: Array.from(rig.rest) } : undefined,
      })),
    };
    if (mesh.sourceSpace) {
      stored.mesh = {
        name: mesh.name,
        positions: Array.from(mesh.positions),
        colors: mesh.hasVertexColors ? Array.from(mesh.colors) : undefined,
        indices: Array.from(mesh.indices),
        sourceSpace: mesh.sourceSpace,
      };
    }
    localStorage.setItem(projectKey(mesh.id), JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

export function lastProject(value?: string) {
  try {
    if (value) localStorage.setItem(`${storageVersion}/active`, value);
    return localStorage.getItem(`${storageVersion}/active`);
  } catch {
    return null;
  }
}

export function restoreImports(): Project[] {
  try {
    const prefix = `${storageVersion}/`;
    return Object.keys(localStorage)
      .filter(key => key === `${prefix}imported` || key.startsWith(`${prefix}imported-`))
      .map(key => restoreProject(key.slice(prefix.length)))
      .filter(project => project !== null);
  } catch {
    return [];
  }
}

export function restoreProject(id: string, suppliedMesh?: DemoMesh): Project | null {
  try {
    const raw = localStorage.getItem(projectKey(id));
    if (!raw) return null;
    const data = JSON.parse(raw) as StoredProject;
    let mesh: StudioMesh | undefined = suppliedMesh;
    if ((id === 'imported' || id.startsWith('imported-')) && data.mesh?.positions?.length && data.mesh.indices?.length) {
      const saved = data.mesh;
      const hasVertexColors = Array.isArray(saved.colors) && saved.colors.length === saved.positions.length && saved.colors.every(Number.isFinite);
      mesh = {
        id,
        name: saved.name,
        description: 'Imported OBJ · Add surface handles to start shaping it.',
        positions: Float64Array.from(saved.positions),
        indices: Uint32Array.from(saved.indices),
        colors: hasVertexColors ? Float32Array.from(saved.colors!) : defaultImportColors(saved.positions),
        hasVertexColors,
        handles: [],
        poses: [],
        sourceSpace: saved.sourceSpace,
      };
    }
    if (!mesh || !data.poses?.length) return null;
    const size = mesh.positions.length;
    const poses: Pose[] = data.poses.map(pose => {
      if (pose.positions.length !== size || pose.offsets.length !== pose.handles.length) throw new Error('Invalid stored project.');
      const { rig } = pose;
      if (rig && (rig.rest.length !== size || rig.rotations.length !== pose.handles.length)) throw new Error('Invalid stored rig.');
      if (rig?.scales && (rig.scales.length !== pose.handles.length || rig.scales.some(scale =>
        scale.length !== 3 || !scale.every(value => Number.isFinite(value) && value > 0)))) throw new Error('Invalid stored probe scale.');
      if (rig?.cageFaces?.some(face => face.length !== 3 || face.some(index =>
        !Number.isInteger(index) || index < 0 || index >= pose.handles.length))) throw new Error('Invalid stored cage face.');
      return {
        ...pose,
        positions: Float64Array.from(pose.positions),
        rig: rig ? { ...rig, rest: Float64Array.from(rig.rest) } : undefined,
      };
    });
    return { mesh, poses, selected: data.selected, drafts: new Map() };
  } catch {
    return null;
  }
}

/** Old saves contain vertex-indexed poses, so keep their matching topology available for editing. */
export function restoreLegacySamples(build: (id: string) => DemoMesh | undefined): Project[] {
  const projects: Project[] = [];
  try {
    for (const id of rebuiltSamples) {
      const legacyId = `legacy-${id}`;
      if (!localStorage.getItem(projectKey(legacyId))) continue;
      const mesh = build(id);
      if (!mesh) continue;
      const saved = restoreProject(legacyId, { ...mesh, id: legacyId, name: `${mesh.name} (legacy)` });
      if (saved) projects.push(saved);
    }
  } catch { /* Storage may be unavailable. Bundled meshes can still open. */ }
  return projects;
}
