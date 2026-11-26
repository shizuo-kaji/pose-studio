import { BufferAttribute, BufferGeometry, Color, EdgesGeometry, Group, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import type { Vec3 } from './viewport';

export interface BoneOverlay {
  type: 'bones';
  joints: readonly Vec3[];
  edges: readonly (readonly [number, number])[];
}

const up = new Vector3(0, 1, 0);

function boneGeometry() {
  // The two endpoints are exactly at y=0 and y=1. The widest part is
  // near the proximal joint, giving the standard directional silhouette.
  const positions = new Float32Array([
    0, 0, 0,
    0, .24, 1, 1, .24, 0, 0, .24, -1, -1, .24, 0,
    0, 1, 0,
  ]);
  const indices: number[] = [];
  for (let i = 0; i < 4; i++) {
    const a = 1 + i;
    const b = 1 + (i + 1) % 4;
    indices.push(0, b, a, 5, a, b);
  }
  const indexed = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3)).setIndex(indices);
  const outline = new EdgesGeometry(indexed);
  const surface = indexed.toNonIndexed();
  indexed.dispose();

  const shades = [0xcbb9ff, 0xede3ff, 0x9784d7, 0xb7a2fa, 0x7b69b9, 0x9685d7, 0xb09ceb, 0xccbaff];
  const colors = new Float32Array(indices.length * 3);
  for (const [face, shade] of shades.entries()) {
    const { r, g, b } = new Color(shade);
    for (let corner = 0; corner < 3; corner++) colors.set([r, g, b], 9 * face + 3 * corner);
  }
  surface.setAttribute('color', new BufferAttribute(colors, 3));
  return { surface, outline };
}

export class BoneGuide {
  readonly group = new Group();
  private readonly geometry = boneGeometry();
  private readonly body = new MeshBasicMaterial({
    vertexColors: true, transparent: true, opacity: .90, depthTest: false, depthWrite: false, toneMapped: false,
  });
  private readonly rim = new LineBasicMaterial({
    color: 0x574781, transparent: true, opacity: .72, depthTest: false, depthWrite: false, toneMapped: false,
  });
  private readonly start = new Vector3();
  private readonly direction = new Vector3();

  constructor() { this.group.visible = false; }

  update(overlay: BoneOverlay, meshRadius: number): void {
    const { joints, edges } = overlay;
    while (this.group.children.length > edges.length) {
      this.group.remove(this.group.children[this.group.children.length - 1]);
    }
    while (this.group.children.length < edges.length) {
      const part = new Group();
      const body = new Mesh(this.geometry.surface, this.body);
      const rim = new LineSegments(this.geometry.outline, this.rim);
      body.renderOrder = 6;
      rim.renderOrder = 7;
      part.add(body, rim);
      this.group.add(part);
    }

    this.group.visible = edges.length > 0;
    for (const [i, [a, b]] of edges.entries()) {
      const bone = this.group.children[i];
      const proximal = joints[a];
      const distal = joints[b];
      if (!proximal || !distal) { bone.visible = false; continue; }
      this.start.set(...proximal);
      this.direction.set(...distal).sub(this.start);
      const length = this.direction.length();
      bone.visible = Number.isFinite(length) && length > 1e-7 * meshRadius;
      if (!bone.visible) continue;

      const width = Math.min(.22 * length, .056 * meshRadius, Math.max(.09 * length, .019 * meshRadius));
      bone.position.copy(this.start);
      bone.quaternion.setFromUnitVectors(up, this.direction.multiplyScalar(1 / length));
      bone.scale.set(width, length, width);
    }
  }

  hide(): void { this.group.visible = false; }
}
