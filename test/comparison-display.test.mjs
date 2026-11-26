import assert from 'node:assert/strict';
import test from 'node:test';
import { Color } from 'three';
import { collapsedSpine, colorComparison } from '../src/comparison-display.ts';

test('vertex deviations use the bind diagonal and saturate only the visual scale', () => {
  const baseline = Float64Array.of(0, 0, 0, 1, 1, 1, 2, 2, 2);
  const current = Float64Array.of(0, 0, 0, 1, 1.3, 1, 2, 2, 2.6);
  const colors = new Float32Array(current.length);
  const rgb = hex => Float32Array.from(new Color(hex).toArray());

  const metrics = colorComparison(current, baseline, 10, colors);
  assert.ok(Math.abs(metrics.rmsPercent - Math.sqrt(15)) < 1e-12);
  assert.ok(Math.abs(metrics.maxPercent - 6) < 1e-12);
  assert.equal(metrics.scalePercent, 3);
  assert.deepEqual(colors.slice(0, 3), rgb(0x4055ab));
  assert.deepEqual(colors.slice(6), rgb(0xf7d25e));

  assert.equal(colorComparison(current, baseline, 10, colors, 12).scalePercent, 12);
  assert.deepEqual(colors.slice(6), rgb(0x3ca9a7));
  assert.equal(colorComparison(current, baseline, 0, colors), null);
});

test('the wire baseline reduces to its full line only when nearly collinear', () => {
  const line = Float64Array.of(2, 3, 4, 3, 4, 5, -2, -1, 0, 0, 1, 2);
  assert.deepEqual(new Set(collapsedSpine(line, 10)), new Set([3, 6]));
  line[10] += 1e-3;
  assert.equal(collapsedSpine(line, 10), null);
});
