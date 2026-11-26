type Vec3 = readonly [number, number, number];

export class SphereCollisionDeformer {
  private readonly neighbors: number[][];
  private readonly normals: Float64Array;
  private readonly rest: Float64Array;

  constructor(rest: Float64Array, indices: Uint32Array) {
    if (rest.length % 3 || indices.length % 3 || !rest.every(Number.isFinite)) throw new Error('Invalid collision mesh.');
    this.rest = rest;
    const adjacent = Array.from({ length: rest.length / 3 }, () => new Set<number>());
    this.normals = new Float64Array(rest.length);
    for (let i = 0; i < indices.length; i += 3) {
      const face = [indices[i], indices[i + 1], indices[i + 2]];
      if (face.some(vertex => vertex >= adjacent.length)) throw new Error('Collision mesh has an invalid face index.');
      const [a, b, c] = face.map(vertex => vertex * 3);
      const ux = rest[b] - rest[a], uy = rest[b + 1] - rest[a + 1], uz = rest[b + 2] - rest[a + 2];
      const vx = rest[c] - rest[a], vy = rest[c + 1] - rest[a + 1], vz = rest[c + 2] - rest[a + 2];
      for (const [corner, vertex] of face.entries()) {
        adjacent[vertex].add(face[(corner + 1) % 3]);
        adjacent[vertex].add(face[(corner + 2) % 3]);
        this.normals[3 * vertex] += uy * vz - uz * vy;
        this.normals[3 * vertex + 1] += uz * vx - ux * vz;
        this.normals[3 * vertex + 2] += ux * vy - uy * vx;
      }
    }
    this.neighbors = adjacent.map(vertices => [...vertices]);
  }

  deform(center: Vec3, radius: number, spread: number): Float64Array {
    if (!center.every(Number.isFinite) || !Number.isFinite(radius) || radius <= 0 || !Number.isFinite(spread)) {
      throw new Error('Collision requires a finite center and a positive sphere radius.');
    }
    const amount = Math.min(1, Math.max(0, spread));
    const count = this.rest.length / 3;
    const contact = new Uint8Array(count);
    let displaced = new Float64Array(this.rest.length);
    let hasContact = false;
    const result = this.rest.slice();
    const outside = radius * (1 + 1e-12);
    for (let i = 0; i < count; i++) {
      if (!this.project(result, 3 * i, center, radius, outside)) continue;
      hasContact = true;
      contact[i] = 1;
      for (let axis = 0; axis < 3; axis++) displaced[3 * i + axis] = result[3 * i + axis] - this.rest[3 * i + axis];
    }
    if (!hasContact || amount === 0) return result;

    // Diffuse the contact displacement a few edge rings while holding the contacts in place.
    let next = displaced.slice();
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 0; i < count; i++) {
        const neighbors = this.neighbors[i];
        if (contact[i] || !neighbors.length) continue;
        const a = 3 * i;
        next[a] = 0; next[a + 1] = 0; next[a + 2] = 0;
        const weight = amount * .8 / neighbors.length;
        for (const vertex of neighbors) {
          next[a] += weight * displaced[3 * vertex];
          next[a + 1] += weight * displaced[3 * vertex + 1];
          next[a + 2] += weight * displaced[3 * vertex + 2];
        }
      }
      [displaced, next] = [next, displaced];
    }
    for (let i = 0; i < count; i++) {
      if (contact[i]) continue;
      const a = 3 * i;
      for (let axis = 0; axis < 3; axis++) result[a + axis] += displaced[a + axis];
      this.project(result, a, center, radius, outside);
    }
    return result;
  }

  private project(positions: Float64Array, index: number, center: Vec3, radius: number, outside: number) {
    let x = positions[index] - center[0], y = positions[index + 1] - center[1], z = positions[index + 2] - center[2];
    let length = Math.hypot(x, y, z);
    if (length >= radius) return false;
    if (length <= 1e-12 * radius) {
      x = this.normals[index]; y = this.normals[index + 1]; z = this.normals[index + 2];
      length = Math.hypot(x, y, z);
      if (length === 0) { x = 0; y = 0; z = 1; length = 1; }
    }
    const scale = outside / length;
    positions[index] = center[0] + x * scale;
    positions[index + 1] = center[1] + y * scale;
    positions[index + 2] = center[2] + z * scale;
    return true;
  }
}
