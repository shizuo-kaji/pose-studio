type Position = readonly [number, number, number];

export interface JointBoneHandle {
  readonly index: number;
  readonly name: string;
  readonly anchor?: Position;
}

/** A display connection as handle-array offsets, ordered from root toward tip for authored bones. */
export type JointBone = readonly [start: number, end: number];

const anatomicalConnections = new Map<string, readonly (readonly [string, string])[]>([
  ['penguin', [
    ['Belly', 'Head'], ['Belly', 'Left flipper'], ['Belly', 'Right flipper'], ['Belly', 'Feet'],
  ]],
  ['spiral', [
    ['Base', 'Lower bend'], ['Lower bend', 'Upper bend'], ['Upper bend', 'Tip'],
  ]],
  ['sprout', [
    ['Pot', 'Left fork'], ['Left fork', 'Right fork'], ['Right fork', 'Stem'],
    ['Left fork', 'Left leaf'], ['Right fork', 'Right leaf'],
  ]],
]);

interface Joint {
  handle: JointBoneHandle;
  offset: number;
  position: Position;
}

interface Connection {
  a: number;
  b: number;
  length: number;
}

interface Visit {
  vertex: number;
  owner: number;
  distance: number;
}

function compareVisits(a: Visit, b: Visit): number {
  return a.distance - b.distance || a.owner - b.owner || a.vertex - b.vertex;
}

class NearestQueue {
  private readonly entries: Visit[] = [];

  push(entry: Visit) {
    let i = this.entries.length;
    this.entries.push(entry);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (compareVisits(this.entries[parent], entry) <= 0) break;
      this.entries[i] = this.entries[parent];
      i = parent;
    }
    this.entries[i] = entry;
  }

  pop(): Visit | undefined {
    const nearest = this.entries[0];
    const last = this.entries.pop();
    if (this.entries.length === 0 || !last) return nearest;
    let i = 0;
    while (2 * i + 1 < this.entries.length) {
      let child = 2 * i + 1;
      if (child + 1 < this.entries.length && compareVisits(this.entries[child + 1], this.entries[child]) < 0) child++;
      if (compareVisits(last, this.entries[child]) <= 0) break;
      this.entries[i] = this.entries[child];
      i = child;
    }
    this.entries[i] = last;
    return nearest;
  }
}

function positionAt(rest: Float64Array, vertex: number): Position {
  return [rest[3 * vertex], rest[3 * vertex + 1], rest[3 * vertex + 2]];
}

function distanceTo(rest: Float64Array, vertex: number, [x, y, z]: Position) {
  const i = 3 * vertex;
  return Math.hypot(rest[i] - x, rest[i + 1] - y, rest[i + 2] - z);
}

function anatomicalCandidates(meshId: string, joints: readonly Joint[]) {
  const templates = anatomicalConnections.get(meshId.replace(/^legacy-/, ''));
  if (!templates) return [];
  const links = new Map<string, string[]>();
  for (const [a, b] of templates) {
    if (!links.has(a)) links.set(a, []);
    if (!links.has(b)) links.set(b, []);
    links.get(a)!.push(b);
    links.get(b)!.push(a);
  }
  const named = new Map<string, number>();
  for (let i = 0; i < joints.length; i++) {
    const { name } = joints[i].handle;
    if (links.has(name) && !named.has(name)) named.set(name, i);
  }

  // A removed joint contracts its part of the authored tree. Direct surviving
  // branches still take priority, even if the mesh has disconnected legacy parts.
  const direct: Connection[] = [];
  for (const [parent, child] of templates) {
    const a = named.get(parent), b = named.get(child);
    if (a !== undefined && b !== undefined) direct.push({ a, b, length: 0 });
  }
  const bridged: Connection[] = [];
  for (const [name, a] of named) {
    const queue = [name];
    const visited = new Set(queue);
    for (const current of queue) {
      for (const neighbor of links.get(current)!) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        const b = named.get(neighbor);
        if (b === undefined) queue.push(neighbor);
        else if (current !== name && a < b) {
          const p = joints[a].position;
          const q = joints[b].position;
          const length = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
          bridged.push({ a, b, length });
        }
      }
    }
  }
  return [...direct, ...bridged.sort(compareConnections)];
}

function compareConnections(a: Connection, b: Connection) {
  return a.length - b.length || a.a - b.a || a.b - b.b;
}

function surfaceCandidates(rest: Float64Array, indices: Uint32Array, joints: readonly Joint[]) {
  const count = rest.length / 3;
  const neighbors: Connection[][] = Array.from({ length: count }, () => []);
  const edges: Connection[] = [];
  const visitedEdges = new Set<number>();
  for (let i = 0; i + 2 < indices.length; i += 3) {
    for (let side = 0; side < 3; side++) {
      const u = indices[i + side];
      const v = indices[i + (side + 1) % 3];
      if (u === v || u >= count || v >= count) continue;
      const a = Math.min(u, v);
      const b = Math.max(u, v);
      const key = a * count + b;
      if (visitedEdges.has(key)) continue;
      visitedEdges.add(key);
      const length = distanceTo(rest, a, positionAt(rest, b));
      if (!Number.isFinite(length)) continue;
      const edge = { a, b, length };
      edges.push(edge);
      neighbors[a].push(edge);
      neighbors[b].push(edge);
    }
  }

  const distances = new Float64Array(count).fill(Infinity);
  const owners = new Int32Array(count).fill(-1);
  const seeds = new Uint8Array(count);
  const attachment = new Float64Array(joints.length);
  const queue = new NearestQueue();
  const pairs = new Map<number, Connection>();
  function collect(u: number, v: number, length: number) {
    const a = Math.min(u, v), b = Math.max(u, v);
    const key = a * joints.length + b;
    const previous = pairs.get(key);
    if (!previous || previous.length > length) pairs.set(key, { a, b, length });
  }
  for (let owner = 0; owner < joints.length; owner++) {
    const { handle, position } = joints[owner];
    let vertex = handle.index;
    if (handle.anchor) {
      let nearest = Infinity;
      vertex = -1;
      for (let i = 0; i < count; i++) {
        const distance = distanceTo(rest, i, position);
        if (distance >= nearest || !Number.isFinite(distance)) continue;
        vertex = i;
        nearest = distance;
      }
      attachment[owner] = nearest;
    }
    if (vertex < 0) continue;
    if (seeds[vertex]) {
      collect(owner, owners[vertex], attachment[owner] + attachment[owners[vertex]]);
      continue;
    }
    seeds[vertex] = 1;
    owners[vertex] = owner;
    distances[vertex] = 0;
    queue.push({ vertex, owner, distance: 0 });
  }

  // Propagate all joints at once. Mesh edges crossing two geodesic regions
  // provide candidate connections without repeatedly searching the mesh.
  for (let visit = queue.pop(); visit; visit = queue.pop()) {
    const { vertex, owner, distance } = visit;
    if (distance !== distances[vertex] || owner !== owners[vertex]) continue;
    for (const edge of neighbors[vertex]) {
      const next = edge.a === vertex ? edge.b : edge.a;
      const value = distance + edge.length;
      if (seeds[next] || !Number.isFinite(value) || value > distances[next] ||
        (value === distances[next] && owner >= owners[next])) continue;
      distances[next] = value;
      owners[next] = owner;
      queue.push({ vertex: next, owner, distance: value });
    }
  }
  for (const { a, b, length } of edges) {
    const from = owners[a], to = owners[b];
    if (from < 0 || to < 0 || from === to) continue;
    collect(from, to, attachment[from] + distances[a] + length + distances[b] + attachment[to]);
  }
  return [...pairs.values()].sort(compareConnections);
}

function buildJointBones(meshId: string, rest: Float64Array, indices: Uint32Array,
  handles: readonly JointBoneHandle[]): readonly JointBone[] {
  if (handles.length < 2 || rest.length === 0 || rest.length % 3 !== 0) return [];
  const joints = handles.flatMap((handle, offset) => {
    if (!Number.isSafeInteger(handle.index) || (!handle.anchor && (handle.index < 0 || handle.index >= rest.length / 3))) return [];
    const position = handle.anchor ?? positionAt(rest, handle.index);
    return position.length === 3 && position.every(Number.isFinite) ? [{ handle, offset, position }] : [];
  }).sort((a, b) => a.handle.index - b.handle.index);
  if (joints.length < 2) return [];

  const parent = Int32Array.from(joints, (_, i) => i);
  const root = (vertex: number) => {
    while (parent[vertex] !== vertex) {
      parent[vertex] = parent[parent[vertex]];
      vertex = parent[vertex];
    }
    return vertex;
  };
  const bones: JointBone[] = [];
  const connect = (candidates: readonly Connection[]) => {
    for (const { a, b } of candidates) {
      const first = root(a), second = root(b);
      if (first === second) continue;
      parent[Math.max(first, second)] = Math.min(first, second);
      bones.push([joints[a].offset, joints[b].offset]);
      if (bones.length === joints.length - 1) break;
    }
  };

  connect(anatomicalCandidates(meshId, joints));
  if (bones.length < joints.length - 1) connect(surfaceCandidates(rest, indices, joints));
  return bones;
}

let cached: {
  meshId: string;
  rest: Float64Array;
  indices: Uint32Array;
  handles: readonly JointBoneHandle[];
  bones: readonly JointBone[];
} | undefined;

/** Rest-space bone guides. Keep these three inputs immutable across handle dragging. */
export function jointBones(meshId: string, rest: Float64Array, indices: Uint32Array,
  handles: readonly JointBoneHandle[]): readonly JointBone[] {
  if (cached?.meshId === meshId && cached.rest === rest && cached.indices === indices && cached.handles === handles) {
    return cached.bones;
  }
  const bones = buildJointBones(meshId, rest, indices, handles);
  cached = { meshId, rest, indices, handles, bones };
  return bones;
}
