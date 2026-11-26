import {
  ACESFilmicToneMapping, AmbientLight, Box3, BufferAttribute, BufferGeometry, Color, DirectionalLight,
  DoubleSide, DynamicDrawUsage, GridHelper, Group, HemisphereLight, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  OrthographicCamera, PCFSoftShadowMap, PerspectiveCamera, Plane, PlaneGeometry, Raycaster, Scene, ShaderMaterial, ShadowMaterial,
  Sphere, SphereGeometry, SRGBColorSpace, Vector2, Vector3, WebGLRenderer, WireframeGeometry,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { tr } from './i18n';
import { collapsedSpine, colorComparison } from './comparison-display';
import type { ComparisonMetrics } from './comparison-display';
import { BoneGuide } from './bone-overlay';
import type { BoneOverlay } from './bone-overlay';
import { ParticleView } from './particle-view';
import { boxCageFaces } from './algorithms/cage-deformation';
import type { CageTriangle } from './algorithms/cage-deformation';
import { HandleGizmo } from './handle-gizmo';
import type { HandleGizmoState, HandleTransform } from './handle-gizmo';

export type { ComparisonMetrics } from './comparison-display';
export { probeScaleMax, probeScaleMin } from './handle-gizmo';
export type { HandleGizmoMode, HandleGizmoState, HandleTransform } from './handle-gizmo';

export type Vec3 = readonly [number, number, number];

export interface ViewHandle {
  index: number;
  name: string;
  pinned?: boolean;
  position: Vec3;
}

type CageOverlay = { type: 'cage'; corners: readonly Vec3[]; triangles?: readonly CageTriangle[]; addVertex?: boolean };
type RigOverlay = CageOverlay | { type: 'sphere'; center: Vec3; radius: number } | BoneOverlay;

export interface CageFaceHit {
  faceIndex: number;
  barycentric: Vec3;
}

interface ViewEvents {
  pickCage?: (hit: CageFaceHit) => void;
  pick: (index: number) => void;
  select: (index: number) => void;
  dragStart: (index: number) => boolean;
  drag: (index: number, position: Vec3) => void;
  dragEnd: (cancelled: boolean) => void;
  gizmoDragStart?: (index: number) => boolean;
  gizmoDrag?: (index: number, transform: HandleTransform) => void;
  gizmoDragEnd?: (cancelled: boolean) => void;
}

interface DragState {
  index: number;
  pointerId: number;
  start: Vector3;
  position: Vector3;
  plane: Plane;
}

interface SavedCameraView {
  position: Vector3;
  target: Vector3;
  aspect: number;
  near: number;
  far: number;
  limits: readonly [number, number];
}

function geometry(positions: Float64Array, triangles: Uint32Array, colors: Float32Array) {
  const result = new BufferGeometry();
  result.setIndex(new BufferAttribute(triangles, 1));
  result.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  result.setAttribute('color', new BufferAttribute(colors, 3));
  result.computeVertexNormals();
  result.computeBoundingBox();
  result.computeBoundingSphere();
  return result;
}

function comparisonMaterial() {
  return new ShaderMaterial({
    side: DoubleSide,
    toneMapped: false,
    vertexColors: true,
    vertexShader: `
      varying vec3 comparisonColor;
      varying vec3 comparisonNormal;
      void main() {
        comparisonColor = color;
        comparisonNormal = normalMatrix * normal;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 comparisonColor;
      varying vec3 comparisonNormal;
      void main() {
        float facing = abs(comparisonNormal.z)
          * inversesqrt(max(dot(comparisonNormal, comparisonNormal), 1e-8));
        gl_FragColor = vec4(comparisonColor * mix(0.68, 1.0, facing), 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
}

function guideLine(color: number, opacity: number) {
  const geometry = new BufferGeometry()
    .setAttribute('position', new BufferAttribute(new Float32Array(6), 3).setUsage(DynamicDrawUsage));
  const material = new LineBasicMaterial({
    color, transparent: true, opacity, toneMapped: false, depthTest: false, depthWrite: false,
  });
  const line = new LineSegments(geometry, material);
  line.visible = false;
  line.frustumCulled = false;
  line.renderOrder = 2;
  return line;
}

function updateSpine(line: LineSegments, positions: Float64Array, endpoints: readonly [number, number]) {
  const buffer = line.geometry.getAttribute('position');
  for (let i = 0; i < 2; i++) {
    const index = endpoints[i];
    buffer.setXYZ(i, positions[index], positions[index + 1], positions[index + 2]);
  }
  buffer.needsUpdate = true;
}

function light(scene: Scene, shadows: boolean) {
  scene.add(new HemisphereLight(0xf5f2ff, 0xa499bc, 1.47));
  scene.add(new AmbientLight(0xcfcfff, .20));
  const key = new DirectionalLight(0xfff4e7, 2.6);
  key.position.set(-4.5, 7, 5.5);
  key.castShadow = shadows;
  if (shadows) {
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -5;
    key.shadow.camera.right = 5;
    key.shadow.camera.top = 5;
    key.shadow.camera.bottom = -5;
    key.shadow.camera.far = 28;
    key.shadow.bias = -.0004;
    key.shadow.normalBias = .027;
    key.shadow.radius = 4;
  }
  const rim = new DirectionalLight(0xc3cbff, 2.25);
  rim.position.set(4, 4, -4);
  scene.add(key, rim);
}

function fit(camera: PerspectiveCamera, center: Vector3, radius: number, padding: number) {
  const vertical = camera.fov * Math.PI / 360;
  const narrow = Math.min(vertical, Math.atan(Math.tan(vertical) * camera.aspect));
  const distance = padding * radius / Math.sin(narrow);
  camera.position.copy(center).addScaledVector(new Vector3(.31, .12, 1).normalize(), distance);
  camera.near = Math.max(distance / 250, .001);
  camera.far = Math.max(distance * 70, 50);
  camera.lookAt(center);
  camera.updateProjectionMatrix();
}

function fitAspect(fov: number, oldAspect: number, newAspect: number) {
  const vertical = fov * Math.PI / 360;
  const limit = (aspect: number) => Math.min(vertical, Math.atan(Math.tan(vertical) * aspect));
  return Math.sin(limit(oldAspect)) / Math.sin(limit(newAspect));
}

export class Viewport {
  private readonly renderer = new WebGLRenderer({ antialias: true, alpha: true });
  private readonly camera = new PerspectiveCamera(34, 1, .02, 100);
  private readonly scene = new Scene();
  private readonly controls: OrbitControls;
  private readonly handleGizmo: HandleGizmo;
  private readonly markers = document.createElement('div');
  private readonly meshView = new Group();
  private readonly particles = new ParticleView();
  private readonly object = new Group();
  private readonly surfaceMaterial = new MeshStandardMaterial({
    vertexColors: true, roughness: .8, metalness: .015, side: DoubleSide,
  });
  private readonly deviations = comparisonMaterial();
  private readonly mesh = new Mesh<BufferGeometry, MeshStandardMaterial | ShaderMaterial>(
    new BufferGeometry(), this.surfaceMaterial,
  );
  private readonly wire = new Mesh(this.mesh.geometry, new MeshBasicMaterial({
    color: 0xe7deff, wireframe: true, transparent: true, opacity: .30,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  }));
  private readonly baselineWire = new Mesh(new BufferGeometry(), new MeshBasicMaterial({
    color: 0xc0b9ff, wireframe: true, transparent: true, opacity: .25, toneMapped: false,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  }));
  private readonly baselineLine = guideLine(0xeee4ff, .85);
  private readonly currentLine = guideLine(0xded3ff, .96);
  private readonly floor = new Mesh(new PlaneGeometry(20, 20), new ShadowMaterial({ opacity: .32, color: 0x111125 }));
  private readonly grid = new GridHelper(18, 36, 0x777494, 0x57566f);
  private readonly cage = new LineSegments(
    new BufferGeometry(),
    new LineBasicMaterial({ color: 0xbca6ff, opacity: .72, transparent: true, depthWrite: false, toneMapped: false }),
  );
  private readonly cageSurface = new Mesh(
    new BufferGeometry(),
    new MeshBasicMaterial({ color: 0xd1bfff, opacity: .10, transparent: true, side: DoubleSide, depthWrite: false, toneMapped: false }),
  );
  private readonly cageHover = new Mesh(
    new BufferGeometry().setAttribute('position', new BufferAttribute(new Float32Array(9), 3).setUsage(DynamicDrawUsage)),
    new MeshBasicMaterial({ color: 0xdecfff, opacity: .29, transparent: true, side: DoubleSide, depthWrite: false, toneMapped: false }),
  );
  private cagePointer: { id: number; x: number; y: number } | null = null;
  private readonly obstacle = new Group();
  private readonly bones = new BoneGuide();
  private readonly raycaster = new Raycaster();
  private readonly pointer = new Vector2();
  private readonly center = new Vector3();
  private readonly resizeObserver: ResizeObserver;
  private markerViews = new Map<number, { element: HTMLButtonElement; handle: ViewHandle }>();
  private dragState: DragState | null = null;
  private rigOverlay: RigOverlay | null = null;
  private surfaceColors: Float32Array | null = null;
  private meshDiagonal = 0;
  private comparing = false;
  private radius = 1;
  private picking = false;
  private selected: number | null = null;
  private dirty = true;
  private hasMesh = false;
  private particleMode = false;
  private savedMeshCamera: SavedCameraView | null = null;

  constructor(private readonly host: HTMLElement, private readonly events: ViewEvents) {
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.14;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFSoftShadowMap;
    this.renderer.setClearColor(0x000000, 0);
    const canvas = this.renderer.domElement;
    canvas.className = 'mesh-canvas';
    this.refreshLocale();
    this.markers.className = 'markers';
    this.host.append(canvas, this.markers);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = .12;
    this.controls.maxPolarAngle = Math.PI * .51;
    this.controls.addEventListener('change', () => { this.dirty = true; });
    this.handleGizmo = new HandleGizmo(this.camera, this.scene, canvas, {
      start: index => {
        if (this.picking || this.dragState || !this.events.gizmoDragStart?.(index)) return false;
        this.controls.enabled = false;
        return true;
      },
      move: (index, transform) => this.events.gizmoDrag?.(index, transform),
      end: cancelled => {
        this.controls.enabled = !this.picking && this.dragState === null;
        this.events.gizmoDragEnd?.(cancelled);
      },
      change: () => { this.dirty = true; },
    });
    light(this.scene, true);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.grid.material.transparent = true;
    this.grid.material.opacity = .35;
    this.grid.material.depthWrite = false;
    const sphere = new SphereGeometry(1, 28, 16);
    this.obstacle.add(
      new Mesh(sphere, new MeshBasicMaterial({ color: 0xa393f0, opacity: .13, transparent: true, depthWrite: false })),
      new LineSegments(
        new WireframeGeometry(sphere),
        new LineBasicMaterial({ color: 0xb3a0ff, opacity: .24, transparent: true, depthWrite: false }),
      ),
    );
    this.cage.visible = this.cageSurface.visible = this.cageHover.visible = this.obstacle.visible = false;
    this.cageSurface.material.forceSinglePass = this.cageHover.material.forceSinglePass = true;
    this.cageSurface.renderOrder = 3;
    this.cageHover.renderOrder = 4;
    this.cage.renderOrder = 5;
    this.cageHover.frustumCulled = false;
    this.meshView.add(this.floor, this.grid, this.object, this.cageSurface, this.cageHover, this.cage, this.obstacle, this.bones.group);
    this.scene.add(this.meshView, this.particles.object);
    this.mesh.castShadow = true;
    this.wire.visible = false;
    this.baselineWire.visible = false;
    this.baselineWire.frustumCulled = false;
    this.object.add(this.mesh, this.wire, this.baselineWire, this.baselineLine, this.currentLine);
    this.object.visible = false;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.resize();
    canvas.addEventListener('pointerdown', this.pickVertex, { capture: true });
    canvas.addEventListener('pointerdown', this.beginCagePick);
    canvas.addEventListener('pointermove', this.moveCagePick);
    canvas.addEventListener('pointerup', this.finishCagePick);
    canvas.addEventListener('pointercancel', this.clearCagePick);
    canvas.addEventListener('pointerleave', this.clearCagePick);
    this.renderer.setAnimationLoop(this.render);
  }

  load(positions: Float64Array, triangles: Uint32Array, colors: Float32Array) {
    this.hideParticles();
    this.setRigOverlay(null, false);
    this.setHandleGizmo(null);
    this.clearComparison();
    this.setCollapsedGuide(null);
    const previous = this.mesh.geometry;
    this.surfaceColors = colors;
    this.mesh.geometry = geometry(positions, triangles, colors.slice());
    const vertexColors = this.mesh.geometry.getAttribute('color') as BufferAttribute;
    vertexColors.setUsage(DynamicDrawUsage);
    this.wire.geometry = this.mesh.geometry;
    previous.dispose();
    this.baselineWire.geometry.dispose();
    this.baselineWire.geometry = new BufferGeometry();
    const sphere = this.mesh.geometry.boundingSphere!;
    this.center.copy(sphere.center);
    this.radius = Math.max(sphere.radius, .001);
    const box = this.mesh.geometry.boundingBox!;
    this.meshDiagonal = new Box3().setFromArray(positions).getSize(new Vector3()).length();
    this.floor.position.set(this.center.x, box.min.y - .008 * this.radius, this.center.z);
    this.grid.position.copy(this.floor.position);
    this.grid.position.y += .003 * this.radius;
    this.grid.scale.setScalar(this.radius * .88);
    this.floor.scale.setScalar(this.radius * .9);
    this.clearHandles();
    this.object.visible = true;
    this.hasMesh = true;
    this.frame();
  }

  showParticles(positions: Float64Array | null, reframe = false, colors?: Float32Array, endpoints?: readonly Float64Array[]): void {
    const wasVisible = this.particles.visible;
    if (positions) this.particles.update(positions, colors, reframe);
    else this.particles.hide();
    if (!this.particleMode) {
      this.particleMode = true;
      if (this.hasMesh) {
        this.savedMeshCamera = {
          position: this.camera.position.clone(), target: this.controls.target.clone(), aspect: this.camera.aspect,
          near: this.camera.near, far: this.camera.far, limits: [this.controls.minDistance, this.controls.maxDistance],
        };
      }
      this.meshView.visible = false;
      this.markers.hidden = true;
      this.clearCagePick();
      this.setPicking(this.picking);
      this.refreshLocale();
    }
    if (positions && (!wasVisible || reframe)) {
      const bounds = this.particles.bounds();
      if (endpoints) {
        const endpointBounds = new Box3();
        for (const xyz of endpoints) bounds.union(endpointBounds.setFromArray(xyz));
      }
      this.frame(bounds);
    }
    this.dirty = true;
  }

  hideParticles(): void {
    if (!this.particleMode) return;
    this.particleMode = false;
    this.particles.hide();
    this.meshView.visible = true;
    this.markers.hidden = false;
    this.setPicking(this.picking);
    this.refreshLocale();
    const saved = this.savedMeshCamera;
    this.savedMeshCamera = null;
    if (saved) {
      const scale = fitAspect(this.camera.fov, saved.aspect, this.camera.aspect);
      this.controls.target.copy(saved.target);
      this.camera.position.copy(saved.position).sub(saved.target).multiplyScalar(scale).add(saved.target);
      this.camera.near = saved.near;
      this.camera.far = saved.far;
      this.camera.updateProjectionMatrix();
      [this.controls.minDistance, this.controls.maxDistance] = saved.limits;
      this.controls.update();
    }
    this.dirty = true;
  }

  updatePositions(positions: Float64Array) {
    const position = this.mesh.geometry.getAttribute('position');
    (position.array as Float32Array).set(positions);
    position.needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
    this.mesh.geometry.computeBoundingSphere();
    this.dirty = true;
  }

  setComparison(
    current: Float64Array,
    baseline: Float64Array,
    showBaseline = false,
    scalePercent = 3,
  ): ComparisonMetrics | null {
    if (!this.hasMesh) return null;
    const colors = this.mesh.geometry.getAttribute('color');
    const metrics = colorComparison(current, baseline, this.meshDiagonal, colors.array as Float32Array, scalePercent);
    if (!metrics) {
      if (!this.comparing && this.surfaceColors) (colors.array as Float32Array).set(this.surfaceColors);
      this.clearComparison();
      return null;
    }

    this.mesh.material = this.deviations;
    this.comparing = true;
    colors.needsUpdate = true;
    const showGhost = showBaseline && metrics.maxPercent > 1e-8;
    const spine = showGhost ? collapsedSpine(baseline, this.meshDiagonal) : null;
    this.baselineLine.visible = spine !== null;
    this.baselineWire.visible = showGhost && spine === null;
    if (spine) {
      // A collapsed midpoint may sit entirely inside the displayed shape. Show its line through the surface.
      updateSpine(this.baselineLine, baseline, spine);
    } else if (this.baselineWire.visible) {
      const ghost = this.baselineWire.geometry;
      if (!ghost.hasAttribute('position')) {
        ghost.setIndex(new BufferAttribute(this.mesh.geometry.index!.array, 1));
        ghost.setAttribute('position', new BufferAttribute(new Float32Array(baseline.length), 3).setUsage(DynamicDrawUsage));
      }
      const positions = ghost.getAttribute('position');
      (positions.array as Float32Array).set(baseline);
      positions.needsUpdate = true;
    }
    this.dirty = true;
    return metrics;
  }

  clearComparison(): void {
    if (!this.comparing || !this.surfaceColors) return;
    const colors = this.mesh.geometry.getAttribute('color');
    (colors.array as Float32Array).set(this.surfaceColors);
    colors.needsUpdate = true;
    this.mesh.material = this.surfaceMaterial;
    this.baselineWire.visible = this.baselineLine.visible = false;
    this.comparing = false;
    this.dirty = true;
  }

  setCollapsedGuide(positions: Float64Array | null): void {
    const endpoints = positions && positions.length === this.surfaceColors?.length
      ? collapsedSpine(positions, this.meshDiagonal) : null;
    if (positions && endpoints) updateSpine(this.currentLine, positions, endpoints);
    if (!endpoints && !this.currentLine.visible) return;
    this.currentLine.visible = endpoints !== null;
    this.dirty = true;
  }

  frame(targetBounds?: Box3) {
    const particleMode = this.particleMode;
    if (particleMode ? !this.particles.visible : !this.hasMesh) return;
    const bounds = targetBounds ?? (particleMode ? this.particles.bounds() : this.meshBounds());
    const sphere = bounds.getBoundingSphere(new Sphere());
    const radius = Math.max(sphere.radius, particleMode ? .08 : .001);
    fit(this.camera, sphere.center, radius, 1.08);
    this.controls.target.copy(sphere.center);
    this.controls.minDistance = radius * .32;
    this.controls.maxDistance = radius * 18;
    this.controls.update();
    this.dirty = true;
  }

  private meshBounds(): Box3 {
    this.mesh.geometry.computeBoundingBox();
    const bounds = this.mesh.geometry.boundingBox!.clone();
    const baseline = this.baselineWire.visible ? this.baselineWire : this.baselineLine;
    if (baseline.visible) {
      baseline.geometry.computeBoundingBox();
      bounds.union(baseline.geometry.boundingBox!);
    }
    if (this.rigOverlay?.type === 'sphere') {
      const center = new Vector3(...this.rigOverlay.center);
      bounds.expandByPoint(center.clone().addScalar(this.rigOverlay.radius));
      bounds.expandByPoint(center.addScalar(-this.rigOverlay.radius));
    } else if (this.rigOverlay?.type === 'cage') {
      for (const corner of this.rigOverlay.corners) bounds.expandByPoint(new Vector3(...corner));
    } else if (this.rigOverlay?.type === 'bones') {
      for (const joint of this.rigOverlay.joints) bounds.expandByPoint(new Vector3(...joint));
    }
    return bounds;
  }

  refreshLocale() {
    this.renderer.domElement.setAttribute('aria-label', this.particleMode
      ? tr('Interactive point cloud', '操作できる3D点群') : tr('Interactive mesh', '操作できる3Dメッシュ'));
  }

  setWireframe(enabled: boolean) {
    this.wire.visible = enabled;
    this.dirty = true;
  }

  setRigOverlay(overlay: RigOverlay | null, reframe = true) {
    const changed = this.rigOverlay?.type !== overlay?.type;
    if (!changed && !overlay) return;
    const previous = this.rigOverlay;
    this.rigOverlay = overlay;
    this.cage.visible = overlay?.type === 'cage';
    this.cageSurface.visible = overlay?.type === 'cage' && Boolean(overlay.addVertex);
    this.host.classList.toggle('is-refining-cage', this.cageSurface.visible);
    if (!this.cageSurface.visible) this.clearCagePick();
    this.obstacle.visible = overlay?.type === 'sphere';
    if (overlay?.type === 'bones') this.bones.update(overlay, this.radius);
    else this.bones.hide();
    if (overlay?.type === 'sphere') {
      this.obstacle.position.set(...overlay.center);
      this.obstacle.scale.setScalar(overlay.radius);
    } else if (overlay?.type === 'cage') {
      this.updateCageGeometry(overlay, previous?.type === 'cage' ? previous : null);
    }
    if (changed && reframe && !this.particleMode) this.frame();
    this.dirty = true;
  }

  private updateCageGeometry(overlay: CageOverlay, previous: CageOverlay | null) {
    const triangles = overlay.triangles ?? boxCageFaces;
    const count = overlay.corners.length;
    if (!previous || previous.corners.length !== count || previous.triangles !== overlay.triangles || previous.addVertex !== overlay.addVertex) {
      this.clearCagePick();
      const positions = new BufferAttribute(new Float32Array(count * 3), 3).setUsage(DynamicDrawUsage);
      const edges = new Set<number>();
      const segments: number[] = [];
      for (const triangle of triangles) {
        for (let i = 0; i < 3; i++) {
          const a = triangle[i];
          const b = triangle[(i + 1) % 3];
          if (count === 8 && !overlay.addVertex && ![1, 2, 4].includes(a ^ b)) continue;
          const key = Math.min(a, b) * count + Math.max(a, b);
          if (edges.has(key)) continue;
          edges.add(key);
          segments.push(a, b);
        }
      }
      this.cage.geometry.dispose();
      this.cageSurface.geometry.dispose();
      this.cage.geometry = new BufferGeometry().setAttribute('position', positions).setIndex(segments);
      this.cageSurface.geometry = new BufferGeometry().setAttribute('position', positions).setIndex(triangles.flat());
    }
    const positions = this.cage.geometry.getAttribute('position');
    for (const [index, vertex] of overlay.corners.entries()) positions.setXYZ(index, ...vertex);
    positions.needsUpdate = true;
    this.cage.geometry.computeBoundingSphere();
    this.cageSurface.geometry.computeBoundingSphere();
  }

  setPicking(enabled: boolean) {
    this.picking = enabled;
    const picking = enabled && !this.particleMode;
    this.handleGizmo.suspend(picking || this.particleMode);
    this.controls.enabled = !picking && this.dragState === null && !this.handleGizmo.dragging;
    this.host.classList.toggle('is-picking', picking);
  }

  setHandleGizmo(state: HandleGizmoState | null): void {
    this.handleGizmo.set(state);
  }

  setHandles(handles: readonly ViewHandle[], selected: number | null) {
    this.selected = selected;
    const stillPresent = new Set(handles.map(handle => handle.index));
    for (const [index, marker] of this.markerViews) {
      if (stillPresent.has(index)) continue;
      marker.element.remove();
      this.markerViews.delete(index);
    }
    for (const handle of handles) {
      let marker = this.markerViews.get(handle.index);
      if (!marker) {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'handle-marker';
        element.addEventListener('pointerdown', this.beginDrag);
        element.addEventListener('pointermove', this.moveDrag);
        element.addEventListener('pointerup', this.endDrag);
        element.addEventListener('pointercancel', this.endDrag);
        element.addEventListener('lostpointercapture', this.endDrag);
        element.addEventListener('click', () => this.events.select(handle.index));
        this.markers.append(element);
        marker = { element, handle };
        this.markerViews.set(handle.index, marker);
      }
      marker.handle = handle;
      marker.element.dataset.index = String(handle.index);
      marker.element.dataset.name = handle.name;
      marker.element.title = handle.name;
      marker.element.classList.toggle('is-pinned', Boolean(handle.pinned));
      marker.element.classList.toggle('is-selected', handle.index === selected);
      marker.element.setAttribute('aria-label', `${handle.name}${handle.pinned ? tr(', fixed', '（固定）') : ''}`);
      marker.element.setAttribute('aria-pressed', String(handle.index === this.selected));
    }
    this.dirty = true;
  }

  private clearHandles() { this.setHandles([], null); }

  private resize() {
    const width = Math.max(this.host.clientWidth, 1);
    const height = Math.max(this.host.clientHeight, 1);
    const aspect = width / height;
    if ((this.hasMesh || this.particles.visible) && aspect !== this.camera.aspect) {
      const ratio = fitAspect(this.camera.fov, this.camera.aspect, aspect);
      this.camera.position.sub(this.controls.target).multiplyScalar(ratio).add(this.controls.target);
    }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.65));
    this.renderer.setSize(width, height, false);
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  }

  private render = () => {
    if (this.controls.enabled) this.controls.update();
    if (!this.dirty) return;
    this.dirty = false;
    if (this.particles.visible) this.particles.setView(this.controls.getDistance(), this.renderer.getPixelRatio(), this.renderer.domElement.clientHeight);
    this.renderer.render(this.scene, this.camera);
    if (this.particleMode) return;
    const projected = new Vector3();
    for (const { element, handle } of this.markerViews.values()) {
      projected.set(...handle.position).project(this.camera);
      element.hidden = this.handleGizmo.index === handle.index || projected.z < -1 || projected.z > 1 ||
        Math.abs(projected.x) > 1.1 || Math.abs(projected.y) > 1.1;
      const x = (projected.x + 1) / 2 * this.host.clientWidth;
      const y = (1 - projected.y) / 2 * this.host.clientHeight;
      element.style.transform = `translate3d(${x - 15}px, ${y - 15}px, 0)`;
      element.classList.toggle('label-left', x > this.host.clientWidth - 109);
    }
  };

  private setRay(event: PointerEvent) {
    const bounds = this.host.getBoundingClientRect();
    this.pointer.set(
      2 * (event.clientX - bounds.left) / bounds.width - 1,
      1 - 2 * (event.clientY - bounds.top) / bounds.height,
    );
    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(this.pointer, this.camera);
  }

  private cageHit(event: PointerEvent): CageFaceHit | undefined {
    if (!this.cageSurface.visible || this.particleMode) return;
    this.setRay(event);
    this.cageSurface.updateMatrixWorld();
    const hit = this.raycaster.intersectObject(this.cageSurface, false)[0];
    if (hit?.faceIndex == null || !hit.barycoord) return;
    return { faceIndex: hit.faceIndex, barycentric: [hit.barycoord.x, hit.barycoord.y, hit.barycoord.z] };
  }

  private setCageHover(hit: CageFaceHit | undefined) {
    if (hit) {
      const source = this.cageSurface.geometry.getAttribute('position');
      const faces = this.cageSurface.geometry.getIndex()!;
      const hover = this.cageHover.geometry.getAttribute('position');
      for (let i = 0; i < 3; i++) {
        const vertex = faces.getX(hit.faceIndex * 3 + i);
        hover.setXYZ(i, source.getX(vertex), source.getY(vertex), source.getZ(vertex));
      }
      hover.needsUpdate = true;
    } else if (!this.cageHover.visible) return;
    this.cageHover.visible = Boolean(hit);
    this.renderer.domElement.style.cursor = hit ? 'crosshair' : '';
    this.dirty = true;
  }

  private beginCagePick = (event: PointerEvent) => {
    if (!this.cageSurface.visible || this.particleMode || event.button !== 0) return;
    this.cagePointer = this.cagePointer ? null : { id: event.pointerId, x: event.clientX, y: event.clientY };
  };

  private moveCagePick = (event: PointerEvent) => {
    if (!this.cageSurface.visible || this.particleMode) return;
    const start = this.cagePointer;
    if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) {
      this.cagePointer = null;
    }
    this.setCageHover(event.buttons === 0 ? this.cageHit(event) : undefined);
  };

  private finishCagePick = (event: PointerEvent) => {
    const start = this.cagePointer;
    if (start?.id !== event.pointerId) return;
    this.cagePointer = null;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return;
    const hit = this.cageHit(event);
    if (hit) this.events.pickCage?.(hit);
  };

  private clearCagePick = () => {
    this.cagePointer = null;
    this.setCageHover(undefined);
  };

  private pickVertex = (event: PointerEvent) => {
    if (!this.picking || event.button !== 0 || !this.hasMesh || this.particleMode) return;
    event.preventDefault();
    this.setRay(event);
    const hit = this.raycaster.intersectObject(this.mesh, false)[0];
    if (!hit?.face) return;
    const positions = this.mesh.geometry.getAttribute('position');
    const point = new Vector3();
    let nearest = hit.face.a;
    let distance = Infinity;
    for (const index of [hit.face.a, hit.face.b, hit.face.c]) {
      const d = point.fromBufferAttribute(positions, index).distanceToSquared(hit.point);
      if (d < distance) { nearest = index; distance = d; }
    }
    this.events.pick(nearest);
  };

  private beginDrag = (event: PointerEvent) => {
    if (event.button !== 0 || this.dragState) return;
    const button = event.currentTarget as HTMLButtonElement;
    const index = Number(button.dataset.index);
    const handle = this.markerViews.get(index)?.handle;
    if (!handle) return;
    this.events.select(index);
    if (handle.pinned || this.picking || this.handleGizmo.index === index || this.handleGizmo.dragging) return;
    event.preventDefault();
    const position = new Vector3(...handle.position);
    const plane = new Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new Vector3()), position);
    this.setRay(event);
    const start = this.raycaster.ray.intersectPlane(plane, new Vector3());
    if (!start || !this.events.dragStart(index)) return;
    this.dragState = { index, pointerId: event.pointerId, start, position, plane };
    this.controls.enabled = false;
    button.setPointerCapture(event.pointerId);
  };

  private moveDrag = (event: PointerEvent) => {
    const drag = this.dragState;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.setRay(event);
    const hit = this.raycaster.ray.intersectPlane(drag.plane, new Vector3());
    if (!hit) return;
    hit.sub(drag.start).add(drag.position);
    this.events.drag(drag.index, [hit.x, hit.y, hit.z]);
  };

  private endDrag = (event: PointerEvent) => {
    if (event.pointerId !== this.dragState?.pointerId) return;
    this.dragState = null;
    this.controls.enabled = !this.picking;
    this.events.dragEnd(event.type !== 'pointerup');
  };
}

export type ThumbnailFraming = 'tile' | 'pose';

const thumbnailSizes: Record<ThumbnailFraming, readonly [number, number]> = {
  tile: [160, 160],
  pose: [240, 144],
};

export class Thumbnails {
  private readonly renderer = new WebGLRenderer({ antialias: true, alpha: true });
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, .02, 100);
  private readonly material = new MeshStandardMaterial({ vertexColors: true, roughness: .85, side: DoubleSide });
  private framing?: ThumbnailFraming;

  constructor() {
    light(this.scene, false);
    this.renderer.setClearColor(new Color(0xddd7ef), 1);
    this.renderer.outputColorSpace = SRGBColorSpace;
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
  }

  private frame(buffer: BufferGeometry, aspect: number) {
    const sphere = buffer.boundingSphere!;
    const radius = Math.max(sphere.radius, .001);
    const distance = 3 * radius;
    this.camera.position.copy(sphere.center).addScaledVector(new Vector3(.31, .12, 1).normalize(), distance);
    this.camera.lookAt(sphere.center);
    this.camera.updateMatrixWorld();

    const bounds = new Box3();
    const point = new Vector3();
    const attribute = buffer.getAttribute('position');
    for (let i = 0; i < attribute.count; i++) {
      bounds.expandByPoint(point.fromBufferAttribute(attribute, i).applyMatrix4(this.camera.matrixWorldInverse));
    }
    const center = bounds.getCenter(new Vector3());
    const size = bounds.getSize(new Vector3());
    const halfHeight = .61 * Math.max(size.y, size.x / aspect, radius * 1e-6);
    const halfWidth = aspect * halfHeight;
    this.camera.left = center.x - halfWidth;
    this.camera.right = center.x + halfWidth;
    this.camera.bottom = center.y - halfHeight;
    this.camera.top = center.y + halfHeight;
    this.camera.near = distance - 1.5 * radius;
    this.camera.far = distance + 1.5 * radius;
    this.camera.updateProjectionMatrix();
  }

  capture(
    positions: Float64Array,
    indices: Uint32Array,
    colors: Float32Array,
    framing: ThumbnailFraming = 'pose',
  ) {
    const [width, height] = thumbnailSizes[framing];
    if (this.framing !== framing) {
      this.renderer.setSize(width, height, false);
      this.framing = framing;
    }
    const buffer = geometry(positions, indices, colors);
    const mesh = new Mesh(buffer, this.material);
    this.scene.add(mesh);
    try {
      this.frame(buffer, width / height);
      this.renderer.render(this.scene, this.camera);
      return this.renderer.domElement.toDataURL('image/png');
    } finally {
      this.scene.remove(mesh);
      buffer.dispose();
    }
  }
}
