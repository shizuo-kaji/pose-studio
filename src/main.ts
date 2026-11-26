import './style.css';
import { jointBones } from './algorithms/joint-bones';
import { demos, legacyDemo } from './demos';
import { BlendPad } from './blend-pad';
import { TransportSession } from './transport-session';
import type { TransportShape } from './transport-session';
import { exportPointCloudObj } from './point-cloud-io';
import { halfTurn, linearReference } from './study';
import type { DemoMesh } from './demos';
import { handleAnchor, handlePosition, makeRig, methodHasRotation, methodHelp, methodLabel, refineCage } from './edit-rig';
import { Engine } from './engine';
import type { BlendMethod } from './engine';
import { errorText } from './error-i18n';
import { icon } from './icons';
import { getLocale, handleName, meshDescription, meshName, poseName, setLocale, tr } from './i18n';
import { applyStaticLocale } from './static-i18n';
import { controlName, exampleType, numberText, percentText } from './main-i18n';
import {
  exportObj, importObj, lastProject, origin, persistProject, point, unitScale,
  restoreImports, restoreProject, restoreLegacySamples, toConstraints,
} from './project';
import type { DeformMethod, EditablePose, Pose, Project, StudioHandle, StudioMesh } from './project';
import { probeScaleMin, probeScaleMax, Thumbnails, Viewport } from './viewport';
import type { HandleGizmoMode, HandleTransform, Vec3 } from './viewport';

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const button = (id: string) => element<HTMLButtonElement>(id);
const input = (id: string) => element<HTMLInputElement>(id);
const axisInputs = ['offset-x', 'offset-y', 'offset-z'].map(input);
const rotationInputs = ['rotation-x', 'rotation-y', 'rotation-z'].map(input);
const scaleInputs = ['scale-x', 'scale-y', 'scale-z'].map(input);
const handleModes = ['move', 'rotate', 'scale'] as const;
const handleToolKeys: Partial<Record<string, HandleGizmoMode>> = { w: 'move', e: 'rotate', r: 'scale' };
const deformSelect = element<HTMLSelectElement>('deform-method');
const weightModeSelect = element<HTMLSelectElement>('weight-mode');
const flowTargetSelect = element<HTMLSelectElement>('flow-target');
const flowAmountInput = input('flow-amount');
const flowAttractionInput = input('flow-attraction');
const blendSelect = element<HTMLSelectElement>('blend-method');
const exampleList = element('example-list');
const handleList = element('handle-list');
const poseList = element('pose-list');
const timelineInput = input('timeline-range');
const dialog = element<HTMLDialogElement>('pose-dialog');
const modeDeform = button('mode-deform');
const modeInterpolate = button('mode-interpolate');
const saveButton = button('save-pose');
const engine = new Engine();

document.querySelectorAll<HTMLElement>('[data-icon]').forEach(target => {
  target.insertAdjacentHTML('afterbegin', icon(target.dataset.icon!));
});

const cachedMeshes: StudioMesh[] = demos.map(demo => demo.build());
const projects = new Map<string, Project>();
const previewImages = { tile: new WeakMap<Float64Array, string>(), pose: new WeakMap<Float64Array, string>() };
const poseButtons = new Map<string, HTMLButtonElement>();
const rigKeys = new WeakMap<object, number>();
const mixWeights = new Map<string, number>();
let highestRigKey = 0;

type BlendPose = Pick<Pose, 'name' | 'id' | 'positions' | 'automaticName'>;
type Mode = 'deform' | 'interpolate';
interface RotationStudy {
  poses: BlendPose[];
  previous: { mode: Mode; method: BlendMethod; time: number; difference: boolean };
}
let viewport: Viewport | null = null;
let thumbnails: Thumbnails | null = null;
let project: Project | null = null;
let draft: EditablePose | null = null;
let selectedHandle: number | null = null;
let mode: Mode = 'deform';
let blendMethod: BlendMethod = 'shape';
let study: RotationStudy | null = null;
let difference = false;
let peeking = false;
let shownCollapsed = false;
let shownReference: (() => Float64Array) | undefined;
let referenceCache: Float64Array | undefined;
let blendContext = 0;
let shown: Float64Array | null = null;
let addingHandle = false;
let handleTool: HandleGizmoMode = 'move';
let initializing = false;
let editing = false;
let previewPending = false;
let wireframe = false;
let sceneRevision = 0;
let calculationRevision = 0;
let playing = false;
let frameRequest = 0;
let timeline = 0;
let draggingFrom: EditablePose | null = null;
let flowScrubFrom: EditablePose | null = null;
let flowPointer: number | null = null;
let flowPointerCancelled = false;
let flowKey: string | null = null;
let undo: EditablePose[] = [];
let redo: EditablePose[] = [];
let activeCalculation = false;
let nextCalculation: (() => Promise<void>) | null = null;
let currentStatus: { message: string | (() => string); error: boolean } = { message: '', error: false };
let transportErrorStatus: typeof currentStatus | null = null;
let suggestedPoseNumber: number | null = null;

function inTransport() { return mode === 'interpolate' && blendMethod === 'transport'; }

const transportPad = new BlendPad(element('transport-pad'), weights => transport.setWeights(weights), 'shapes');
const transport: TransportSession = new TransportSession(engine, (points, frame, colors, framingEndpoints) => {
  if (!inTransport()) return;
  viewport?.showParticles(points, frame, colors, framingEndpoints);
  if (currentStatus === transportErrorStatus) status('');
  transportErrorStatus = null;
  refreshTransportFeedback();
  refreshExport();
}, error => {
  reportError(error);
  transportErrorStatus = currentStatus;
}, {
  update(shapes, weights, disabled) {
    transportPad.update(shapes, weights);
    transportPad.setDisabled(disabled);
  },
  modeChanged: refreshTransportLayout,
});

const blendPad = new BlendPad(element('blend-pad'), weights => {
  if (!project || initializing || mode !== 'interpolate' || blendMethod !== 'nway') return;
  blendPoses().forEach((pose, index) => mixWeights.set(pose.id, 100 * weights[index]));
  previewMix();
});

function blendPoses(): readonly BlendPose[] {
  return study?.poses ?? project?.poses ?? [];
}

try {
  viewport = new Viewport(element('viewport'), {
    pick: addHandle, select: selectHandle,
    dragStart: beginHandleDrag, drag: dragHandle, dragEnd: finishHandleDrag,
    gizmoDragStart: beginHandleDrag, gizmoDrag: dragGizmo, gizmoDragEnd: finishHandleDrag,
    pickCage: hit => addCagePoint(hit.faceIndex, hit.barycentric),
  });
} catch {
  const error = element('viewport-error');
  error.hidden = false;
  refreshMeshInfo();
}
try {
  if (viewport) thumbnails = new Thumbnails();
} catch {
  thumbnails = null;
}

function status(message: string | (() => string), error = false) {
  currentStatus = { message, error };
  refreshStatus();
}

function refreshStatus() {
  const node = element('status');
  const { message, error } = currentStatus;
  node.textContent = typeof message === 'function' ? message() : message;
  node.dataset.kind = error ? 'error' : 'info';
}

function reportError(error: unknown) {
  status(() => error instanceof Error ? errorText(error.message, getLocale())
    : tr('Geometry calculation failed.', '形状の計算に失敗しました。'), true);
}

function displayedPoseName(pose: BlendPose, meshId = project?.mesh.id ?? ''): string {
  return poseName(meshId, pose);
}

function imageFor(mesh: StudioMesh, positions: Float64Array, framing: 'tile' | 'pose' = 'pose') {
  const cache = previewImages[framing];
  let data = cache.get(positions);
  if (!data && thumbnails) {
    try {
      data = thumbnails.capture(positions, mesh.indices, mesh.colors, framing);
      cache.set(positions, data);
    } catch {
      thumbnails = null;
    }
  }
  return data;
}

function imageElement(data: string | undefined, className: string, placeholder: string) {
  if (data) {
    const image = document.createElement('img');
    image.src = data;
    image.alt = '';
    image.draggable = false;
    return image;
  }
  const fallback = document.createElement('span');
  fallback.className = className;
  fallback.setAttribute('aria-hidden', 'true');
  fallback.innerHTML = icon(placeholder);
  return fallback;
}

function renderExamples() {
  const saved = [...projects.values()].filter(({ mesh }) => mesh.sourceSpace || mesh.id.startsWith('legacy-')).map(({ mesh }) => mesh);
  const meshes = [...cachedMeshes, ...saved];
  exampleList.replaceChildren(...meshes.map(mesh => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'example-card';
    card.dataset.mesh = mesh.id;
    card.setAttribute('aria-pressed', String(project?.mesh.id === mesh.id));
    const text = document.createElement('span');
    const name = document.createElement('span');
    name.className = 'example-name';
    name.textContent = meshName(mesh);
    const type = document.createElement('span');
    type.className = 'example-type';
    type.textContent = exampleType(mesh.id);
    text.append(name, type);
    card.append(imageElement(imageFor(mesh, mesh.positions, 'tile'), 'example-placeholder', mesh.sourceSpace ? 'file' : 'box'), text);
    card.addEventListener('click', () => {
      if (editing || initializing || mesh.id === project?.mesh.id) return;
      void openProject(mesh);
    });
    return card;
  }));
}

function renderPoses() {
  const poses = blendPoses();
  poseButtons.clear();
  poseList.replaceChildren(...poses.map((pose, index) => {
    const card = document.createElement('button');
    card.type = 'button';
    card.disabled = inTransport();
    card.className = 'pose-card';
    card.dataset.pose = pose.id;
    const name = document.createElement('span');
    name.className = 'pose-name';
    const label = document.createElement('span');
    label.textContent = displayedPoseName(pose);
    const number = document.createElement('span');
    number.className = 'pose-corner';
    number.textContent = numberText(index + 1);
    name.innerHTML = icon('keyframe');
    const share = document.createElement('span');
    share.className = 'pose-share';
    name.append(number, label, share);
    card.append(imageElement(imageFor(project!.mesh, pose.positions), 'pose-image', 'box'), name);
    card.addEventListener('click', () => activatePose(pose.id));
    poseButtons.set(pose.id, card);
    return card;
  }));
  element('pose-count').textContent = numberText(poses.length);
  element('poses-title').textContent = study ? tr('Half-turn study', '半回転の実験') : tr('Saved poses', '保存したポーズ');
  button('close-study').hidden = !study;
  const prompt = element('study-prompt');
  prompt.hidden = !study;
  prompt.textContent = study ? tr(
    'At 50%, Linear brings every vertex onto the turn axis. Switch methods at the same instant to see which ones keep the silhouette.',
    '線形補間の 50% では、すべての頂点が回転軸上に重なります。同じ時点で補間法を切り替えると、輪郭の保たれ方を比較できます。',
  ) : '';
  refreshPoseSelection();
  if (mode === 'interpolate' && blendMethod === 'nway') renderBlendWeights();
}

function refreshPoseSelection() {
  if (!project) return;
  const poses = blendPoses();
  const mixing = mode === 'interpolate' && blendMethod === 'nway';
  const total = mixing ? poses.reduce((sum, p) => sum + (mixWeights.get(p.id) ?? 0), 0) : 0;
  const weighted = mixing ? poses.filter(pose => (mixWeights.get(pose.id) ?? 0) > 0) : [];
  const active = mode === 'deform'
    ? project.selected
    : blendMethod === 'nway'
      ? weighted.length === 1 ? weighted[0].id : null
      : Math.abs(timeline - Math.round(timeline)) < 1e-7 ? poses[Math.round(timeline)]?.id : null;
  for (const [id, card] of poseButtons) {
    if (inTransport()) card.removeAttribute('aria-pressed');
    else card.setAttribute('aria-pressed', String(id === active));
    card.classList.toggle('weighted', mixing);
    const share = total ? 100 * (mixWeights.get(id) ?? 0) / total : 0;
    card.style.setProperty('--weight', `${share}%`);
    card.querySelector<HTMLElement>('.pose-share')!.textContent = mixing ? percentText(Math.round(share)) : '';
  }
}

function renderHandles() {
  const handles = draft?.handles ?? [];
  if (!handles.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    const name = controlName(currentMethod());
    empty.textContent = tr(`Use Add ${name}, then click the mesh.`, `「${name}を追加」を選び、メッシュをクリックします。`);
    handleList.replaceChildren(empty);
  } else {
    handleList.replaceChildren(...handles.map(handle => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'handle-row';
      row.dataset.handle = String(handle.index);
      row.setAttribute('aria-pressed', String(handle.index === selectedHandle));
      const dot = document.createElement('span');
      dot.className = handle.pinned ? 'handle-dot pinned' : 'handle-dot';
      const title = document.createElement('span');
      title.className = 'handle-title';
      title.textContent = handleName(project?.mesh.id ?? '', handle);
      const kind = document.createElement('span');
      kind.className = 'handle-kind';
      kind.textContent = handle.pinned ? tr('Fixed', '固定') : tr('Move', '可動');
      row.append(dot, title, kind);
      row.addEventListener('click', () => selectHandle(handle.index));
      return row;
    }));
  }
  updateOffsetFields();
  updateMarkers();
  setViewportHint();
  refreshControls();
  revealSelectedHandle();
}

function updateMarkers() {
  if (!viewport || !project || !draft || mode !== 'deform') {
    viewport?.setHandles([], null);
    viewport?.setRigOverlay(null);
    viewport?.setHandleGizmo(null);
    return;
  }
  const rest = draft.rig?.rest ?? project.mesh.positions;
  const offsets = draft.offsets;
  const markers = draft.handles.map((handle, i) => ({
    ...handle,
    name: handleName(project!.mesh.id, handle),
    position: handlePosition(rest, handle, offsets[i]),
  }));
  viewport.setHandles(markers, selectedHandle);
  const i = selectedIndex();
  const { rig } = draft;
  viewport.setHandleGizmo(rig && methodHasRotation(rig.method) && !addingHandle && i >= 0 && !markers[i].pinned ? {
    index: markers[i].index, mode: activeHandleTool(rig.method), position: markers[i].position,
    rotation: rig.rotations[i], scale: rig.scales?.[i] ?? unitScale,
  } : null);
  if (draft.rig?.method === 'dq') {
    viewport.setRigOverlay({
      type: 'bones', joints: markers.map(marker => marker.position),
      edges: jointBones(project.mesh.id, rest, project.mesh.indices, draft.handles),
    });
  } else if (draft.rig?.method === 'cage') {
    viewport.setRigOverlay({ type: 'cage', corners: markers.map(marker => marker.position), triangles: draft.rig.cageFaces, addVertex: addingHandle });
  } else if (draft.rig?.method === 'collision' && markers[0]) {
    viewport.setRigOverlay({ type: 'sphere', center: markers[0].position, radius: draft.rig.radius });
  } else viewport.setRigOverlay(null);
}

function currentMethod() { return draft?.rig?.method ?? 'arap'; }

function activeHandleTool(method: DeformMethod): HandleGizmoMode {
  if (!methodHasRotation(method) || (handleTool === 'scale' && method !== 'probe')) return 'move';
  return handleTool;
}

function selectedIndex() {
  return draft?.handles.findIndex(handle => handle.index === selectedHandle) ?? -1;
}

function updateOffsetFields() {
  const i = selectedIndex();
  const offset = draft?.offsets[i];
  const rotation = offset ? draft?.rig?.rotations[i] ?? origin : undefined;
  const scale = offset ? draft?.rig?.scales?.[i] ?? unitScale : undefined;
  const disabled = !offset || Boolean(draft?.handles[i].pinned) || initializing || editing || Boolean(draggingFrom);
  for (const [axis, field] of axisInputs.entries()) {
    if (document.activeElement !== field) field.value = offset ? String(Number(offset[axis].toFixed(3))) : '';
    field.disabled = disabled;
  }
  for (const [axis, field] of rotationInputs.entries()) {
    if (document.activeElement !== field) field.value = rotation ? String(Number(rotation[axis].toFixed(2))) : '';
    field.disabled = disabled;
  }
  for (const [axis, field] of scaleInputs.entries()) {
    if (document.activeElement !== field) field.value = scale ? String(Number(scale[axis].toFixed(3))) : '';
    field.disabled = disabled;
  }
  const pinned = Boolean(draft?.handles[i]?.pinned);
  const name = controlName(currentMethod());
  const action = pinned ? tr(`Unpin ${name}`, '固定を解除') : tr(`Pin ${name}`, `${name}を固定`);
  button('pin-handle').setAttribute('aria-pressed', String(pinned));
  button('pin-handle').setAttribute('aria-label', action);
  button('pin-handle').title = action;
}

function setViewportHint() {
  const method = currentMethod();
  const name = controlName(method);
  const count = draft?.handles.length ?? 0;
  const hint = element('viewport-hint');
  hint.hidden = mode === 'interpolate';
  button('peek-linear').hidden = mode !== 'interpolate' || inTransport();
  hint.classList.toggle('is-important', addingHandle);
  hint.textContent = mode === 'interpolate'
    ? blendMethod === 'nway' ? tr('Drag inside the pose mixer', 'ポーズミキサー内をドラッグ')
      : tr('Scrub the timeline to preview', 'タイムラインを動かしてプレビュー')
    : method === 'flow' ? flowTarget()
      ? tr('Move the flow slider toward the target pose', '進行度を動かして目標ポーズに近づけます')
      : tr('Save another pose to use as the target', '目標に使う別のポーズを保存してください')
    : addingHandle ? method === 'cage' ? tr('Click a cage face or edge · Esc to cancel', 'ケージの面か辺をクリック · Esc で中止')
      : tr(`Click the mesh to add a ${name}`, `メッシュをクリックして${name}を追加`)
      : method === 'collision' ? tr('Drag the sphere into the mesh', '球をドラッグしてメッシュに押し込む')
        : method === 'cage' ? tr('Drag a cage point', 'ケージ頂点をドラッグ')
          : !count ? tr(`Add a ${name} to begin`, `${name}を追加`)
            : methodHasRotation(method) ? draft?.handles[selectedIndex()]?.pinned || selectedIndex() < 0
              ? tr(`Select a movable ${name}`, `可動の${name}を選択`)
              : {
                move: tr(`Drag an axis to move the ${name}`, `軸をドラッグして${name}を移動`),
                rotate: tr(`Drag a ring to rotate the ${name}`, `リングをドラッグして${name}を回転`),
                scale: tr('Drag an axis cube, or the center for uniform scale', '軸のキューブで軸別、中央で均等に拡縮'),
              }[activeHandleTool(method)]
              : tr('Drag a handle to shape the mesh', 'ハンドルをドラッグしてメッシュを変形');
}

function refreshControls() {
  const unavailable = !project || initializing;
  const busy = editing || Boolean(draggingFrom) || Boolean(flowScrubFrom);
  const findingPosition = selectedIndex() < 0;
  const method = currentMethod();
  const name = controlName(method);
  modeDeform.disabled = unavailable || busy;
  modeInterpolate.disabled = unavailable || busy;
  const cage = method === 'cage';
  const add = button('add-handle');
  add.disabled = unavailable || busy || !viewport || method === 'collision' || method === 'flow';
  const addLabel = tr(`Add ${name}`, `${name}を追加`);
  add.title = cage ? tr('Add a point on the cage', 'ケージ表面に点を追加') : addLabel;
  add.setAttribute('aria-label', addLabel);
  element('add-cage-label').hidden = !cage;
  element('handles-title').textContent = controlName(method, true);
  button('pin-handle').disabled = unavailable || busy || findingPosition;
  button('remove-handle').disabled = unavailable || busy || findingPosition || cage || method === 'collision';
  button('restore-pose').disabled = unavailable || busy || draft === activePose();
  button('undo').disabled = unavailable || busy || !undo.length;
  button('redo').disabled = unavailable || busy || !redo.length;
  refreshExport();
  saveButton.disabled = unavailable || busy;
  const canInterpolate = !unavailable && blendPoses().length > 1;
  button('play').disabled = !canInterpolate;
  timelineInput.disabled = !canInterpolate;
  blendSelect.disabled = unavailable;
  blendPad.setDisabled(unavailable || !canInterpolate);
  const particles = inTransport();
  button('open-study').hidden = particles;
  button('open-study').disabled = unavailable || busy || particles;
  button('open-study').setAttribute('aria-pressed', String(Boolean(study)));
  button('open-mixer').disabled = unavailable || busy;
  button('open-mixer').setAttribute('aria-pressed', String(mode === 'interpolate' && blendMethod === 'nway' && !study));
  button('difference').disabled = unavailable || !viewport || particles;
  for (const card of poseButtons.values()) card.disabled = unavailable || particles || (mode === 'deform' && busy);
  button('wireframe').disabled = !viewport || unavailable || particles;
  button('frame-view').disabled = !viewport || unavailable;
  refreshRigFields(method, unavailable || busy);
  updateOffsetFields();
}

function refreshRigFields(method: DeformMethod, disabled: boolean) {
  element('deform-inspector').classList.toggle('is-advanced', method !== 'arap');
  deformSelect.value = method;
  deformSelect.disabled = disabled;
  const flow = method === 'flow';
  element('flow-controls').hidden = !flow;
  element('handles-header').hidden = flow;
  handleList.hidden = flow;
  element('handle-transform').hidden = flow;
  if (flow) refreshFlowFields(disabled);
  const help = element('deformer-help');
  help.textContent = methodHelp(method);
  help.hidden = !help.textContent;
  const hasGizmo = methodHasRotation(method);
  element('weight-mode-field').hidden = !hasGizmo;
  weightModeSelect.disabled = disabled;
  weightModeSelect.value = draft?.rig?.weightMode ?? 'euclidean';
  element('weight-mode-help').textContent = weightModeSelect.value === 'laplacian'
    ? tr('Influence spreads along connected faces.', 'つながった面に沿って影響が広がります。')
    : tr('Influence follows straight-line distance to each handle.', 'ハンドルからの直線距離で影響が決まります。');
  const activeTool = activeHandleTool(method);
  element('handle-tools').hidden = !hasGizmo || mode !== 'deform';
  button('handle-scale').hidden = method !== 'probe';
  for (const tool of handleModes) {
    const control = button('handle-' + tool);
    control.setAttribute('aria-pressed', String(tool === activeTool));
    control.disabled = disabled;
  }
  element('offset-axes').hidden = activeTool !== 'move';
  element('transform-heading').textContent = {
    move: tr('Offset', '移動量'), rotate: tr('Rotation (°)', '回転角 (°)'), scale: tr('Local scale (×)', 'ローカル倍率 (×)'),
  }[activeTool];
  element('rotation-controls').hidden = activeTool !== 'rotate';
  element('scale-axes').hidden = activeTool !== 'scale';
  const useRadius = method !== 'arap' && method !== 'cage' && !flow;
  element('rig-controls').hidden = !useRadius;
  element('strength-field').hidden = method === 'dq';
  element('radius-label').textContent = method === 'collision' ? tr('Collider radius', '衝突球の半径') : tr('Influence radius', '影響半径');
  element('strength-label').textContent = method === 'collision' ? tr('Spread', '広がり') : tr('Strength', '強度');
  for (const [id, name] of [['rig-radius', 'radius'], ['rig-strength', 'strength']] as const) {
    const field = input(id);
    const value = draft?.rig?.[name];
    if (document.activeElement !== field || disabled) field.value = value === undefined ? '' : String(Number(value.toFixed(3)));
    field.disabled = disabled;
  }
}

function flowTargets() {
  return project?.poses.filter(pose => pose.id !== project?.selected) ?? [];
}

function flowTarget() {
  const poses = flowTargets();
  return poses.find(pose => pose.id === draft?.rig?.flowTarget) ?? poses[0];
}

function refreshFlowFields(disabled: boolean) {
  const poses = flowTargets();
  const entries = poses.length ? poses.map(pose => [pose.id, displayedPoseName(pose)]) : [
    ['', tr('Save another pose first', '先に別のポーズを保存')],
  ];
  if (entries.length !== flowTargetSelect.options.length || entries.some(([id, label], i) => {
    const option = flowTargetSelect.options[i];
    return option.value !== id || option.textContent !== label;
  })) {
    flowTargetSelect.replaceChildren(...entries.map(([id, label]) => {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = label;
      return option;
    }));
  }
  flowTargetSelect.value = flowTarget()?.id ?? '';
  flowTargetSelect.disabled = disabled || !poses.length;
  const amount = draft?.rig?.flowAmount ?? 0;
  flowAmountInput.value = String(amount);
  const percent = percentText(Math.round(100 * amount));
  element<HTMLOutputElement>('flow-percent').value = percent;
  flowAmountInput.setAttribute('aria-valuetext', percent);
  flowAmountInput.disabled = !poses.length || (disabled && !flowScrubFrom);
  if (document.activeElement !== flowAttractionInput || disabled) {
    flowAttractionInput.value = String(draft?.rig?.strength ?? 5);
  }
  flowAttractionInput.disabled = disabled || !poses.length;
  if (mode === 'deform') setViewportHint();
}
function refreshExport() {
  button('export-button').disabled = !project || initializing || editing || previewPending || !(inTransport() ? transport.displayed : shown);
}

function activePose() {
  return project?.poses.find(pose => pose.id === project?.selected);
}

function showPositions(positions: Float64Array, reference?: () => Float64Array, collapsed = false) {
  shown = positions;
  shownCollapsed = collapsed;
  shownReference = reference;
  referenceCache = undefined;
  paintPreview();
}

function paintPreview() {
  if (!shown) return;
  const peek = button('peek-linear');
  peek.disabled = !viewport || !shownReference || initializing;
  const held = peeking && !peek.disabled && mode === 'interpolate';
  const geometry = held ? (referenceCache ??= shownReference!()) : shown;
  viewport?.updatePositions(geometry);
  viewport?.setCollapsedGuide(shownCollapsed || (held && study) ? geometry : null);
  peek.setAttribute('aria-pressed', String(held));
  refreshPeekText();
  refreshDifference();
}

function refreshPeekText() {
  const peek = button('peek-linear');
  peek.textContent = peek.getAttribute('aria-pressed') === 'true' ? tr('Showing linear', '線形補間を表示中')
    : tr('Hold for linear', '長押しで線形補間');
}

function setPeek(held: boolean) {
  if (peeking === held) return;
  peeking = held;
  paintPreview();
}

function refreshDifference() {
  const key = element('difference-key');
  key.hidden = true;
  const toggle = button('difference');
  toggle.setAttribute('aria-pressed', String(difference));
  if (!viewport) return;
  if (!difference || !shown || !project || peeking || inTransport()) {
    viewport.clearComparison();
    return;
  }
  const deforming = mode === 'deform';
  const reference = deforming ? draft?.rig?.rest ?? project.mesh.positions : (referenceCache ??= shownReference?.());
  if (!reference) {
    viewport.clearComparison();
    return;
  }
  const scale = study ? 30 : deforming ? 15 : 3;
  const metrics = viewport.setComparison(shown, reference, input('baseline-wire').checked, scale);
  if (!metrics) return;
  key.hidden = false;
  element('difference-title').textContent = deforming ? tr('Distance from bind shape', '変形前の形状との差')
    : tr('Distance from linear blend', '線形補間との差');
  const cap = percentText(scale);
  element('difference-scale').textContent = tr(`${cap}+ of mesh diagonal`, `メッシュの対角長の ${cap} 以上`);
  const rms = percentText(metrics.rmsPercent, 2);
  const max = percentText(metrics.maxPercent, 2);
  element('difference-metrics').textContent = tr(`RMS ${rms} · Max ${max}`, `RMS ${rms} · 最大 ${max}`);
}

function cancelCalculations() {
  blendContext++;
  calculationRevision++;
  nextCalculation = null;
  previewPending = false;
  refreshExport();
}

function schedule(
  compute: () => Promise<Float64Array[]>,
  accept: (result: Float64Array) => void,
  failed?: () => void,
  intermediate?: (result: Float64Array) => void,
) {
  const revision = ++calculationRevision;
  nextCalculation = async () => {
    try {
      const [result] = await compute();
      if (revision === calculationRevision) accept(result);
      else intermediate?.(result);
    } catch (error) {
      if (revision === calculationRevision) {
        failed?.();
        reportError(error);
      }
    }
  };
  void runQueuedWork();
}

async function runQueuedWork() {
  if (activeCalculation) return;
  activeCalculation = true;
  try {
    while (nextCalculation) {
      const work = nextCalculation;
      nextCalculation = null;
      await work();
    }
  } finally {
    activeCalculation = false;
  }
}

function refreshTransportFeedback() {
  const stats = transport.stats;
  element('mesh-stats').textContent = stats;
  const feedback = element('transport-feedback');
  feedback.hidden = Boolean(transport.displayed) || !viewport;
  if (!feedback.hidden && feedback.textContent !== stats) feedback.textContent = stats;
}

function refreshMeshInfo() {
  if (!viewport) {
    element('viewport-error').textContent = tr(
      '3D preview requires WebGL 2. Enable hardware acceleration or try a browser with WebGL 2 support.',
      '3D プレビューには WebGL 2 が必要です。ハードウェアアクセラレーションを有効にするか、対応ブラウザーを使ってください。',
    );
  }
  if (!project) return;
  if (inTransport()) {
    element('mesh-title').textContent = tr('Optimal Transport', '最適輸送');
    element('mesh-description').textContent = tr('Blend shapes with different vertex counts as moving particles.',
      '頂点数の異なる形状を、粒子の移動としてブレンドします。');
    refreshTransportFeedback();
    return;
  }
  const { mesh } = project;
  const vertices = numberText(mesh.positions.length / 3);
  const triangles = numberText(mesh.indices.length / 3);
  element('mesh-title').textContent = meshName(mesh);
  element('mesh-description').textContent = meshDescription(mesh);
  element('mesh-stats').textContent = tr(`${vertices} vertices · ${triangles} triangles`, `頂点 ${vertices} · 三角形 ${triangles}`);
}

async function openProject(mesh: DemoMesh, replacement = false) {
  const scene = ++sceneRevision;
  transport.leave(true);
  if (study) {
    mode = study.previous.mode;
    blendMethod = study.previous.method;
    difference = study.previous.difference;
    study = null;
  }
  initializing = true;
  stopPlayback();
  cancelCalculations();
  draggingFrom = null;
  flowScrubFrom = null;
  flowPointer = null;
  flowPointerCancelled = false;
  flowKey = null;
  editing = false;
  undo = [];
  redo = [];
  mixWeights.clear();
  setAddMode(false);
  const cached = replacement ? null : projects.get(mesh.id) ?? restoreProject(mesh.id, mesh);
  const restPose: Pose = {
    id: 'demo-0', name: mesh.poses[0]?.name ?? 'Rest', positions: mesh.positions,
    handles: mesh.handles, offsets: mesh.poses[0]?.offsets ?? mesh.handles.map(() => origin),
  };
  project = cached ?? { mesh, poses: [restPose], selected: restPose.id, drafts: new Map() };
  const opened = project;
  projects.set(mesh.id, opened);
  lastProject(mesh.id);
  refreshMeshInfo();
  viewport?.load(mesh.positions, mesh.indices, mesh.colors);
  const current = activePose() ?? opened.poses[0];
  opened.selected = current.id;
  timeline = opened.poses.indexOf(current);
  draft = opened.drafts.get(current.id) ?? current;
  selectedHandle = draft.handles.find(handle => !handle.pinned)?.index ?? draft.handles[0]?.index ?? null;
  showPositions(draft.positions);
  updateMode();
  renderExamples();
  renderPoses();
  renderHandles();
  status(() => tr('Loading mesh and poses…', 'メッシュとポーズを読み込み中…'));

  try {
    const seeds = cached
      ? cached.poses.map(pose => ({ id: pose.id, positions: pose.positions }))
      : [restPose, ...mesh.poses.slice(1).map((seed, i) => ({
        id: `demo-${i + 1}`,
        name: seed.name,
        handles: mesh.handles,
        offsets: seed.offsets,
      }))].map((seed, i) => i === 0
        ? { id: seed.id, positions: restPose.positions }
        : { id: seed.id, constraints: toConstraints(mesh.positions, seed.handles, seed.offsets) });
    const positions = await engine.run({ type: 'initialize', positions: mesh.positions, indices: mesh.indices, seeds });
    if (scene !== sceneRevision) return;
    if (!cached) {
      mixWeights.clear();
      opened.poses.push(...mesh.poses.slice(1).map((seed, i) => ({
        id: `demo-${i + 1}`, name: seed.name, positions: positions[i + 1],
        handles: mesh.handles, offsets: seed.offsets,
      })));
    }
    initializing = false;
    renderPoses();
    refreshControls();
    refreshTimeline();
    if (mode === 'interpolate') previewInterpolation();
    const stored = !replacement || persistProject(opened);
    status(stored ? '' : () => tr(
      'This browser could not store the imported mesh. It is available for this session.',
      '読み込んだメッシュをブラウザーに保存できませんでした。このセッション中は使えます。',
    ));
  } catch (error) {
    if (scene !== sceneRevision) return;
    // Keep the rest shape available to inspect and export if computation failed.
    initializing = false;
    refreshControls();
    reportError(error);
    if (inTransport()) prepareTransport();
  }
}

function selectHandle(index: number) {
  if (mode !== 'deform' || editing || draggingFrom || initializing || !draft?.handles.some(handle => handle.index === index)) return;
  selectedHandle = index;
  for (const row of handleList.querySelectorAll<HTMLButtonElement>('.handle-row')) {
    row.setAttribute('aria-pressed', String(Number(row.dataset.handle) === index));
  }
  updateOffsetFields();
  updateMarkers();
  setViewportHint();
  refreshControls();
  revealSelectedHandle();
}

function revealSelectedHandle() {
  const row = handleList.querySelector<HTMLButtonElement>('.handle-row[aria-pressed="true"]');
  if (!row) return;
  const list = handleList.getBoundingClientRect();
  const selected = row.getBoundingClientRect();
  if (selected.top < list.top) handleList.scrollTop -= list.top - selected.top;
  else if (selected.bottom > list.bottom) handleList.scrollTop += selected.bottom - list.bottom;
}

function setAddMode(value: boolean) {
  const method = currentMethod();
  addingHandle = value && method !== 'flow';
  button('add-handle').setAttribute('aria-pressed', String(addingHandle));
  viewport?.setPicking(addingHandle && method !== 'cage');
  updateMarkers();
  setViewportHint();
}

function addCagePoint(faceIndex: number, barycentric: Vec3) {
  if (!addingHandle || !draft || mode !== 'deform' || currentMethod() !== 'cage' || initializing || editing) return;
  const previous = draft;
  const next = refineCage(previous, faceIndex, barycentric);
  if (!next) {
    status(() => tr('Choose a spot farther from an existing cage point.', '既存のケージ頂点から少し離れた位置を選んでください。'));
    return;
  }
  commitHistory(previous);
  draft = next;
  selectedHandle = next.handles[next.handles.length - 1].index;
  setAddMode(false);
  preserveDraft();
  renderHandles();
  status(() => tr('Cage point added. Drag it to shape the mesh.', 'ケージ頂点を追加しました。ドラッグしてメッシュを変形できます。'));
}

function addHandle(index: number) {
  const method = currentMethod();
  if (!addingHandle || !draft || !project || editing || mode !== 'deform' || method === 'cage' || method === 'collision' || method === 'flow') return;
  const original = draft;
  setAddMode(false);
  if (draft.handles.some(handle => handle.index === index)) {
    selectHandle(index);
    return;
  }
  const attachment = draft.handles.find(handle => handle.followers?.includes(index));
  if (attachment) {
    selectHandle(attachment.index);
    const meshId = project.mesh.id;
    status(() => {
      const name = handleName(meshId, attachment);
      return tr(`This area follows ${name}.`, `この領域は「${name}」に追従します。`);
    });
    return;
  }
  const present = point(draft.positions, index);
  const rest = point(draft.rig?.rest ?? project.mesh.positions, index);
  let number = draft.handles.length + 1;
  while (draft.handles.some(handle => handle.name === `Handle ${number}`)) number++;
  const offset: Vec3 = currentMethod() === 'arap' ? [present[0] - rest[0], present[1] - rest[1], present[2] - rest[2]] : origin;
  draft = {
    ...draft,
    handles: [...draft.handles, { index, name: `Handle ${number}` }],
    offsets: [...draft.offsets, offset],
    rig: draft.rig ? { ...draft.rig, rotations: [...draft.rig.rotations, origin],
      scales: draft.rig.scales ? [...draft.rig.scales, unitScale] : undefined } : undefined,
  };
  commitHistory(original);
  preserveDraft();
  selectedHandle = index;
  renderHandles();
  if (currentMethod() === 'arap') status(() => tr('Handle added.', 'ハンドルを追加しました。'));
  else requestDeformation(true, original);
}

function commitHistory(previous: EditablePose) {
  undo.push(previous);
  if (undo.length > 30) undo.shift();
  redo = [];
}

function preserveDraft() {
  if (draft && project) {
    if (draft === activePose()) project.drafts.delete(project.selected);
    else project.drafts.set(project.selected, draft);
  }
}

function applySnapshot(snapshot: EditablePose) {
  draft = snapshot;
  if (selectedIndex() < 0) selectedHandle = snapshot.handles.find(handle => !handle.pinned)?.index ?? snapshot.handles[0]?.index ?? null;
  preserveDraft();
  showPositions(snapshot.positions);
  renderHandles();
}

function changeHistory(backwards: boolean) {
  if (!draft || editing || draggingFrom) return;
  const source = backwards ? undo : redo;
  const target = backwards ? redo : undo;
  const next = source.pop();
  if (!next) return;
  target.push(draft);
  applySnapshot(next);
  status(() => backwards ? tr('Edit undone.', '編集を元に戻しました。') : tr('Edit redone.', '編集をやり直しました。'));
}

function pinOrUnpin() {
  const i = selectedIndex();
  if (!draft || i < 0 || editing) return;
  const handle = draft.handles[i];
  const updated: StudioHandle = { ...handle, pinned: !handle.pinned };
  commitHistory(draft);
  draft = { ...draft, handles: draft.handles.map((item, j) => j === i ? updated : item) };
  preserveDraft();
  renderHandles();
  const meshId = project?.mesh.id ?? '';
  status(() => {
    const name = handleName(meshId, updated);
    return updated.pinned ? tr(`${name} fixed in place.`, `「${name}」を固定しました。`)
      : tr(`${name} is movable.`, `「${name}」の固定を解除しました。`);
  });
}

function removeHandle() {
  const i = selectedIndex();
  if (!draft || i < 0 || editing || currentMethod() === 'cage' || currentMethod() === 'collision') return;
  const previous = draft;
  commitHistory(previous);
  draft = {
    ...draft,
    handles: draft.handles.filter((_, j) => j !== i),
    offsets: draft.offsets.filter((_, j) => j !== i),
    rig: draft.rig ? { ...draft.rig, rotations: draft.rig.rotations.filter((_, j) => j !== i),
      scales: draft.rig.scales?.filter((_, j) => j !== i) } : undefined,
  };
  selectedHandle = draft.handles.find(handle => !handle.pinned)?.index ?? draft.handles[0]?.index ?? null;
  renderHandles();
  requestDeformation(true, previous);
}

function beginHandleDrag(index: number) {
  if (!draft || mode !== 'deform' || initializing || editing || addingHandle || draggingFrom ||
    !draft.handles.some(handle => handle.index === index && !handle.pinned)) return false;
  draggingFrom = draft;
  status('');
  refreshControls();
  return true;
}

function dragGizmo(index: number, transform: HandleTransform) {
  if (!draggingFrom || !draft?.rig || !methodHasRotation(draft.rig.method) || mode !== 'deform') return;
  const i = draft.handles.findIndex(handle => handle.index === index);
  if (i < 0 || draft.handles[i].pinned) return;
  const rig = draft.rig;
  const tool = activeHandleTool(rig.method);
  if (tool === 'move') {
    const rest = handleAnchor(rig.rest, draft.handles[i]);
    updateOffset(i, [transform.position[0] - rest[0], transform.position[1] - rest[1], transform.position[2] - rest[2]]);
  } else {
    const field = tool === 'rotate' ? 'rotations' : 'scales';
    const value = tool === 'rotate' ? transform.rotation : transform.scale;
    const values = rig[field] ?? draft.handles.map(() => unitScale);
    draft = { ...draft, rig: { ...rig, [field]: values.map((old, j) => j === i ? value : old) } };
    updateMarkers();
    updateOffsetFields();
  }
  requestDeformation(false);
}

function dragHandle(index: number, position: Vec3) {
  if (!draggingFrom || !project || !draft || mode !== 'deform') return;
  const i = draft.handles.findIndex(handle => handle.index === index);
  if (i < 0) return;
  const rest = handleAnchor(draft.rig?.rest ?? project.mesh.positions, draft.handles[i]);
  updateOffset(i, [position[0] - rest[0], position[1] - rest[1], position[2] - rest[2]]);
  requestDeformation(false);
}

function finishHandleDrag(cancelled: boolean) {
  const previous = draggingFrom;
  draggingFrom = null;
  if (!previous) return;
  if (previous === draft) {
    refreshControls();
    return;
  }
  if (cancelled) {
    cancelCalculations();
    editing = false;
    applySnapshot(previous);
    return;
  }
  commitHistory(previous);
  requestDeformation(true, previous);
}

function updateOffset(index: number, offset: Vec3) {
  if (!draft || draft.handles[index].pinned) return;
  const next = draft.offsets.slice();
  next[index] = offset.map(value => Math.max(-20, Math.min(20, value))) as unknown as Vec3;
  draft = { ...draft, offsets: next };
  updateMarkers();
  updateOffsetFields();
}

function changeAxis(axis: number, tool: HandleGizmoMode) {
  const i = selectedIndex();
  if (!draft || i < 0 || draft.handles[i].pinned || editing || draggingFrom) return;
  const rig = draft.rig;
  if (tool === 'rotate' && (!rig || !methodHasRotation(rig.method))) return;
  if (tool === 'scale' && rig?.method !== 'probe') return;
  const field = { move: axisInputs, rotate: rotationInputs, scale: scaleInputs }[tool][axis];
  const target = tool === 'move' ? draft.offsets : tool === 'rotate' ? rig!.rotations : rig!.scales ?? draft.handles.map(() => unitScale);
  const value = field.valueAsNumber;
  if (!Number.isFinite(value) || (tool === 'scale' && value <= 0)) {
    field.value = String(target[i][axis]);
    return;
  }
  const old = target[i];
  const [min, max] = tool === 'scale' ? [probeScaleMin, probeScaleMax] : tool === 'rotate' ? [-720, 720] : [-20, 20];
  const limited = Math.max(min, Math.min(max, value));
  field.value = String(limited);
  if (limited === old[axis]) return;
  const previous = draft;
  const next: [number, number, number] = [...old];
  next[axis] = limited;
  commitHistory(previous);
  if (tool === 'move') updateOffset(i, next);
  else {
    const property = tool === 'rotate' ? 'rotations' : 'scales';
    draft = { ...draft, rig: { ...rig!, [property]: target.map((values, j) => j === i ? next : values) } };
    updateMarkers();
  }
  requestDeformation(true, previous);
}

function setHandleTool(tool: HandleGizmoMode): boolean {
  const method = currentMethod();
  if (!draft || mode !== 'deform' || !methodHasRotation(method) || editing || initializing || draggingFrom
    || (tool === 'scale' && method !== 'probe')) return false;
  handleTool = tool;
  setAddMode(false);
  refreshControls();
  return true;
}

function changeDeformer(method: DeformMethod) {
  if (!project || !draft || mode !== 'deform' || initializing || editing || draggingFrom || method === currentMethod()) return;
  const previous = draft;
  const next = makeRig(method, previous.positions, project.mesh);
  if (next.rig?.method === 'flow') next.rig.flowTarget = flowTargets()[0]?.id;
  setAddMode(false);
  commitHistory(previous);
  selectedHandle = null;
  applySnapshot(next);
  status(() => {
    const name = methodLabel(method);
    return tr(`${name} bound to the current shape.`, `現在の形状を「${name}」の基準に設定しました。`);
  });
}

function previewFlowAmount() {
  const rig = draft?.rig;
  const target = flowTarget();
  if (!draft || rig?.method !== 'flow' || mode !== 'deform' || initializing || !target || (editing && !flowScrubFrom)) return;
  if (flowPointerCancelled) {
    flowAmountInput.value = String(rig.flowAmount ?? 0);
    return;
  }
  const value = flowAmountInput.valueAsNumber;
  if (!Number.isFinite(value)) return;
  const flowAmount = Math.max(0, Math.min(1, value));
  if (flowAmount === (rig.flowAmount ?? 0)) return;
  flowScrubFrom ??= draft;
  draft = { ...draft, rig: { ...rig, flowAmount, flowTarget: target.id } };
  requestDeformation(false);
}

function finishFlowScrub(cancelled: boolean) {
  const previous = flowScrubFrom;
  if (!previous) return;
  flowScrubFrom = null;
  if (cancelled && flowPointer !== null) flowPointerCancelled = true;
  if (cancelled || (draft?.rig?.flowAmount ?? 0) === (previous.rig?.flowAmount ?? 0)) {
    cancelCalculations();
    editing = false;
    applySnapshot(previous);
    return;
  }
  requestDeformation(true, previous);
}

function changeFlowSettings(field: 'flowTarget' | 'strength') {
  const rig = draft?.rig;
  if (!draft || rig?.method !== 'flow' || mode !== 'deform' || initializing || editing || flowScrubFrom) return;
  const previous = draft;
  if (field === 'flowTarget') {
    const target = flowTargetSelect.value;
    if (target === flowTarget()?.id || !flowTargets().some(pose => pose.id === target)) return;
    draft = { ...draft, rig: { ...rig, flowTarget: target } };
  } else {
    const value = flowAttractionInput.valueAsNumber;
    const strength = Number.isFinite(value) ? Math.max(0, Math.min(10, value)) : rig.strength;
    flowAttractionInput.value = String(strength);
    if (strength === rig.strength) return;
    draft = { ...draft, rig: { ...rig, strength } };
  }
  requestDeformation(true, previous);
}

function changeRigValue(field: 'radius' | 'strength') {
  if (!draft?.rig || draft.rig.method === 'flow' || editing || initializing) return;
  const current = draft.rig;
  const inputField = input(`rig-${field}`);
  const value = inputField.valueAsNumber;
  const min = field === 'radius' ? .001 : 0;
  const max = field === 'radius' ? 100 : 1;
  const bound = Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : current[field];
  inputField.value = String(bound);
  if (bound === current[field]) return;
  const previous = draft;
  commitHistory(previous);
  draft = { ...draft, rig: { ...current, [field]: bound } };
  updateMarkers();
  requestDeformation(true, previous);
}

function requestDeformation(final: boolean, rollback?: EditablePose) {
  if (!project || !draft) return;
  const current = draft;
  const rest = current.rig?.rest ?? project.mesh.positions;
  const projectAtRequest = project;
  const dragAtRequest = draggingFrom;
  const flowAtRequest = flowScrubFrom;
  const rig = current.rig;
  const flowTargetId = rig?.method === 'flow' ? flowTarget()?.id : undefined;
  // Refined cages on the same mesh can have different bind points even with equal vertex counts.
  const bind = rig?.cageFaces ?? rest;
  let key = rigKeys.get(bind);
  if (rig && key === undefined) {
    key = ++highestRigKey;
    rigKeys.set(bind, key);
  }
  const constraints = (!rig || rig.method === 'arap') ? toConstraints(rest, current.handles, current.offsets) : [];
  const result = () => engine.run({
    type: 'deform',
    constraints,
    initial: shown ?? current.positions,
    iterations: final ? 12 : rest.length > 15_000 ? 1 : 2,
    rig: rig ? {
      method: rig.method,
      weightMode: rig.weightMode,
      key: key!,
      rest,
      radius: rig.radius,
      strength: rig.strength,
      cageFaces: rig.cageFaces,
      flowTarget: flowTargetId,
      flowAmount: rig.flowAmount,
      controls: current.handles.map((handle, i) => ({
        anchor: handleAnchor(rest, handle),
        vertex: handle.index >= 0 && !handle.anchor ? handle.index : undefined,
        offset: current.offsets[i],
        rotation: rig.rotations[i],
        scale: rig.scales?.[i],
      })),
    } : undefined,
  });
  editing = true;
  refreshControls();
  schedule(result, positions => {
    if (projectAtRequest !== project || draft !== current) return;
    draft = { ...current, positions };
    showPositions(positions);
    if (final) {
      if (rig?.method === 'flow' && rollback) commitHistory(rollback);
      editing = false;
      preserveDraft();
      updateMarkers();
      refreshControls();
      status(() => tr('Unsaved edits · Save pose to add this shape to the timeline.', '未保存の編集 · ポーズを保存するとタイムラインに追加されます。'));
    }
  }, () => {
    if (flowAtRequest && flowScrubFrom === flowAtRequest) {
      finishFlowScrub(true);
      return;
    }
    editing = false;
    if (rollback) {
      if (rig?.method !== 'flow' && undo.at(-1) === rollback) undo.pop();
      applySnapshot(rollback);
    } else {
      refreshControls();
    }
  }, !final && (dragAtRequest || flowAtRequest) ? positions => {
    if (project === projectAtRequest && ((dragAtRequest && draggingFrom === dragAtRequest) ||
      (flowAtRequest && flowScrubFrom === flowAtRequest))) showPositions(positions);
  } : undefined);
}

function activatePose(id: string) {
  if (!project || initializing || editing) return;
  const poses = blendPoses();
  const index = poses.findIndex(pose => pose.id === id);
  if (index < 0) return;
  if (mode === 'interpolate') {
    stopPlayback();
    if (blendMethod === 'nway') {
      for (const pose of poses) mixWeights.set(pose.id, pose.id === id ? 100 : 0);
      previewMix();
    } else setTimeline(index);
    return;
  }
  const pose = project.poses[index];
  if (project.selected === pose.id) return;
  preserveDraft();
  project.selected = pose.id;
  undo = [];
  redo = [];
  setAddMode(false);
  applySnapshot(project.drafts.get(pose.id) ?? pose);
  refreshPoseSelection();
  status(draft === pose ? '' : () => tr('Unsaved edits · This pose has a draft.', 'このポーズには未保存の編集があります。'));
}

function updateMode() {
  const deforming = mode === 'deform';
  peeking = false;
  modeDeform.setAttribute('aria-pressed', String(deforming));
  modeInterpolate.setAttribute('aria-pressed', String(!deforming));
  element('deform-inspector').hidden = !deforming;
  element('interpolate-inspector').hidden = deforming;
  updateBlendPanel();
  saveButton.hidden = !deforming;
  setViewportHint();
  updateMarkers();
  refreshControls();
}

function viewportCaption() {
  if (inTransport()) return tr('Particle view', '点群ビュー');
  return study ? tr('Half-turn study', '半回転の実験') : tr('Perspective', '透視投影');
}

function prepareTransport() {
  if (!project || !inTransport() || initializing) return;
  const { mesh: currentMesh, selected } = project;
  if (study) {
    const options = study.poses.map(pose => ({
      id: pose.id, name: displayedPoseName(pose), positions: pose.positions, indices: currentMesh.indices, colors: currentMesh.colors,
    }));
    transport.enter(options, options[0].id, options[1].id, { key: study, progress: timeline });
    return;
  }
  const options: TransportShape[] = [];
  const meshes = new Map(cachedMeshes.map(mesh => [mesh.id, mesh]));
  for (const { mesh } of projects.values()) meshes.set(mesh.id, mesh);
  for (const mesh of meshes.values()) {
    const poses = projects.get(mesh.id)?.poses ?? [];
    const name = meshName(mesh);
    if (!poses.length) {
      options.push({ id: mesh.id + '/demo-0', name, positions: mesh.positions, indices: mesh.indices, colors: mesh.colors });
    } else {
      for (const pose of poses) options.push({
        id: mesh.id + '/' + pose.id,
        name: pose.id === 'demo-0' ? name : `${name} · ${displayedPoseName(pose, mesh.id)}`,
        positions: pose.positions, indices: mesh.indices, colors: mesh.colors,
      });
    }
  }
  let from = currentMesh.id + '/' + selected;
  if (draft && draft !== activePose()) {
    from = currentMesh.id + '/draft';
    options.unshift({ id: from, name: `${meshName(currentMesh)} · ${tr('Current edit', '編集中')}`,
      positions: draft.positions, indices: currentMesh.indices, colors: currentMesh.colors });
  }
  const to = options.find(shape => !shape.id.startsWith(currentMesh.id + '/'))?.id ?? options[0].id;
  transport.enter(options, from, to, undefined, ['penguin/demo-0', 'spiral/demo-0', 'sprout/demo-0']);
}

function refreshTransportLayout() {
  const triangle = transport.triangleMode;
  element('transport-mode-field').hidden = Boolean(study);
  element('transport-triangle-panel').hidden = !triangle;
  element('transport-third-field').hidden = !triangle;
  element('transport-pair-panel').hidden = triangle;
  element('transport-first-label').textContent = triangle ? tr('Shape 1', '形状 1') : tr('Source shape', '開始形状');
  element('transport-second-label').textContent = triangle ? tr('Shape 2', '形状 2') : tr('Target shape', '目標形状');
  refreshInterpolationHelp();
}

function updateBlendPanel() {
  const mixing = blendMethod === 'nway';
  const particles = inTransport();
  element('transport-inputs').hidden = element('transport-playback').hidden = !particles;
  element('transport-import').hidden = Boolean(study);
  button('close-transport-study').hidden = !particles || !study;
  poseList.hidden = particles;
  button('difference').hidden = button('wireframe').hidden = particles;
  const panel = element('transport-playback').parentElement!;
  panel.setAttribute('aria-labelledby', particles ? 'transport-title' : 'poses-title');
  if (!particles) {
    transport.leave();
    viewport?.hideParticles();
    element('transport-feedback').hidden = true;
  } else if (!transport.displayed) {
    viewport?.showParticles(null);
  }
  if (particles) refreshTransportLayout();
  refreshMeshInfo();
  blendSelect.value = blendMethod;
  element('viewport-caption').textContent = viewportCaption();
  element('playback').hidden = mode === 'deform' || mixing || particles;
  element('transition-details').hidden = mixing || particles;
  element('mixer').hidden = !mixing;
  if (mode === 'interpolate' && mixing) renderBlendWeights();
  else refreshPoseSelection();
}

function renderBlendWeights() {
  if (!project) return;
  const poses = blendPoses();
  const initial = Math.max(1, Math.round(100 / poses.length));
  const weights = element('blend-weights');
  weights.replaceChildren(...poses.map(pose => {
    if (!mixWeights.has(pose.id)) mixWeights.set(pose.id, initial);
    const row = document.createElement('div');
    row.className = 'blend-weight-row';
    row.dataset.weight = pose.id;
    const name = document.createElement('span');
    const label = displayedPoseName(pose);
    name.textContent = label;
    const amount = document.createElement('output');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.step = '0.1';
    slider.value = String(mixWeights.get(pose.id));
    slider.setAttribute('aria-label', tr(`Weight · ${label}`, `「${label}」の重み`));
    slider.addEventListener('input', () => {
      mixWeights.set(pose.id, slider.valueAsNumber);
      if (!poses.some(p => (mixWeights.get(p.id) ?? 0) > 0)) {
        mixWeights.set(pose.id, 1);
        slider.value = '1';
      }
      previewMix();
    });
    row.append(name, amount, slider);
    return row;
  }));
  refreshWeightReadouts();
}

function refreshWeightReadouts() {
  if (!project) return;
  const poses = blendPoses();
  const weights = poses.map(pose => mixWeights.get(pose.id) ?? 0);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  blendPad.update(poses.map(pose => ({ id: pose.id, name: displayedPoseName(pose) })), weights);
  for (const row of element('blend-weights').querySelectorAll<HTMLElement>('[data-weight]')) {
    const raw = mixWeights.get(row.dataset.weight!) ?? 0;
    const share = percentText(total ? Math.round(100 * raw / total) : 0);
    row.querySelector('output')!.value = share;
    const slider = row.querySelector('input')!;
    slider.value = String(raw);
    const value = numberText(raw, 1);
    slider.setAttribute('aria-valuetext', tr(`${value} relative weight, ${share} of blend`, `相対重み ${value}、配合比 ${share}`));
  }
  refreshPoseSelection();
}

function previewInterpolation() {
  if (inTransport()) {
    refreshDifference();
    refreshInterpolationHelp();
    prepareTransport();
  } else if (blendMethod === 'nway') previewMix();
  else setTimeline(timeline);
}

function previewMix() {
  if (!project || initializing || mode !== 'interpolate') return;
  const poses = blendPoses();
  const ids = poses.map(pose => pose.id);
  const weights = ids.map(id => mixWeights.get(id) ?? 0);
  refreshWeightReadouts();
  refreshInterpolationHelp();
  const nonzero = weights.filter(weight => weight > 0);
  if (nonzero.length < 2) {
    cancelCalculations();
    const index = weights.findIndex(weight => weight > 0);
    const result = poses[Math.max(index, 0)].positions;
    showPositions(result, () => result);
    refreshExport();
    return;
  }
  requestBlend(() => engine.run({ type: 'mix', poses: ids, weights }), () => linearReference(poses.map(pose => pose.positions), weights));
}

function changeMode(target: Mode) {
  if (study && target === 'deform') {
    leaveStudy(target);
    return;
  }
  if (!project || !draft || target === mode || initializing || editing || draggingFrom) return;
  mode = target;
  setAddMode(false);
  cancelCalculations();
  if (target === 'deform') {
    stopPlayback();
    showPositions(draft.positions);
    refreshPoseSelection();
  } else {
    timeline = Math.max(project.poses.findIndex(pose => pose.id === project?.selected), 0);
    updateBlendPanel();
    previewInterpolation();
  }
  updateMode();
  status('');
}

function openStudy() {
  if (!project || !draft || initializing || editing || inTransport()) return;
  if (study) {
    leaveStudy();
    return;
  }
  stopPlayback();
  cancelCalculations();
  setAddMode(false);
  const start = shown ?? draft.positions;
  const poses = [
    { id: 'study-start', name: 'Original · 0°', positions: start },
    { id: 'study-turn', name: 'Half turn · 180°', positions: halfTurn(start) },
  ];
  study = { poses, previous: { mode, method: blendMethod, time: timeline, difference } };
  for (const pose of poses) {
    mixWeights.set(pose.id, 50);
    void engine.run({ type: 'store', poseId: pose.id, positions: pose.positions }).catch(reportError);
  }
  mode = 'interpolate';
  blendMethod = 'shape';
  timeline = .5;
  difference = false;
  refreshDifference();
  updateMode();
  renderPoses();
  previewInterpolation();
  status('');
}

function leaveStudy(target?: Mode) {
  if (!study || !draft) return;
  stopPlayback();
  cancelCalculations();
  const { previous } = study;
  study = null;
  mode = target ?? previous.mode;
  blendMethod = previous.method;
  timeline = previous.time;
  difference = previous.difference;
  updateMode();
  renderPoses();
  if (mode === 'interpolate') previewInterpolation();
  else showPositions(draft.positions);
  status('');
}

function openMixer() {
  if (!project || initializing || editing) return;
  if (study) leaveStudy();
  stopPlayback();
  cancelCalculations();
  mode = 'interpolate';
  blendMethod = 'nway';
  setAddMode(false);
  updateMode();
  previewMix();
  status('');
}

function refreshTimeline() {
  if (!project) return;
  const poses = blendPoses();
  const last = poses.length - 1;
  timelineInput.max = String(last);
  timelineInput.value = String(timeline);
  element<HTMLOutputElement>('timeline-position').value = percentText(last ? Math.round(100 * timeline / last) : 0);
  const start = Math.min(Math.floor(timeline), Math.max(last - 1, 0));
  element('segment-from').textContent = displayedPoseName(poses[start]);
  element('segment-to').textContent = last > 0 ? displayedPoseName(poses[start + 1]) : '—';
  refreshInterpolationHelp();
  refreshPoseSelection();
}

function refreshInterpolationHelp() {
  if (inTransport()) {
    element('interpolate-help').textContent = transport.triangleMode ? tr(
      'Choose a shape for each corner. The point inside the triangle sets all three weights.',
      '三角形の各頂点に形状を選びます。三角形内の点を動かすと、3 つの形状の配合が変わります。',
    ) : tr(
      'Each particle travels to its assigned target. The pairing minimizes total squared travel distance. Imports are centered and scaled to the workspace.',
      '各粒子は、移動距離の二乗和が最小になる相手へ進みます。読み込んだ形状はそれぞれ中央に配置し、大きさをそろえます。');
    return;
  }
  const multiple = blendPoses().length > 1;
  element('interpolate-help').textContent = blendMethod === 'nway'
    ? multiple ? '' : tr('Save a second pose in Deform to start mixing.', '変形で 2 つ目のポーズを保存すると、ミックスできます。')
    : multiple
      ? blendMethod === 'matching' ? tr(
        'Fit overlapping neighborhoods to carry local shape through the transition.',
        '重なり合う局所領域を当てはめ、補間中も各部の形状を保ちます。',
      ) : blendMethod === 'shape' ? tr(
        'Interpolate each triangle’s rotation and stretch, then reconstruct the surface.',
        '各三角形の回転と伸縮を補間し、表面を再構成します。',
      ) : tr(
        'Move each vertex along the straight segment between its two positions.',
        '各頂点を始点から終点まで直線上で移動します。',
      )
      : tr('Save another pose in Deform to preview a transition.', '変形で別のポーズを保存すると、補間をプレビューできます。');
}

function setTimeline(time: number) {
  if (!project || initializing || blendMethod === 'nway' || blendMethod === 'transport') return;
  const poses = blendPoses();
  const end = poses.length - 1;
  timeline = Math.max(0, Math.min(time, end));
  refreshTimeline();
  const closest = Math.round(timeline);
  if (Math.abs(closest - timeline) < 1e-7 || end === 0) {
    cancelCalculations();
    const result = poses[closest].positions;
    showPositions(result, () => result);
    refreshExport();
    return;
  }
  const i = Math.floor(timeline);
  const t = timeline - i;
  const method = blendMethod;
  requestBlend(() => engine.run({ type: 'interpolate', from: poses[i].id, to: poses[i + 1].id, t, method }),
    () => linearReference([poses[i].positions, poses[i + 1].positions], [1 - t, t]),
    Boolean(study) && method === 'linear' && Math.abs(t - .5) < 1e-7);
}

function requestBlend(compute: () => Promise<Float64Array[]>, reference: () => Float64Array, collapsed = false) {
  const context = blendContext;
  previewPending = true;
  refreshExport();
  schedule(compute, positions => {
    showPositions(positions, reference, collapsed);
    previewPending = false;
    refreshExport();
  }, () => {
    previewPending = false;
    refreshExport();
  }, positions => {
    if (context === blendContext && mode === 'interpolate') showPositions(positions, reference, collapsed);
  });
}

function stopPlayback() {
  if (frameRequest) cancelAnimationFrame(frameRequest);
  frameRequest = 0;
  playing = false;
  refreshPlaybackText();
}

function refreshPlaybackText() {
  const play = button('play');
  const name = playing ? tr('Pause', '一時停止') : tr('Play', '再生');
  play.innerHTML = icon(playing ? 'pause' : 'play');
  play.title = name;
  play.setAttribute('aria-label', name);
}

function togglePlayback() {
  if (!project || mode !== 'interpolate' || blendMethod === 'nway' || blendMethod === 'transport' || initializing || blendPoses().length < 2) return;
  if (playing) {
    stopPlayback();
    return;
  }
  const last = blendPoses().length - 1;
  if (timeline >= last) setTimeline(0);
  const from = timeline;
  playing = true;
  refreshPlaybackText();
  const start = performance.now();
  let lastFrame = -Infinity;
  const step = (now: number) => {
    if (!playing) return;
    const time = from + (now - start) / 2000;
    if (time >= last) {
      setTimeline(last);
      stopPlayback();
      return;
    }
    // Keep the preview responsive without queuing calculations faster than they can complete.
    if (now - lastFrame >= 1000 / 30 && !activeCalculation) {
      lastFrame = now;
      setTimeline(time);
    }
    frameRequest = requestAnimationFrame(step);
  };
  frameRequest = requestAnimationFrame(step);
}

function refreshPoseDialogLocale() {
  if (!dialog.open || suggestedPoseNumber === null) return;
  const number = numberText(suggestedPoseNumber);
  input('pose-name').value = tr(`Pose ${number}`, `ポーズ ${number}`);
}

function savePose() {
  if (!project || !draft || editing || initializing || mode !== 'deform') return;
  const name = input('pose-name').value.trim();
  if (!name) {
    input('pose-name').focus();
    return;
  }
  const pose: Pose = {
    ...draft, positions: draft.positions.slice(), id: crypto.randomUUID(),
    name: suggestedPoseNumber === null ? name : `Pose ${suggestedPoseNumber}`,
    automaticName: suggestedPoseNumber === null ? undefined : true,
  };
  if (draft !== activePose()) {
    project.drafts.delete(project.selected);
  }
  project.poses.push(pose);
  if (mixWeights.size) mixWeights.set(pose.id, 0);
  project.selected = pose.id;
  draft = pose;
  undo = [];
  redo = [];
  void engine.run({ type: 'store', poseId: pose.id, positions: pose.positions }).catch(reportError);
  dialog.close();
  renderPoses();
  refreshControls();
  poseButtons.get(pose.id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const saved = persistProject(project);
  const meshId = project.mesh.id;
  status(() => {
    const label = displayedPoseName(pose, meshId);
    return saved ? tr(`“${label}” saved to the timeline.`, `「${label}」をタイムラインに保存しました。`)
      : tr(
        `“${label}” saved for this session. Browser storage is unavailable or full.`,
        `「${label}」はこのセッション中に使えます。ブラウザーのストレージを利用できないか、空きがありません。`,
      );
  });
}

modeDeform.addEventListener('click', () => changeMode('deform'));
modeInterpolate.addEventListener('click', () => changeMode('interpolate'));
button('open-study').addEventListener('click', openStudy);
button('close-study').addEventListener('click', () => leaveStudy());
button('close-transport-study').addEventListener('click', () => {
  leaveStudy();
  (inTransport() ? blendSelect : button('open-study')).focus();
});
button('open-mixer').addEventListener('click', openMixer);
button('difference').addEventListener('click', () => {
  difference = !difference;
  refreshDifference();
});
input('baseline-wire').addEventListener('change', refreshDifference);
const peekButton = button('peek-linear');
peekButton.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  peekButton.setPointerCapture(event.pointerId);
  setPeek(true);
});
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture', 'blur']) {
  peekButton.addEventListener(event, () => setPeek(false));
}
peekButton.addEventListener('keydown', event => {
  if (event.key !== ' ' && event.key !== 'Enter') return;
  event.preventDefault();
  setPeek(true);
});
peekButton.addEventListener('keyup', event => {
  if (event.key !== ' ' && event.key !== 'Enter') return;
  event.preventDefault();
  setPeek(false);
});
peekButton.addEventListener('click', event => {
  if (event.detail === 0) setPeek(!peeking);
});
window.addEventListener('blur', () => setPeek(false));
button('add-handle').addEventListener('click', () => setAddMode(!addingHandle));
button('pin-handle').addEventListener('click', pinOrUnpin);
button('remove-handle').addEventListener('click', removeHandle);
button('undo').addEventListener('click', () => changeHistory(true));
button('redo').addEventListener('click', () => changeHistory(false));
button('restore-pose').addEventListener('click', () => {
  const original = activePose();
  if (!draft || !original || draft === original || editing) return;
  commitHistory(draft);
  applySnapshot(original);
  status(() => tr('Restored the saved pose.', '保存したポーズに戻しました。'));
});
for (const tool of handleModes) {
  button('handle-' + tool).addEventListener('click', () => setHandleTool(tool));
  const fields = { move: axisInputs, rotate: rotationInputs, scale: scaleInputs }[tool];
  fields.forEach((field, axis) => {
    field.addEventListener('change', () => changeAxis(axis, tool));
    field.addEventListener('keydown', event => {
      if (event.key === 'Enter') field.blur();
    });
  });
}
for (const setting of ['radius', 'strength'] as const) {
  const field = input(`rig-${setting}`);
  field.addEventListener('change', () => changeRigValue(setting));
  field.addEventListener('keydown', event => {
    if (event.key === 'Enter') field.blur();
  });
}
weightModeSelect.addEventListener('change', () => {
  if (!draft?.rig || !methodHasRotation(draft.rig.method) || editing || initializing) return;
  const weightMode = weightModeSelect.value === 'laplacian' ? 'laplacian' : 'euclidean';
  if (weightMode === (draft.rig.weightMode ?? 'euclidean')) return;
  const previous = draft;
  commitHistory(previous);
  draft = { ...draft, rig: { ...draft.rig, weightMode } };
  requestDeformation(true, previous);
});
flowTargetSelect.addEventListener('change', () => changeFlowSettings('flowTarget'));
flowAttractionInput.addEventListener('change', () => changeFlowSettings('strength'));
flowAttractionInput.addEventListener('keydown', event => {
  if (event.key === 'Enter') flowAttractionInput.blur();
});
flowAmountInput.addEventListener('input', previewFlowAmount);
flowAmountInput.addEventListener('change', () => {
  if (flowPointer === null && !flowKey) finishFlowScrub(false);
});
flowAmountInput.addEventListener('pointerdown', event => {
  if (event.button !== 0 || flowAmountInput.disabled) return;
  flowPointer = event.pointerId;
  flowPointerCancelled = false;
});
window.addEventListener('pointerup', event => {
  if (flowPointer !== event.pointerId) return;
  flowPointer = null;
  const gesture = flowScrubFrom;
  // Leave the native range control time to deliver its last input and change events.
  if (gesture) window.setTimeout(() => {
    if (flowPointer === null && flowScrubFrom === gesture) finishFlowScrub(false);
  }, 0);
});
window.addEventListener('pointercancel', event => {
  if (flowPointer !== event.pointerId) return;
  finishFlowScrub(true);
  flowPointer = null;
});
flowAmountInput.addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(event.key)) return;
  if (event.repeat && flowKey === null) {
    // Escape cancelled this key gesture. Wait for the next key press.
    event.preventDefault();
    return;
  }
  flowKey = event.key;
  flowPointerCancelled = false;
});
flowAmountInput.addEventListener('keyup', event => {
  if (flowKey !== event.key) return;
  flowKey = null;
  finishFlowScrub(false);
});
flowAmountInput.addEventListener('blur', () => {
  flowKey = null;
  if (flowPointer === null) finishFlowScrub(false);
});
window.addEventListener('blur', () => {
  finishFlowScrub(true);
  flowPointer = null;
  flowKey = null;
});
deformSelect.addEventListener('change', () => changeDeformer(deformSelect.value as DeformMethod));
button('frame-view').addEventListener('click', () => viewport?.frame());
button('wireframe').addEventListener('click', () => {
  wireframe = !wireframe;
  viewport?.setWireframe(wireframe);
  button('wireframe').setAttribute('aria-pressed', String(wireframe));
});
button('play').addEventListener('click', togglePlayback);
timelineInput.addEventListener('input', () => {
  stopPlayback();
  setTimeline(timelineInput.valueAsNumber);
});
blendSelect.addEventListener('change', event => {
  if (study && inTransport()) timeline = transport.progress;
  cancelCalculations();
  blendMethod = (event.currentTarget as HTMLSelectElement).value as BlendMethod;
  stopPlayback();
  updateBlendPanel();
  setViewportHint();
  previewInterpolation();
  refreshControls();
});
saveButton.addEventListener('click', () => {
  if (dialog.open) return;
  setAddMode(false);
  const field = input('pose-name');
  suggestedPoseNumber = (project?.poses.length ?? 0) + 1;
  dialog.showModal();
  refreshPoseDialogLocale();
  field.select();
});
input('pose-name').addEventListener('input', () => { suggestedPoseNumber = null; });
dialog.addEventListener('close', () => { suggestedPoseNumber = null; });
button('cancel-save').addEventListener('click', () => dialog.close());
element('pose-form').addEventListener('submit', event => {
  event.preventDefault();
  savePose();
});
button('import-button').addEventListener('click', () => input('file-input').click());
input('file-input').addEventListener('change', async event => {
  const field = event.currentTarget as HTMLInputElement;
  const file = field.files?.[0];
  field.value = '';
  if (!file) return;
  try {
    if (file.size > 10_000_000) throw new Error('This OBJ exceeds the 10 MB import limit.');
    const mesh = importObj(await file.text(), file.name);
    if (editing || initializing) throw new Error('Wait for the current edit to finish, then import the OBJ.');
    await openProject(mesh, true);
    changeMode('deform');
  } catch (error) {
    reportError(error);
  }
});
button('export-button').addEventListener('click', () => {
  if (button('export-button').disabled || !project || !shown) return;
  try {
    if (inTransport()) transport.stop();
    else stopPlayback();
    const particles = inTransport() ? transport.displayed : null;
    if (inTransport() && !particles) return;
    const data = particles ? exportPointCloudObj(particles, 'Transport blend', transport.displayedColors) : exportObj(project.mesh, shown);
    const blob = new Blob([data], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const name = project.mesh.name.replace(/[^\p{L}\p{N}_-]+/gu, '-').toLowerCase() || 'mesh';
    link.download = particles ? 'transport-blend.obj' : `${name}-pose.obj`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    status(() => particles ? tr('Particle positions exported as OBJ vertices.', '点群を OBJ の頂点として書き出しました。') :
      tr('Current mesh exported as OBJ.', '現在のメッシュを OBJ として書き出しました。'));
  } catch (error) {
    reportError(error);
  }
});
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && flowScrubFrom) {
    event.preventDefault();
    flowKey = null;
    finishFlowScrub(true);
    return;
  }
  if (dialog.open || event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) return;
  if (event.key === 'Escape' && addingHandle) setAddMode(false);
  if (!event.altKey && !event.ctrlKey && !event.metaKey) {
    const tool = handleToolKeys[event.key.toLowerCase()];
    if (tool && setHandleTool(tool)) event.preventDefault();
  }
  if (mode === 'deform' && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault();
    changeHistory(!event.shiftKey);
  }
});

applyStaticLocale();
refreshPlaybackText();
element<HTMLSelectElement>('language-select').addEventListener('change', event => {
  const language = (event.currentTarget as HTMLSelectElement).value;
  if ((language !== 'ja' && language !== 'en') || language === getLocale()) return;
  setLocale(language);
  applyStaticLocale();
  viewport?.refreshLocale();
  if (inTransport()) {
    prepareTransport();
    refreshTransportLayout();
  }
  refreshMeshInfo();
  renderExamples();
  renderPoses();
  renderHandles();
  refreshTimeline();
  refreshPlaybackText();
  refreshPeekText();
  refreshDifference();
  refreshPoseDialogLocale();
  refreshStatus();
  element('viewport-caption').textContent = viewportCaption();
});
for (const saved of [...restoreImports(), ...restoreLegacySamples(legacyDemo)]) projects.set(saved.mesh.id, saved);
const previous = lastProject();
const initial: DemoMesh = (previous ? projects.get(previous)?.mesh : null) ?? cachedMeshes.find(mesh => mesh.id === previous) ?? cachedMeshes[0];
void openProject(initial);
