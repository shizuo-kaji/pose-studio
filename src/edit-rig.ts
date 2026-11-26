import { boxCage, boxCageFaces, insertCageVertex } from './algorithms/cage-deformation';
import { origin, point, unitScale } from './project';
import type { DeformMethod, EditablePose, EditRig, StudioHandle, StudioMesh } from './project';
import type { Vec3 } from './viewport';
import { tr } from './i18n';

const labels: Record<DeformMethod, [string, string]> = {
  arap: ['Surface ARAP', 'サーフェス ARAP'],
  dq: ['DQ Skinning', 'DQ スキニング'],
  collision: ['Collision', '衝突'],
  probe: ['Probe', 'プローブ'],
  cage: ['Cage', 'ケージ'],
  poisson: ['Poisson MLS', 'Poisson MLS'],
  flow: ['ShapeFlow', 'ShapeFlow'],
};

const help: Record<DeformMethod, [string, string]> = {
  arap: ['Move a handle to bend the surface. The solver keeps local neighborhoods close to rigid.',
    'ハンドルを動かして表面を曲げます。各点の近傍では、できるだけ元の形を保ちます。'],
  dq: ['Select a joint. Drag an arrow to move it or a ring to rotate it. Bones connect the joint positions.',
    '関節を選び、矢印で移動、リングで回転します。ボーンは関節どうしを結びます。'],
  collision: ['Drag the sphere into the mesh to push vertices out.', '球をメッシュに押し込むと、内側に入った頂点が球の外に押し出されます。'],
  probe: ['Choose a probe and drag its gizmo. The transform fades to zero at the influence radius.',
    'プローブを選んで移動・回転・拡縮します。中心から離れるほど効果が弱まり、影響半径でゼロになります。'],
  cage: ['Move a cage point to shape the surface. Add points on a face or edge for finer control.',
    'ケージの頂点を動かして形を調整します。面や辺に頂点を追加すると、細部も調整できます。'],
  poisson: ['Select a handle. Move it to pull the surface, or rotate it to turn the surrounding region.',
    'ハンドルを移動すると表面を引っ張り、回転させると周辺の向きが変わります。'],
  flow: ['Choose a target pose, then advance the flow. The source keeps its center as its shape relaxes toward the aligned target.',
    '目標ポーズを選び、進行量を動かします。元の重心を保ちながら、向きを合わせた目標の形に近づきます。'],
};

export function methodLabel(method: DeformMethod) { return tr(...labels[method]); }
export function methodHelp(method: DeformMethod) { return tr(...help[method]); }

export function methodHasRotation(method: DeformMethod) {
  return method === 'dq' || method === 'probe' || method === 'poisson';
}

export function handleAnchor(rest: Float64Array, handle: StudioHandle): Vec3 {
  return handle.anchor ?? point(rest, handle.index);
}

export function handlePosition(rest: Float64Array, handle: StudioHandle, offset: Vec3): Vec3 {
  const [x, y, z] = handleAnchor(rest, handle);
  return [x + offset[0], y + offset[1], z + offset[2]];
}

export function makeRig(method: DeformMethod, rest: Float64Array, mesh: StudioMesh): EditablePose {
  if (method === 'flow') return {
    handles: [], offsets: [], positions: rest, rig: { method, rest, flowAmount: 0, strength: 5, radius: 1, rotations: [] },
  };
  const { min, max, extreme } = bounds(rest);
  const longest = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2], .02);
  const span = { arap: 1, dq: .28, collision: .22, probe: .42, cage: 1, poisson: .60 }[method];
  const radius = longest * span;
  const strength = method === 'collision' ? .55 : 1;
  let handles: readonly StudioHandle[] = mesh.handles;
  if (method === 'cage') {
    handles = boxCage(rest).map((anchor, i) => ({
      name: `${i & 2 ? 'Upper' : 'Lower'} ${i & 1 ? 'right' : 'left'} ${i & 4 ? 'front' : 'back'}`,
      index: -i - 1,
      anchor,
      pinned: !(i & 2),
    }));
  } else if (method === 'collision') {
    handles = [{
      name: 'Collider', index: -1,
      anchor: [max[0] + radius * 1.04, min[1] * .44 + max[1] * .56, (min[2] + max[2]) / 2],
    }];
  } else if (method !== 'arap') {
    const prefix = method === 'dq' ? 'Joint' : method === 'probe' ? 'Probe' : 'Point';
    if (handles.length) {
      handles = handles.map(({ index, name, pinned }) => ({ index, name, pinned }));
    } else {
      handles = [...new Set(extreme)].map((index, i) => ({ index, name: `${prefix} ${i + 1}` }));
    }
  }
  const rig: EditRig = { method, rest, radius, strength, rotations: handles.map(() => origin) };
  if (method === 'probe') rig.scales = handles.map(() => unitScale);
  return { handles, offsets: handles.map(() => origin), positions: rest, rig };
}

export function refineCage(pose: EditablePose, faceIndex: number, barycentric: Vec3): EditablePose | undefined {
  const rig = pose.rig;
  if (rig?.method !== 'cage') return;
  const anchors = pose.handles.map(handle => handleAnchor(rig.rest, handle));
  const added = insertCageVertex(anchors, rig.cageFaces ?? boxCageFaces, faceIndex, barycentric);
  if (!added) return;
  const offset: [number, number, number] = [0, 0, 0];
  added.parents.forEach((parent, corner) => {
    for (let axis = 0; axis < 3; axis++) offset[axis] += added.weights[corner] * pose.offsets[parent][axis];
  });
  const handle = { index: -added.index - 1, name: `Cage point ${added.index + 1}`, anchor: added.anchor };
  return {
    ...pose, handles: [...pose.handles, handle], offsets: [...pose.offsets, offset],
    rig: { ...rig, cageFaces: added.triangles, rotations: [...rig.rotations, origin] },
  };
}

function bounds(positions: Float64Array) {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  const extreme: number[] = [];
  for (let i = 0; i < positions.length; i++) {
    const axis = i % 3;
    const value = positions[i];
    const index = Math.floor(i / 3);
    if (value < min[axis]) { min[axis] = value; extreme[axis] = index; }
    if (value > max[axis]) { max[axis] = value; extreme[3 + axis] = index; }
  }
  return { min, max, extreme };
}
