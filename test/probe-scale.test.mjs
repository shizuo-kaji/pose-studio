import assert from 'node:assert/strict';
import test from 'node:test';
import { probeDeformation } from '../src/algorithms/rig-deformation.ts';

const control = { anchor: [0, 0, 0], offset: [0, 0, 0], rotation: [0, 0, 0] };

function close(actual, expected, tolerance = 1e-12) {
  assert.equal(actual.length, expected.length);
  assert.ok(actual.every(Number.isFinite));
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) < tolerance, `${actual[i]} differs from ${expected[i]} at ${i}`);
  }
}

test('full probe influence applies local XYZ scale before rotation and translation around an offset pivot', () => {
  const probe = {
    anchor: [3, 5, 7],
    offset: [-1, 2, .25],
    rotation: [0, 0, 90],
    scale: [2, 3, .5],
  };
  const rest = Float64Array.of(3, 5, 7, 4, 7, 11);
  close(probeDeformation(rest, [probe], 1e10, 1), [2, 7, 7.25, -4, 9, 9.25]);
  close(probeDeformation(rest, [probe], 1e10, .5), [
    2.5, 6, 7.125,
    2.5 + (Math.sqrt(2) - 2 * Math.sqrt(3)) / Math.sqrt(2),
    6 + (Math.sqrt(2) + 2 * Math.sqrt(3)) / Math.sqrt(2),
    7.125 + 4 * Math.sqrt(.5),
  ]);
});

test('probe radius localizes scale and strength attenuates it in log space', () => {
  const rest = Float64Array.of(0, 0, 0, .5, 0, 0, 0, -.5, 0, 0, 0, 1, 0, 2, 0);
  const probe = { ...control, scale: [4, .25, 3] };
  close(probeDeformation(rest, [probe], 1, 1), [0, 0, 0, 1, 0, 0, 0, -.25, 0, 0, 0, 1, 0, 2, 0]);
  assert.deepEqual(probeDeformation(rest, [probe], 1, 0), rest);
  assert.deepEqual(probeDeformation(rest, [], 1, 1), rest);
});

test('overlapping positive scale factors compose in log space', () => {
  const rest = Float64Array.of(.5, 0, 0, 0, .5, 0, 0, 0, .5);
  const a = { ...control, scale: [.25, 4, 4] };
  const b = { ...control, scale: [.25, .25, 9] };
  close(probeDeformation(rest, [a, b], 1, 1), [.125, 0, 0, 0, .5, 0, 0, 0, 3]);
  close(probeDeformation(rest, [b, a], 1, 1), probeDeformation(rest, [a, b], 1, 1));
});

test('explicit unit scale preserves the prior rigid probe path', () => {
  const rest = Float64Array.of(1, 0, 0, 0, 1, 0, -.5, 0, .5);
  const a = { anchor: [.5, 0, 0], offset: [1, 0, 0], rotation: [0, 0, 90] };
  const b = { anchor: [0, 0, .2], offset: [0, -.5, .25], rotation: [0, 35, -10] };
  assert.deepEqual(
    probeDeformation(rest, [{ ...a, scale: [1, 1, 1] }, { ...b, scale: [1, 1, 1] }], 2, .8),
    probeDeformation(rest, [a, b], 2, .8),
  );
  const translated = { ...control, offset: [2, -1, 3], scale: [1, 1, 1] };
  close(probeDeformation(Float64Array.of(.5, 0, 0), [translated], 1, 1), [1.5, -.5, 1.5]);
  const rotated = { ...control, rotation: [0, 0, 180], scale: [1, 1, 1] };
  close(probeDeformation(Float64Array.of(.5, 0, 0), [rotated], 1, 1), [0, .5, 0]);
});

test('probe scale must have three positive finite factors', () => {
  const rest = Float64Array.of(.5, 0, 0);
  for (const scale of [[1, 0, 2], [1, -1, 1], [Infinity, 1, 1], [1, 1], null]) {
    assert.throws(() => probeDeformation(rest, [{ ...control, scale }], 1, 1), /positive finite/);
  }
});
