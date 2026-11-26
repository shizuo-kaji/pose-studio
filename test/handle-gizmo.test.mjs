import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PerspectiveCamera, Scene } from 'three';
import { HandleGizmo, probeScaleMax, probeScaleMin } from '../src/handle-gizmo.ts';

class Canvas extends EventTarget {
  ownerDocument = new EventTarget();
  captured = new Set();

  getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; }
  hasPointerCapture(id) { return this.captured.has(id); }
  setPointerCapture(id) { this.captured.add(id); }
  releasePointerCapture(id) { this.captured.delete(id); }
}

function runUniformDrag(initial, { start = [400, 300], movement, cancel = false, ctrlKey = false }) {
  const canvas = new Canvas();
  const scene = new Scene();
  const camera = new PerspectiveCamera(34, 800 / 600, .01, 100);
  const position = [.5, .25, -.1];
  camera.position.set(3, 2, 7);
  camera.lookAt(...position);
  camera.updateMatrixWorld();
  const changes = [];
  const lifecycle = [];
  const gizmo = new HandleGizmo(camera, scene, canvas, {
    start(index) { lifecycle.push(['start', index]); return true; },
    move(index, transform) { assert.equal(index, 7); changes.push(transform.scale); },
    end(cancelled) { lifecycle.push(['end', cancelled]); },
    change() {},
  });
  gizmo.set({ index: 7, mode: 'scale', position, rotation: [0, 15, 45], scale: initial });
  const pointer = (type, x, y, buttons) => canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
    clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0, buttons, ctrlKey,
  }));
  const target = [start[0] + movement[0], start[1] + movement[1]];
  pointer('pointerdown', ...start, 1);
  assert.equal(gizmo.dragging, true);
  pointer('pointermove', ...target, 1);
  if (cancel) {
    canvas.ownerDocument.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }));
  }
  pointer('pointerup', ...target, 0);
  assert.equal(gizmo.dragging, false);
  assert.equal(canvas.hasPointerCapture(1), false);
  assert.deepEqual(lifecycle, [['start', 7], ['end', cancel]]);
  assert.equal(changes.length, 1);
  return changes[0];
}

test('uniform scale is stable at and half a pixel from the exact gizmo pivot', () => {
  const initial = [1.478, 1, 1];
  const result = runUniformDrag(initial, { movement: [17, 0] });
  const nearby = runUniformDrag(initial, { start: [400.5, 299.5], movement: [17, 0] });
  const expected = 2 ** (17 / (96 * Math.SQRT2));
  assert.deepEqual(result, nearby);
  assert.ok(result.every((value, axis) => Math.abs(value / initial[axis] - expected) < 1e-12));
});

test('uniform scale doubles or halves at 96 diagonal pixels and preserves ratios at limits', () => {
  const initial = [1.5, 1, 3];
  const diagonal = 96 / Math.SQRT2;
  const doubled = runUniformDrag(initial, { movement: [diagonal, -diagonal], ctrlKey: true });
  const halved = runUniformDrag(initial, { movement: [-diagonal, diagonal], cancel: true });
  assert.ok(doubled.every((value, axis) => Math.abs(value - 2 * initial[axis]) < 1e-12));
  assert.ok(halved.every((value, axis) => Math.abs(value - .5 * initial[axis]) < 1e-12));

  const large = runUniformDrag([90, 45, 18], { movement: [400, -400] });
  assert.ok(Math.abs(large[0] - probeScaleMax) < 1e-12);
  assert.ok(Math.abs(large[0] / large[1] - 2) < 1e-12);
  const small = runUniformDrag([2, .02, .6], { movement: [-400, 400] });
  assert.ok(Math.abs(small[1] - probeScaleMin) < 1e-12);
  assert.ok(Math.abs(small[0] / small[1] - 100) < 1e-12);
});

test('a translated joint can rotate about its new pivot with independent gesture history', () => {
  const canvas = new Canvas();
  const camera = new PerspectiveCamera(34, 800 / 600, .01, 100);
  let handle = { index: 9, mode: 'move', position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  camera.position.set(0, 0, 6);
  camera.updateMatrixWorld();
  const commits = [];
  const gizmo = new HandleGizmo(camera, new Scene(), canvas, {
    start: index => index === handle.index,
    move(index, transform) {
      assert.equal(index, handle.index);
      handle = { ...handle, ...transform };
      gizmo.set(handle);
    },
    end: cancelled => commits.push(cancelled),
    change() {},
  });
  function drag(from, to) {
    for (const [type, position, buttons] of [['pointerdown', from, 1], ['pointermove', to, 1], ['pointerup', to, 0]]) {
      canvas.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), {
        clientX: position[0], clientY: position[1], pointerId: 1, pointerType: 'mouse', button: 0, buttons,
      }));
    }
  }
  gizmo.set(handle);
  drag([440, 300], [470, 300]);
  const pivot = handle.position;
  assert.ok(pivot[0] > 0 && Math.abs(pivot[1]) < 1e-10 && Math.abs(pivot[2]) < 1e-10);
  assert.deepEqual(handle.rotation, [0, 0, 0]);
  handle = { ...handle, mode: 'rotate' };
  gizmo.set(handle);
  drag([473, 257], [430, 239]);
  assert.deepEqual(handle.position, pivot);
  assert.ok(Math.abs(handle.rotation[2] - 45) < 1, `Expected a 45° CCW turn, got ${handle.rotation[2]}°`);
  assert.ok(Math.abs(handle.rotation[0]) < 1e-10 && Math.abs(handle.rotation[1]) < 1e-10);
  assert.deepEqual(handle.scale, [1, 1, 1]);
  assert.deepEqual(commits, [false, false]);
});
