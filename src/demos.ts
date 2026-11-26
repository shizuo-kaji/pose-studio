export interface DemoHandle {
  name: string;
  index: number;
  pinned?: boolean;
  followers?: readonly number[];
}

export interface DemoPose {
  name: string;
  offsets: readonly (readonly [number, number, number])[];
}

export interface DemoMesh {
  id: string;
  name: string;
  description: string;
  positions: Float64Array;
  indices: Uint32Array;
  colors: Float32Array;
  handles: readonly DemoHandle[];
  poses: readonly DemoPose[];
}

type Vec3 = [number, number, number];
type Color = Vec3;
type Ring = { center: Vec3; axisA: Vec3; axisB: Vec3 };
type Section = readonly [Vec3, number, number];
type Part = { first: number; rings: number[][]; last: number };
type Patch = { lower: number; upper: number; start: number; width: number };
type Shade = (point: Vec3, angle: number, t: number) => Color;

interface Demo {
  id: string;
  name: string;
  description: string;
  build: () => DemoMesh;
}

const TAU = 2 * Math.PI;
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];
const origin: Vec3 = [0, 0, 0];

function lerp(a: number, b: number, t: number) {
  return a + (b - a) * t;
}

function smooth(a: number, b: number, value: number) {
  const t = Math.max(0, Math.min(1, (value - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function dot(a: Vec3, b: Vec3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function unit(a: Vec3): Vec3 {
  return scale(a, 1 / Math.hypot(...a));
}

function color(hex: number): Color {
  const linear = (s: number) => s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  return [linear((hex >> 16) / 255), linear(((hex >> 8) & 255) / 255), linear((hex & 255) / 255)];
}

function mix(a: Color, b: Color, t: number): Color {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

class Geometry {
  private positions: number[] = [];
  private indices: number[] = [];
  private colors: number[] = [];

  private vertex(point: Vec3, shade: Color) {
    const index = this.positions.length / 3;
    this.positions.push(...point);
    this.colors.push(...shade);
    return index;
  }

  loft(
    rings: Ring[],
    sides: number,
    start: Vec3,
    end: Vec3,
    shade: Shade,
    radiusAt?: (angle: number, t: number) => number,
    holes: readonly Patch[] = [],
    openEnd = false,
  ): Part {
    const first = this.vertex(start, shade(start, 0, 0));
    const rows = rings.map((ring, j) => {
      const t = (j + 1) / (rings.length + 1);
      return Array.from({ length: sides }, (_, i) => {
        const angle = i * TAU / sides;
        const radius = radiusAt?.(angle, t) ?? 1;
        const point = add(ring.center, add(scale(ring.axisA, radius * Math.cos(angle)), scale(ring.axisB, radius * Math.sin(angle))));
        return this.vertex(point, shade(point, angle, t));
      });
    });
    const last = this.vertex(end, shade(end, 0, 1));

    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      this.indices.push(first, rows[0][next], rows[0][i]);
      for (let j = 0; j < rows.length - 1; j++) {
        if (holes.some((p) => p.lower <= j && j < p.upper && wrap(i - p.start, sides) < p.width)) continue;
        const lower = rows[j];
        const upper = rows[j + 1];
        this.indices.push(lower[i], lower[next], upper[next], lower[i], upper[next], upper[i]);
      }
      const top = rows[rows.length - 1];
      if (!openEnd) this.indices.push(last, top[i], top[next]);
    }

    return { first, rings: rows, last };
  }

  grow(boundary: number[], rings: Ring[], end: Vec3, shade: Shade, holes: readonly Patch[] = [], phaseHint?: number): Part {
    const sides = boundary.length;
    // Pick a cyclic alignment between this opening and the new loft. The order
    // of the boundary is retained so the two surfaces share every seam edge.
    const first = rings[0];
    const candidates = Array.from({ length: sides }, (_, i) => ringPoint(first, TAU * i / sides));
    let phase = phaseHint ?? 0;
    let best = Infinity;
    for (let shift = 0; phaseHint === undefined && shift < sides; shift++) {
      let error = 0;
      for (let i = 0; i < sides; i++) {
        const vertex = boundary[i] * 3;
        const p = candidates[(i + shift) % sides];
        error += p.reduce((sum, value, axis) => sum + (this.positions[vertex + axis] - value) ** 2, 0);
      }
      if (error < best) {
        phase = shift;
        best = error;
      }
    }

    const rows = rings.map((ring, j) => Array.from({ length: sides }, (_, i) => {
      const angle = TAU * ((i + phase) % sides) / sides;
      const point = ringPoint(ring, angle);
      return this.vertex(point, shade(point, angle, (j + 1) / (rings.length + 1)));
    }));
    const last = this.vertex(end, shade(end, 0, 1));
    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      this.indices.push(boundary[i], boundary[next], rows[0][next], boundary[i], rows[0][next], rows[0][i]);
      for (let j = 0; j < rows.length - 1; j++) {
        if (holes.some((p) => p.lower <= j && j < p.upper && wrap(i - p.start, sides) < p.width)) continue;
        const lower = rows[j];
        const upper = rows[j + 1];
        this.indices.push(lower[i], lower[next], upper[next], lower[i], upper[next], upper[i]);
      }
      const top = rows[rows.length - 1];
      this.indices.push(last, top[i], top[next]);
    }
    return { first: rows[0][0], rings: rows, last };
  }

  finish(demo: Demo, handles: DemoHandle[], poses: DemoPose[], compact = false): DemoMesh {
    let positions = this.positions;
    let colors = this.colors;
    let indices = this.indices;
    if (compact) {
      const used = new Set(indices);
      const remap = new Int32Array(positions.length / 3).fill(-1);
      positions = [];
      colors = [];
      for (let i = 0; i < remap.length; i++) {
        if (!used.has(i)) continue;
        remap[i] = positions.length / 3;
        positions.push(...this.positions.slice(3 * i, 3 * i + 3));
        colors.push(...this.colors.slice(3 * i, 3 * i + 3));
      }
      indices = indices.map((index) => remap[index]);
      handles = handles.map((handle) => {
        const index = remap[handle.index];
        if (index < 0) throw new Error(`Demo handle ${handle.name} lies inside a removed surface patch.`);
        const followers = handle.followers?.map((vertex) => remap[vertex]).filter((vertex) => vertex >= 0);
        return { ...handle, index, followers };
      });
    }
    return {
      id: demo.id,
      name: demo.name,
      description: demo.description,
      positions: Float64Array.from(positions),
      indices: Uint32Array.from(indices),
      colors: Float32Array.from(colors),
      handles,
      poses,
    };
  }
}

function wrap(index: number, sides: number): number {
  return (index % sides + sides) % sides;
}

function ringPoint(ring: Ring, angle: number): Vec3 {
  return add(ring.center, add(scale(ring.axisA, Math.cos(angle)), scale(ring.axisB, Math.sin(angle))));
}

function boundary(part: Part, { lower, upper, start, width }: Patch): number[] {
  const sides = part.rings[0].length;
  const loop: number[] = [];
  const at = (row: number, column: number) => part.rings[row][wrap(column, sides)];
  for (let i = 0; i < width; i++) loop.push(at(lower, start + i));
  for (let i = lower; i < upper; i++) loop.push(at(i, start + width));
  for (let i = width; i > 0; i--) loop.push(at(upper, start + i));
  for (let i = upper; i > lower; i--) loop.push(at(i, start));
  return loop;
}

function all(part: Part): number[] {
  return Array.from({ length: part.last - part.first + 1 }, (_, i) => part.first + i);
}

function makeHandle(name: string, index: number, followers: number[] = [], pinned = false): DemoHandle {
  return { name, index, followers: [...new Set(followers)].filter((id) => id !== index), pinned };
}

function rest(handles: readonly DemoHandle[]): DemoPose {
  return { name: 'Rest', offsets: handles.map(() => origin) };
}

function horizontalRing(center: Vec3, width: number, depth: number, yaw = 0): Ring {
  return {
    center,
    axisA: [Math.sin(yaw) * depth, 0, Math.cos(yaw) * depth],
    axisB: [Math.cos(yaw) * width, 0, -Math.sin(yaw) * width],
  };
}

function ellipsoid(g: Geometry, center: Vec3, size: Vec3, yaw: number, sides: number, slices: number, shade: Shade) {
  const rings = Array.from({ length: slices - 1 }, (_, i) => {
    const latitude = Math.PI * (i + 1) / slices;
    const radius = Math.sin(latitude);
    return horizontalRing(add(center, [0, -size[1] * Math.cos(latitude), 0]), radius * size[0], radius * size[2], yaw);
  });
  return g.loft(rings, sides, add(center, [0, -size[1], 0]), add(center, [0, size[1], 0]), shade);
}

function sample(sections: readonly Section[], steps: number): Section[] {
  const result: Section[] = [];
  for (let i = 0; i < sections.length - 1; i++) {
    const [before, start, end, after] = [sections[Math.max(0, i - 1)], sections[i], sections[i + 1], sections[Math.min(sections.length - 1, i + 2)]];
    for (let j = 0; j < steps; j++) {
      const t = j / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const hermite = (a: number, b: number, c: number, d: number) => (
        (2 * t3 - 3 * t2 + 1) * b + (t3 - 2 * t2 + t) * (c - a) / 2
        + (-2 * t3 + 3 * t2) * c + (t3 - t2) * (d - b) / 2
      );
      result.push([
        [0, lerp(start[0][1], end[0][1], t), hermite(before[0][2], start[0][2], end[0][2], after[0][2])],
        Math.max(0, hermite(before[1], start[1], end[1], after[1])),
        Math.max(0, hermite(before[2], start[2], end[2], after[2])),
      ]);
    }
  }
  return [...result, sections[sections.length - 1]];
}

function sweep(sections: readonly Section[], reference: Vec3, twist?: (t: number) => number): Ring[] {
  return sections.slice(1, -1).map(([center, radiusA, radiusB], index) => {
    const t = (index + 1) / (sections.length - 1);
    const tangent = unit(add(sections[index + 2][0], scale(sections[index][0], -1)));
    const a = unit(add(reference, scale(tangent, -dot(reference, tangent))));
    const b = cross(tangent, a);
    const angle = twist?.(t) ?? 0;
    const u = add(scale(a, Math.cos(angle)), scale(b, Math.sin(angle)));
    const v = add(scale(a, -Math.sin(angle)), scale(b, Math.cos(angle)));
    return { center, axisA: scale(u, radiusA), axisB: scale(v, radiusB) };
  });
}

const penguin: Demo = {
  id: 'penguin',
  name: 'Penguin',
  description: 'A little penguin with a soft belly, flippers and an expressive tilt.',
  build: () => buildPenguin(true),
};

function buildPenguin(connected: boolean): DemoMesh {
    const g = new Geometry();
    const down = color(0x172537);
    const feather = color(0x30465a);
    const throat = color(0xfff1da);
    const bellyCream = color(0xf1dfc4);
    const sections: Section[] = [
      [[0, 0.19, -0.045], 0, 0],
      [[0, 0.28, -0.05], 0.35, 0.32],
      [[0, 0.39, -0.05], 0.47, 0.42],
      [[0, 0.54, -0.05], 0.56, 0.49],
      [[0, 0.79, -0.045], 0.70, 0.57],
      [[0, 1.08, -0.06], 0.76, 0.61],
      [[0, 1.39, -0.065], 0.74, 0.575],
      [[0, 1.64, -0.065], 0.67, 0.50],
      [[0, 1.87, -0.05], 0.61, 0.46],
      [[0, 2.06, -0.035], 0.63, 0.51],
      [[0, 2.27, -0.018], 0.68, 0.57],
      [[0, 2.49, -0.020], 0.66, 0.575],
      [[0, 2.67, -0.035], 0.57, 0.49],
      [[0, 2.83, -0.048], 0.38, 0.34],
      [[0, 2.92, -0.050], 0.19, 0.17],
      [[0, 2.95, -0.050], 0, 0],
    ];
    const bodySamples = sample(sections, 3).slice(1, -1);
    const wingPatch = [-1, 1].map((side) => ({ lower: 20, upper: 24, start: side * 12 - 3, width: 6 }));
    const footPatch = [-1, 1].map((side) => ({ lower: 1, upper: 5, start: side * 5 - 2, width: 4 }));
    const eyePatch = [-1, 1].map((side) => ({ lower: 30, upper: 33, start: side * 4 - 2, width: 4 }));
    const beakPatch = { lower: 27, upper: 29, start: -3, width: 6 };
    const bodyColor: Shade = ([x, y, z], angle) => {
      const theta = Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle)));
      const bellyWidth = 1.12 * Math.sqrt(Math.max(0, 1 - ((y - 1.10) / 0.99) ** 2));
      const belly = smooth(0.24, 0.43, y) * (1 - smooth(1.74, 1.98, y))
        * (1 - smooth(bellyWidth - 0.16, bellyWidth + 0.05, theta));
      const cheek = (1 - smooth(0.73, 1.13, Math.hypot((Math.abs(x) - 0.255) / 0.31, (y - 2.27) / 0.282)))
        * smooth(0.07, 0.24, z);
      const bib = (1 - smooth(0.78, 1.1, Math.hypot(x / 0.46, (y - 1.93) / 0.23))) * smooth(0.13, 0.34, z);
      const coat = mix(down, feather, smooth(-0.62, 0.58, z + 0.12 * y));
      return mix(coat, mix(bellyCream, throat, smooth(0.55, 2.18, y)), Math.max(belly, cheek, bib));
    };
    const body = g.loft(
      bodySamples.map(([p, width, depth]) => horizontalRing(p, width, depth)),
      connected ? 48 : 36,
      sections[0][0],
      sections[sections.length - 1][0],
      bodyColor,
      undefined,
      connected ? [...wingPatch, ...footPatch, ...eyePatch, beakPatch] : [],
    );

    const flippers: Part[] = [];
    const feet: Part[] = [];
    const face: Part[] = [];

    for (const [i, side] of [-1, 1].entries()) {
      const wingShade = color(0x283a4e);
      const wingLight = color(0x3e566d);
      const shoulder: Section[] = [
        [[side * 0.48, 1.82, -0.06], 0, 0],
        [[side * 0.54, 1.81, -0.06], 0.17, 0.12],
        [[side * 0.62, 1.77, -0.05], 0.177, 0.16],
        [[side * 0.70, 1.70, -0.03], 0.168, 0.168],
        [[side * 0.77, 1.61, -0.006], 0.154, 0.162],
        [[side * 0.84, 1.51, 0.024], 0.139, 0.154],
        [[side * 0.90, 1.41, 0.048], 0.124, 0.146],
        [[side * 0.956, 1.30, 0.063], 0.108, 0.131],
        [[side * 1.007, 1.19, 0.070], 0.092, 0.114],
        [[side * 1.047, 1.08, 0.071], 0.077, 0.093],
        [[side * 1.074, 0.990, 0.062], 0.060, 0.072],
        [[side * 1.090, 0.930, 0.049], 0.046, 0.053],
        [[side * 1.100, 0.887, 0.033], 0.032, 0.037],
        [[side * 1.105, 0.850, 0.017], 0.015, 0.019],
        [[side * 1.103, 0.842, 0.013], 0, 0],
      ];
      const wingColor: Shade = (point, angle) => mix(wingShade, wingLight, 0.55 * smooth(-0.60, 0.90, Math.cos(angle)) + 0.30 * smooth(0.88, 1.78, point[1]));
      if (connected) {
        const wing: Section[] = [
          [[side * 0.63, 1.79, -0.06], 0, 0],
          [[side * 0.74, 1.77, -0.055], 0.158, 0.124],
          [[side * 0.80, 1.70, -0.040], 0.159, 0.127],
          [[side * 0.845, 1.61, -0.010], 0.143, 0.136],
          [[side * 0.89, 1.51, 0.023], 0.135, 0.142],
          ...shoulder.slice(6),
        ];
        flippers.push(g.grow(boundary(body, wingPatch[i]), sweep(wing, Z), wing[wing.length - 1][0], wingColor));
      } else {
        flippers.push(g.loft(sweep(shoulder, Z), 16, shoulder[0][0], shoulder[shoulder.length - 1][0], wingColor));
      }

      const footBase = color(0xd85826);
      const footTop = color(0xffac51);
      const footCenter: Vec3 = [side * 0.32, 0.17, 0.23];
      const yaw = side * 0.18;
      const footRings = Array.from({ length: 8 }, (_, i) => {
        const latitude = Math.PI * (i + 1) / 9;
        const radius = Math.sin(latitude);
        return horizontalRing(add(footCenter, [0, -0.15 * Math.cos(latitude), 0]), 0.235 * radius, 0.35 * radius, yaw);
      });
      const footColor: Shade = ([, y, z]) => mix(footBase, footTop, smooth(0.02, 0.26, y + z * 0.10));
      if (connected) {
        const foot: Section[] = [
          [[side * 0.20, 0.305, 0.15], 0, 0],
          [[side * 0.255, 0.227, 0.233], 0.091, 0.127],
          [[side * 0.294, 0.172, 0.295], 0.123, 0.172],
          [[side * 0.325, 0.147, 0.356], 0.122, 0.210],
          [[side * 0.347, 0.136, 0.43], 0.109, 0.198],
          [[side * 0.362, 0.130, 0.494], 0.096, 0.165],
          [[side * 0.370, 0.126, 0.549], 0.077, 0.125],
          [[side * 0.373, 0.129, 0.586], 0.054, 0.086],
          [[side * 0.373, 0.132, 0.608], 0.027, 0.047],
          [[side * 0.374, 0.133, 0.619], 0, 0],
        ];
        feet.push(g.grow(boundary(body, footPatch[i]), sweep(foot, Y), foot[foot.length - 1][0], footColor));
      } else {
        feet.push(g.loft(footRings, 21, add(footCenter, [0, -0.15, 0]), add(footCenter, [0, 0.15, 0]), footColor,
          (theta) => 1 + 0.07 * smooth(0.4, 0.95, Math.cos(theta)) * Math.cos(12 * theta)));
      }

      const eyeCenter: Vec3 = [side * 0.287, 2.425, 0.537];
      const eyeYaw = side * 0.42;
      const eyeFront: Vec3 = [Math.sin(eyeYaw), 0, Math.cos(eyeYaw)];
      const eyeRight: Vec3 = [Math.cos(eyeYaw), 0, -Math.sin(eyeYaw)];
      const eyeshadow = color(0x352639);
      const pupil = color(0x090f1b);
      const brightPupil = color(0x26354a);
      const glint = color(0xfffaf0);
      const ghost = color(0xc1e5f6);
      if (connected) {
        const eye: Section[] = [[add(eyeCenter, scale(eyeFront, -0.045)), 0, 0]];
        for (const t of [-0.14, 0.14, 0.35, 0.52, 0.66, 0.77, 0.86, 0.92, 0.96, 0.985, 1]) {
          const radius = Math.sqrt(1 - t * t);
          eye.push([add(eyeCenter, scale(eyeFront, t * .069)), 0.123 * radius, 0.093 * radius]);
        }
        face.push(g.grow(boundary(body, eyePatch[i]), sweep(eye, Y), eye[eye.length - 1][0], (point) => {
          const delta = add(point, scale(eyeCenter, -1));
          const x = dot(delta, eyeRight);
          const y = delta[1];
          const depth = dot(delta, eyeFront);
          const feather = bodyColor(point, Math.atan2(point[0], point[2] + 0.03), 0);
          const iris = mix(mix(eyeshadow, pupil, smooth(0, 0.020, depth)), brightPupil, 0.20 * smooth(-0.08, 0.10, y));
          const base = mix(feather, iris, smooth(-0.011, 0.025, depth));
          const shine = (1 - smooth(0.015, 0.029, Math.hypot(x + 0.027, y - 0.044))) * smooth(0.036, 0.05, depth);
          const speck = (1 - smooth(0.005, 0.017, Math.hypot(x - 0.027, y + 0.029))) * smooth(0.045, 0.052, depth);
          return mix(mix(base, ghost, speck), glint, shine);
        }));
      } else {
        face.push(ellipsoid(g, eyeCenter, [0.109, 0.137, 0.066], eyeYaw, 18, 10,
          ([, y], angle) => mix(mix(eyeshadow, pupil, smooth(0.25, 0.78, Math.cos(angle))), brightPupil, 0.32 * smooth(2.36, 2.55, y))));
        const bigGlint = add(add(eyeCenter, scale(eyeFront, 0.057)), add(scale(eyeRight, -0.026), [0, 0.043, 0]));
        const smallGlint = add(add(eyeCenter, scale(eyeFront, 0.060)), add(scale(eyeRight, 0.030), [0, -0.027, 0]));
        face.push(ellipsoid(g, bigGlint, [0.031, 0.035, 0.012], eyeYaw, 10, 6, () => glint));
        face.push(ellipsoid(g, smallGlint, [0.014, 0.015, 0.009], eyeYaw, 9, 5, () => ghost));
      }
    }

    const beakSections: Section[] = [
      [[0, 2.238, 0.485], 0, 0],
      [[0, 2.232, 0.53], 0.068, 0.139],
      [[0, 2.225, 0.59], 0.096, 0.175],
      [[0, 2.218, 0.65], 0.105, 0.162],
      [[0, 2.213, 0.72], 0.099, 0.14],
      [[0, 2.203, 0.79], 0.077, 0.113],
      [[0, 2.185, 0.86], 0.048, 0.079],
      [[0, 2.168, 0.915], 0.022, 0.045],
      [[0, 2.156, 0.940], 0.009, 0.021],
      [[0, 2.151, 0.945], 0, 0],
    ];
    const beakUpper = color(0xffb457);
    const beakLower = color(0xec7425);
    const beakLine = color(0x9c422c);
    const beakColor: Shade = ([, y, z]) => {
        const lip = lerp(2.206, 2.151, smooth(0.58, 0.94, z));
        return mix(mix(beakLower, beakUpper, smooth(lip - 0.028, lip + 0.058, y)), beakLine,
          0.77 * (1 - smooth(0.003, 0.016, Math.abs(y - lip))));
    };
    const beakEnd = beakSections[beakSections.length - 1][0];
    face.push(connected
      ? g.grow(boundary(body, beakPatch), sweep(beakSections.slice(1), Y), beakEnd, beakColor)
      : g.loft(sweep(beakSections, Y), 26, beakSections[0][0], beakEnd, beakColor));

    const ground = [body.first, ...body.rings.slice(0, 3).flat(), ...feet.flatMap(all)];
    const head = [body.last, ...body.rings.filter((_, i) => bodySamples[i][0][1] >= 2.22).flat(), ...face.flatMap(all)];
    const chestRing = body.rings.findIndex((_, i) => bodySamples[i][0][1] >= 1.38);
    const faceRing = body.rings.findIndex((_, i) => bodySamples[i][0][1] >= 2.61);
    const wings = flippers.flatMap((part) => [part.first, ...part.rings.slice(0, 2).flat()]);
    const handles = [
      makeHandle('Head', body.rings[faceRing][0], head),
      makeHandle('Left flipper', flippers[0].last, connected ? flippers[0].rings.slice(-3).flat() : []),
      makeHandle('Right flipper', flippers[1].last, connected ? flippers[1].rings.slice(-3).flat() : []),
      makeHandle('Belly', body.rings[chestRing][0], wings),
      makeHandle('Feet', body.rings[2][0], ground, true),
    ];

    return g.finish(penguin, handles, [
      rest(handles),
      { name: 'Little wave', offsets: [[0.17, 0.075, 0.01], [-0.22, 0.49, 0.18], [0.17, 0.12, -0.11], [-0.03, 0.025, 0.087], origin] },
      { name: 'Curious lean', offsets: [[-0.275, -0.10, 0.215], [0.08, -0.17, 0.13], [0.07, 0.19, 0.135], [-0.11, -0.075, 0.11], origin] },
      ...(connected ? [{ name: 'Happy hop', offsets: [[0.025, 0.18, 0.025], [-0.32, 0.54, 0.04], [0.32, 0.54, 0.04], [0, 0.12, 0.04], origin] } as DemoPose] : []),
    ], connected);
}

const spiral: Demo = {
  id: 'spiral',
  name: 'Spiral',
  description: 'A twisted ribbon for exploring bends, rotation and stretch.',
  build() {
    const g = new Geometry();
    const sections: Section[] = Array.from({ length: 58 }, (_, i) => {
      const t = i / 57;
      const angle = lerp(-0.85, TAU * 0.90, t);
      const r = lerp(0.83, 0.61, t);
      const ends = Math.sqrt(smooth(0, 0.067, t) * (1 - smooth(0.935, 1, t)));
      return [[r * Math.sin(angle), 0.22 + 2.54 * t, r * Math.cos(angle)], 0.11 * ends, 0.333 * ends];
    });
    const teal = color(0x32ddbc);
    const blue = color(0x5087f8);
    const lilac = color(0xdd91f1);
    const white = color(0xc3eafc);
    const part = g.loft(sweep(sections, Y, (t) => TAU * (1.13 * t + 0.05)), 24, sections[0][0], sections[57][0],
      (_, angle, t) => mix(mix(mix(teal, blue, smooth(0.08, 0.65, t)), lilac, smooth(0.56, 0.98, t)), white,
        0.27 * smooth(0.28, 0.88, Math.sin(angle))));
    const handles = [
      makeHandle('Tip', part.last),
      makeHandle('Upper bend', part.rings[42][6]),
      makeHandle('Lower bend', part.rings[19][6]),
      makeHandle('Base', part.rings[1][6], [part.first, ...part.rings.slice(0, 3).flat()], true),
    ];
    return g.finish(spiral, handles, [
      rest(handles),
      { name: 'Open coil', offsets: [[0.33, 0.26, -0.38], [-0.33, 0.13, 0.19], [0.34, -0.08, -0.19], origin] },
      { name: 'Double bend', offsets: [[-0.22, -0.36, 0.35], [0.28, 0.02, -0.25], [0.18, 0.28, 0.18], origin] },
      { name: 'Counter twist', offsets: [[0.21, 0.27, 0.34], [0.13, -0.04, 0.17], [-0.26, 0.10, -0.16], origin] },
    ]);
  },
};

const sprout: Demo = {
  id: 'sprout',
  name: 'Sprout',
  description: 'A ceramic planter with a stem and a pair of broad, flexible leaves.',
  build: () => buildSprout(true),
};

function buildSprout(connected: boolean): DemoMesh {
    const g = new Geometry();
    const potShade = color(0x8f555e);
    const potLight = color(0xebab9d);
    const potLip = color(0xf0b4a9);
    const soil = color(0x432e39);
    const potSections: Section[] = [
      [[0, 0.08, 0], 0, 0], [[0, 0.08, 0], 0.41, 0.40], [[0, 0.11, 0], 0.46, 0.45],
      [[0, 0.22, 0], 0.49, 0.48], [[0, 0.43, 0], 0.55, 0.54], [[0, 0.65, 0], 0.61, 0.60],
      [[0, 0.72, 0], 0.65, 0.64], [[0, 0.78, 0], 0.65, 0.64], [[0, 0.81, 0], 0.62, 0.61],
      [[0, 0.81, 0], 0.55, 0.54], [[0, 0.76, 0], 0.52, 0.51], [[0, 0.72, 0], 0.50, 0.49],
      [[0, 0.70, 0], 0.40, 0.39], [[0, 0.70, 0], 0.17, 0.16], [[0, 0.70, 0], 0, 0],
    ];
    const pot = g.loft(potSections.slice(1, -1).map(([p, w, d]) => horizontalRing(p, w, d)), 34,
      potSections[0][0], potSections[potSections.length - 1][0],
      (point, _angle, t) => {
        const ceramic = mix(mix(potShade, potLight, smooth(0.08, 0.71, point[1])), potLip, smooth(0.69, 0.79, point[1]));
        return mix(ceramic, soil, smooth(0.73, 0.79, t));
      }, undefined, [], connected);

    const forest = color(0x338a67);
    const spring = color(0x83cb72);
    const vein = color(0xc0e08e);
    const stalk: Section[] = Array.from({ length: 26 }, (_, i) => {
      const t = i / 25;
      const width = lerp(0.082, 0.050, t);
      return [[0.13 * Math.sin(4.7 * t), 0.66 + 1.69 * t, 0.08 * Math.sin(3.4 * t)], width, width];
    });
    const stemColor: Shade = (_, angle, t) => (
      mix(forest, spring, 0.64 * t + 0.29 * smooth(-0.50, 1, Math.cos(angle)))
    );
    const leafPatch = [
      { lower: 9, upper: 13, start: -11, width: 5 },
      { lower: 14, upper: 18, start: 6, width: 5 },
    ];
    const stemRings = sweep(stalk, Z);
    const stem = connected
      ? g.grow(pot.rings[pot.rings.length - 1], stemRings, stalk[25][0], stemColor, leafPatch, 0)
      : g.loft(stemRings, 15, stalk[0][0], stalk[25][0], stemColor);
    const leaves: Part[] = [];
    for (const [i, side] of [-1, 1].entries()) {
      const start = side === -1 ? stalk[12][0] : stalk[17][0];
      const leaf: Section[] = Array.from({ length: 23 }, (_, i) => {
        const t = i / 22;
        const profile = Math.sin(Math.PI * t) ** 0.90;
        return [[start[0] + side * 1.18 * t, start[1] + 0.57 * t + 0.23 * Math.sin(Math.PI * t), start[2] + 0.21 * t],
          0.065 * profile, 0.305 * profile];
      });
      const leafColor: Shade = (_point, angle, t) => {
        const tint = mix(forest, spring, 0.59 * smooth(0.02, 0.52, t) + 0.35 * smooth(-0.5, 0.9, Math.cos(angle)));
        return mix(tint, vein, 0.68 * smooth(0.91, 1, Math.cos(angle)) * (1 - smooth(0.44, 0.97, t)));
      };
      if (connected) {
        const shoot: Section[] = [
          leaf[0],
          [add(start, [side * 0.103, 0.010, 0.004]), 0.036, 0.065],
          [add(start, [side * 0.156, 0.036, 0.019]), 0.044, 0.071],
          [add(start, [side * 0.201, 0.082, 0.040]), 0.048, 0.084],
          [add(start, [side * 0.247, 0.145, 0.049]), 0.054, 0.108],
          [add(start, [side * 0.281, 0.197, 0.055]), 0.057, 0.132],
          [add(start, [side * 0.305, 0.252, 0.058]), 0.060, 0.153],
          ...leaf.slice(6),
        ];
        leaves.push(g.grow(boundary(stem, leafPatch[i]), sweep(shoot, Z), leaf[22][0], leafColor));
      } else {
        leaves.push(g.loft(sweep(leaf, Z), 18, leaf[0][0], leaf[22][0], leafColor));
      }
    }

    const root = [...all(pot), stem.first, ...stem.rings.slice(0, 3).flat()];
    const leafAttachments = leaves.map((part, i) => [part.first, ...part.rings.slice(0, 3).flat(), ...stem.rings[i === 0 ? 11 : 16]]);
    const handles = [
      makeHandle('Left leaf', leaves[0].last, connected ? leaves[0].rings.slice(-2).flat() : []),
      makeHandle('Right leaf', leaves[1].last, connected ? leaves[1].rings.slice(-2).flat() : []),
      makeHandle('Left fork', stem.rings[11][0], leafAttachments[0]),
      makeHandle('Right fork', stem.rings[16][0], leafAttachments[1]),
      makeHandle('Stem', stem.last),
      makeHandle('Pot', pot.rings[5][0], root, true),
    ];
    return g.finish(sprout, handles, [
      rest(handles),
      { name: 'Sunward', offsets: [[0.26, 0.44, 0.11], [0.21, 0.32, -0.08], [0.095, 0.07, 0], [0.16, 0.09, 0.04], [0.29, 0.16, 0.08], origin] },
      { name: 'Breeze', offsets: [[-0.23, -0.25, 0.173], [-0.25, 0.07, 0.25], [-0.12, -0.035, 0.02], [-0.20, 0.055, 0.12], [-0.42, -0.12, 0.15], origin] },
      ...(connected ? [{ name: 'New growth', offsets: [[-0.18, 0.34, -0.18], [0.14, 0.44, 0.19], [-0.09, 0.10, -0.045], [0.09, 0.13, 0.08], [0.04, 0.28, -0.10], origin] } as DemoPose] : []),
    ], connected);
}

/** The original authored topology is kept available for projects made before the sample meshes were joined. */
export function legacyDemo(id: string): DemoMesh | undefined {
  if (id === penguin.id) return buildPenguin(false);
  if (id === sprout.id) return buildSprout(false);
}

export const demos: readonly Demo[] = [penguin, spiral, sprout];
