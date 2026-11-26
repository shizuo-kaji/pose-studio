import { Color } from 'three';

export interface ComparisonMetrics {
  rmsPercent: number;
  maxPercent: number;
  scalePercent: number;
}

const palette = [0x4055ab, 0x347ac2, 0x3ca9a7, 0x87c978, 0xf7d25e].map(value => new Color(value));

/** Write linear RGB vertex colors and report Euclidean deviations relative to the bind mesh diagonal. */
export function colorComparison(
  current: Float64Array,
  baseline: Float64Array,
  diagonal: number,
  colors: Float32Array,
  scalePercent = 3,
): ComparisonMetrics | null {
  if (!current.length || current.length % 3 !== 0 || current.length !== baseline.length
    || current.length !== colors.length || !(diagonal > 0) || !Number.isFinite(diagonal)
    || !(scalePercent > 0) || !Number.isFinite(scalePercent)) return null;

  let maxPercent = 0;
  let sumSquared = 0;
  for (let i = 0; i < current.length; i += 3) {
    const percent = 100 * Math.hypot(
      (current[i] - baseline[i]) / diagonal,
      (current[i + 1] - baseline[i + 1]) / diagonal,
      (current[i + 2] - baseline[i + 2]) / diagonal,
    );
    if (!Number.isFinite(percent)) return null;
    if (percent > maxPercent) {
      // Accumulate squares relative to the largest deviation to retain a finite RMS.
      sumSquared *= (maxPercent / percent) ** 2;
      maxPercent = percent;
    }
    if (maxPercent > 0) sumSquared += (percent / maxPercent) ** 2;
    const value = Math.min(percent / scalePercent, 1) * (palette.length - 1);
    const index = Math.min(Math.floor(value), palette.length - 2);
    const weight = value - index;
    const low = palette[index], high = palette[index + 1];
    colors[i] = low.r + weight * (high.r - low.r);
    colors[i + 1] = low.g + weight * (high.g - low.g);
    colors[i + 2] = low.b + weight * (high.b - low.b);
  }
  return { rmsPercent: maxPercent * Math.sqrt(sumSquared / (current.length / 3)), maxPercent, scalePercent };
}

/** When the positions are nearly collinear, return the two extreme XYZ offsets. */
export function collapsedSpine(positions: Float64Array, diagonal: number): readonly [number, number] | null {
  const tolerance = diagonal * 1e-6;
  let extent = 0;
  let far = 0;
  for (let i = 3; i < positions.length; i += 3) {
    const distance = Math.hypot(positions[i] - positions[0], positions[i + 1] - positions[1], positions[i + 2] - positions[2]);
    if (distance > extent) {
      extent = distance;
      far = i;
    }
  }
  if (!(extent > tolerance) || !Number.isFinite(extent)) return null;
  const ux = (positions[far] - positions[0]) / extent;
  const uy = (positions[far + 1] - positions[1]) / extent;
  const uz = (positions[far + 2] - positions[2]) / extent;
  let low = 0, high = extent;
  let start = 0, end = far;
  for (let i = 3; i < positions.length; i += 3) {
    const dx = positions[i] - positions[0];
    const dy = positions[i + 1] - positions[1];
    const dz = positions[i + 2] - positions[2];
    const cross = Math.hypot(uy * dz - uz * dy, uz * dx - ux * dz, ux * dy - uy * dx);
    if (!(cross <= tolerance)) return null;
    const along = ux * dx + uy * dy + uz * dz;
    if (along < low) { low = along; start = i; }
    if (along > high) { high = along; end = i; }
  }
  return [start, end];
}
