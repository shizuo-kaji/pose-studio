import { MathUtils, Object3D, Plane, Quaternion, Raycaster, Vector2, Vector3 } from 'three';
import type { Camera, Euler, Scene } from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import type { Vec3 } from './viewport';

export const probeScaleMin = .01;
export const probeScaleMax = 100;
export type HandleGizmoMode = 'move' | 'rotate' | 'scale';

export interface HandleTransform {
  position: Vec3;
  rotation: Vec3;
  scale: Vec3;
}

export interface HandleGizmoState extends HandleTransform {
  index: number;
  mode: HandleGizmoMode;
}

interface HandleGizmoEvents {
  start: (index: number) => boolean;
  move: (index: number, transform: HandleTransform) => void;
  end: (cancelled: boolean) => void;
  change: () => void;
}

interface Gesture {
  id: number;
  start: HandleGizmoState;
  last: HandleTransform;
  uniform: { x: number; y: number; scale: Vec3 } | null;
  ring: RingRotation | null;
  x: number;
  y: number;
}

interface RingRotation {
  plane: Plane;
  origin: Vector3;
  localAxis: Vector3;
  orientation: Quaternion;
  previous: Vector3;
  minRadius: number;
  angle: number;
}

function uniformScale(initial: Vec3, dx: number, dy: number): Vec3 {
  const min = probeScaleMin / Math.min(...initial);
  const max = probeScaleMax / Math.max(...initial);
  // One octave per 96 CSS pixels along the up-right screen diagonal.
  const pixels = 96 * Math.SQRT2;
  const exponent = MathUtils.clamp(dx / pixels - dy / pixels, Math.log2(min), Math.log2(max));
  const ratio = 2 ** exponent;
  return [initial[0] * ratio, initial[1] * ratio, initial[2] * ratio];
}

function continuousDegrees({ x, y, z }: Euler, previous: Vec3): Vec3 {
  const wrap = (a: number, i: number) => a + 360 * Math.round((previous[i] - a) / 360);
  const primary = [MathUtils.radToDeg(x), MathUtils.radToDeg(y), MathUtils.radToDeg(z)];
  const alternate = [primary[0] + 180, 180 - primary[1], primary[2] + 180];
  const a = primary.map(wrap) as [number, number, number];
  const b = alternate.map(wrap) as [number, number, number];
  const delta = (value: Vec3) => value.reduce((sum, component, i) => sum + (component - previous[i]) ** 2, 0);
  return delta(a) <= delta(b) ? a : b;
}

function sameTransform(a: HandleTransform, b: HandleTransform) {
  return a.position.every((value, i) => Math.abs(value - b.position[i]) < 1e-10)
    && a.rotation.every((value, i) => Math.abs(value - b.rotation[i]) < 1e-10)
    && a.scale.every((value, i) => Math.abs(value - b.scale[i]) < 1e-10);
}

/** Uses the scene's transform controls with explicit pointer ownership shared with OrbitControls. */
export class HandleGizmo {
  private readonly control: TransformControls;
  private readonly canvas: HTMLCanvasElement;
  private readonly events: HandleGizmoEvents;
  private readonly proxy = new Object3D();
  private readonly projectedPivot = new Vector3();
  private readonly rotationRay = new Raycaster();
  private readonly rotationPointer = new Vector2();
  private readonly rotationPoint = new Vector3();
  private readonly rotationCross = new Vector3();
  private readonly rotationDelta = new Quaternion();
  private state: HandleGizmoState | null = null;
  private gesture: Gesture | null = null;
  private suspended = false;

  constructor(camera: Camera, scene: Scene, canvas: HTMLCanvasElement, events: HandleGizmoEvents) {
    this.canvas = canvas;
    this.events = events;
    this.control = new TransformControls(camera);
    this.control.setSize(.85);
    this.control.setColors(0xff726f, 0x80e69c, 0x74bcff, 0xffe19b);
    scene.add(this.proxy, this.control.getHelper());
    this.control.enabled = false;
    this.control.addEventListener('change', events.change);
    this.control.addEventListener('objectChange', this.onChange);

    // Capture only gestures that hit the gizmo. Other pointers keep their normal orbit/selection behavior.
    canvas.addEventListener('pointerdown', this.onDown, true);
    canvas.addEventListener('pointermove', this.onMove, true);
    canvas.addEventListener('pointerup', this.onUp, true);
    canvas.addEventListener('pointercancel', this.onCancel, true);
    canvas.addEventListener('lostpointercapture', this.onCancel, true);
    canvas.ownerDocument.addEventListener('keydown', this.onKey, true);
    canvas.ownerDocument.defaultView?.addEventListener('blur', () => this.finish(true));
  }

  get index(): number | null { return this.suspended ? null : this.state?.index ?? null; }
  get dragging(): boolean { return this.gesture !== null; }

  set(state: HandleGizmoState | null): void {
    const sameTarget = this.state?.index === state?.index && this.state?.mode === state?.mode;
    if (this.gesture) {
      if (sameTarget) {
        // The editor's live preview may publish a draft every drag frame. Do not reset the proxy.
        this.state = state;
        return;
      }
      this.finish(true);
    }
    this.state = state;
    if (state) {
      this.applyTransform(state);
      this.control.setMode(state.mode === 'move' ? 'translate' : state.mode);
      this.control.setSpace(state.mode === 'move' ? 'world' : 'local');
      if (!sameTarget) this.control.axis = null;
    }
    this.syncVisibility();
  }

  private applyTransform({ position, rotation, scale }: HandleTransform) {
    this.proxy.position.set(...position);
    this.proxy.rotation.set(
      MathUtils.degToRad(rotation[0]), MathUtils.degToRad(rotation[1]), MathUtils.degToRad(rotation[2]), 'XYZ',
    );
    this.proxy.scale.set(...scale).clampScalar(probeScaleMin, probeScaleMax);
  }

  suspend(suspended: boolean): void {
    if (this.suspended === suspended) return;
    this.suspended = suspended;
    if (suspended) this.finish(true);
    this.syncVisibility();
  }

  private syncVisibility() {
    this.control.enabled = this.state !== null && !this.suspended;
    if (this.control.enabled) this.control.attach(this.proxy);
    else this.control.detach();
    this.events.change();
  }

  private pointer(event: PointerEvent, button: number): PointerEvent {
    const rect = this.canvas.getBoundingClientRect();
    // TransformControls expects normalized coordinates even though the declarations use PointerEvent.
    return {
      x: (event.clientX - rect.left) * 2 / Math.max(rect.width, 1) - 1,
      y: 1 - (event.clientY - rect.top) * 2 / Math.max(rect.height, 1),
      button,
    } as PointerEvent;
  }

  private hover(pointer: PointerEvent) {
    this.control.getHelper().updateMatrixWorld(true);
    if (this.state?.mode === 'scale') {
      const pivot = this.projectedPivot.copy(this.proxy.position).project(this.control.camera);
      const rect = this.canvas.getBoundingClientRect();
      const x = (pointer.x - pivot.x) * rect.width / 2;
      const y = (pointer.y - pivot.y) * rect.height / 2;
      // A foreshortened axis picker can sit in front of the cube at its exact projected center.
      if (pivot.z >= -1 && pivot.z <= 1 && Math.hypot(x, y) <= 6) {
        this.control.axis = 'XYZ';
        return;
      }
    }
    this.control.pointerHover(pointer);
  }

  private ringRotation(pointer: PointerEvent): RingRotation | null {
    const axis = this.control.axis;
    if (axis !== 'X' && axis !== 'Y' && axis !== 'Z') return null;
    const localAxis = new Vector3(Number(axis === 'X'), Number(axis === 'Y'), Number(axis === 'Z'));
    const normal = localAxis.clone().applyQuaternion(this.proxy.getWorldQuaternion(new Quaternion()));
    this.rotationRay.setFromCamera(this.rotationPointer.set(pointer.x, pointer.y), this.control.camera);
    const ray = this.rotationRay.ray;
    // The projected ring has little depth near edge-on, where Three's linear drag remains useful.
    if (Math.abs(normal.dot(ray.direction)) < .45) return null;
    const origin = this.proxy.getWorldPosition(new Vector3());
    const plane = new Plane().setFromNormalAndCoplanarPoint(normal, origin);
    const previous = ray.intersectPlane(plane, new Vector3())?.sub(origin);
    if (!previous) return null;
    const radius = previous.length();
    if (!(radius > 0) || !Number.isFinite(radius)) return null;
    return {
      plane, origin, localAxis, orientation: this.proxy.quaternion.clone(),
      previous: previous.divideScalar(radius), minRadius: radius * .04, angle: 0,
    };
  }

  private rotateRing(pointer: PointerEvent, ring: RingRotation) {
    this.rotationRay.setFromCamera(this.rotationPointer.set(pointer.x, pointer.y), this.control.camera);
    const point = this.rotationRay.ray.intersectPlane(ring.plane, this.rotationPoint)?.sub(ring.origin);
    if (!point || point.lengthSq() <= ring.minRadius ** 2) return;
    point.normalize();
    const cross = this.rotationCross.crossVectors(ring.previous, point);
    ring.angle += Math.atan2(ring.plane.normal.dot(cross), ring.previous.dot(point));
    ring.previous.copy(point);
    this.rotationDelta.setFromAxisAngle(ring.localAxis, ring.angle);
    this.proxy.quaternion.copy(ring.orientation).multiply(this.rotationDelta);
    this.events.change();
    this.onChange();
  }

  private onDown = (event: PointerEvent) => {
    const start = this.state;
    if (!start || this.suspended || this.gesture || event.button !== 0) return;
    const pointer = this.pointer(event, 0);
    this.hover(pointer);
    if (this.control.axis === null) return;
    this.control.pointerDown(pointer);
    if (!this.control.dragging) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    const x = event.clientX, y = event.clientY;
    const uniform = start.mode === 'scale' && this.control.axis === 'XYZ'
      ? { x, y, scale: this.proxy.scale.toArray() } : null;
    const ring = start.mode === 'rotate' ? this.ringRotation(pointer) : null;
    this.gesture = { id: event.pointerId, start, last: start, uniform, ring, x, y };
    if (!this.events.start(start.index)) {
      this.gesture = null;
      this.control.pointerUp(null);
      return;
    }
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      this.finish(true);
    }
  };

  private applyPointer(event: PointerEvent, gesture: Gesture) {
    if (event.clientX === gesture.x && event.clientY === gesture.y) return;
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    const { uniform, ring } = gesture;
    if (uniform) {
      // The cube is centered on the pivot, where Three's radial scale divides by zero.
      this.proxy.scale.set(...uniformScale(uniform.scale, gesture.x - uniform.x, gesture.y - uniform.y));
      this.events.change();
      this.onChange();
    } else {
      const pointer = this.pointer(event, -1);
      if (ring) this.rotateRing(pointer, ring);
      else this.control.pointerMove(pointer);
    }
  }

  private onMove = (event: PointerEvent) => {
    if (!this.control.enabled) return;
    const gesture = this.gesture;
    if (!gesture) {
      if (event.buttons === 0 && event.pointerType !== 'touch') {
        this.hover(this.pointer(event, -1));
      }
      return;
    }
    if (event.pointerId !== gesture.id) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.applyPointer(event, gesture);
  };

  private onUp = (event: PointerEvent) => {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.id) return;
    event.stopImmediatePropagation();
    this.applyPointer(event, gesture);
    this.finish(false);
  };

  private onCancel = (event: PointerEvent) => {
    if (this.gesture?.id === event.pointerId) this.finish(true);
  };

  private onKey = (event: KeyboardEvent) => {
    if (!this.gesture || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.finish(true);
  };

  private finish(cancelled: boolean) {
    const gesture = this.gesture;
    if (!gesture) return;
    this.gesture = null;
    if (cancelled) this.applyTransform(gesture.start);
    this.control.pointerUp(null);
    if (this.canvas.hasPointerCapture(gesture.id)) this.canvas.releasePointerCapture(gesture.id);
    this.events.end(cancelled);
  }

  private onChange = () => {
    const gesture = this.gesture;
    if (!gesture) return;
    const { mode, index } = gesture.start;
    const { position, rotation, scale } = this.proxy;
    if (!position.toArray().every(Number.isFinite) || !rotation.toArray().slice(0, 3).every(Number.isFinite)
      || !scale.toArray().every(Number.isFinite)) {
      this.applyTransform(gesture.last);
      return;
    }

    if (mode === 'scale') scale.clampScalar(probeScaleMin, probeScaleMax);

    const transform: HandleTransform = {
      position: mode === 'move' ? position.toArray() : gesture.start.position,
      rotation: mode === 'rotate' ? continuousDegrees(rotation, gesture.last.rotation) : gesture.start.rotation,
      scale: mode === 'scale' ? scale.toArray() : gesture.start.scale,
    };
    if (sameTransform(transform, gesture.last)) return;
    gesture.last = transform;
    this.events.move(index, transform);
  };
}
