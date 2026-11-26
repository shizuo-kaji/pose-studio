type Vec3 = readonly [number, number, number];

export interface ShapeFlowOptions {
  /** Weight of attraction to the best rigid alignment of the target. */
  attraction?: number;
}

const steps = 100;
const stepSize = 1 / steps;
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];

function norm(v: Vec3) {
  return Math.hypot(v[0], v[1], v[2]);
}

function unit(v: Vec3): Vec3 {
  const length = norm(v);
  return [v[0] / length, v[1] / length, v[2] / length];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function perpendicularProjection(v: Vec3, axis: Vec3): Vec3 {
  const projection = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
  return [v[0] - projection * axis[0], v[1] - projection * axis[1], v[2] - projection * axis[2]];
}

function multiplyVector(matrix: Float64Array, v: Vec3): Vec3 {
  return [
    matrix[0] * v[0] + matrix[1] * v[1] + matrix[2] * v[2],
    matrix[3] * v[0] + matrix[4] * v[1] + matrix[5] * v[2],
    matrix[6] * v[0] + matrix[7] * v[1] + matrix[8] * v[2],
  ];
}

function column(matrix: Float64Array, i: number): Vec3 {
  return [matrix[i], matrix[3 + i], matrix[6 + i]];
}

function symmetricSpectrum(matrix: Float64Array) {
  const vectors = Float64Array.from(identity);
  const threshold = matrix.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0) * 1e-15;
  for (let sweep = 0; sweep < 10; sweep++) {
    let changed = false;
    for (let p = 0; p < 2; p++) for (let q = p + 1; q < 3; q++) {
      const offDiagonal = matrix[3 * p + q];
      if (Math.abs(offDiagonal) <= threshold) continue;
      changed = true;
      const tau = (matrix[4 * q] - matrix[4 * p]) / (2 * offDiagonal);
      const tangent = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.hypot(1, tau));
      const cosine = 1 / Math.hypot(1, tangent);
      const sine = tangent * cosine;
      matrix[4 * p] -= tangent * offDiagonal;
      matrix[4 * q] += tangent * offDiagonal;
      matrix[3 * p + q] = matrix[3 * q + p] = 0;
      for (let row = 0; row < 3; row++) {
        const i = 3 * row + p, j = 3 * row + q;
        if (row !== p && row !== q) {
          const a = matrix[i], b = matrix[j];
          matrix[i] = matrix[3 * p + row] = cosine * a - sine * b;
          matrix[j] = matrix[3 * q + row] = sine * a + cosine * b;
        }
        const a = vectors[i], b = vectors[j];
        vectors[i] = cosine * a - sine * b;
        vectors[j] = sine * a + cosine * b;
      }
    }
    if (!changed) break;
  }
  const order = [0, 1, 2].sort((a, b) => matrix[4 * b] - matrix[4 * a]);
  const first = column(vectors, order[0]), second = column(vectors, order[1]);
  // The last eigenvector's sign makes the basis right-handed.
  const third = cross(first, second);
  return {
    values: order.map(i => Math.max(0, matrix[4 * i])),
    basis: Float64Array.from(identity, (_, i) => [first, second, third][i % 3][Math.floor(i / 3)]),
  };
}

function gram(matrix: Float64Array) {
  const result = new Float64Array(9);
  for (let i = 0; i < 3; i++) for (let j = i; j < 3; j++) {
    const value = matrix[i] * matrix[j] + matrix[3 + i] * matrix[3 + j] + matrix[6 + i] * matrix[6 + j];
    result[i * 3 + j] = result[j * 3 + i] = value;
  }
  return result;
}

function properPolar(fit: Float64Array, reference: Float64Array) {
  const spectral = symmetricSpectrum(gram(fit));
  const v = column(spectral.basis, 0), w = column(spectral.basis, 1);
  const first = multiplyVector(fit, v);
  const length = norm(first);
  if (length < 1e-14) return reference;
  const leftFirst = unit(first);
  let second = perpendicularProjection(multiplyVector(fit, w), leftFirst);
  if (norm(second) <= length * 1e-12) second = perpendicularProjection(multiplyVector(reference, w), leftFirst);
  if (norm(second) <= 1e-12) {
    // No twist can be measured along a collinear fit. Complete its frame orthogonally.
    const axes: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const leastParallel = axes.sort((a, b) => norm(cross(leftFirst, b)) - norm(cross(leftFirst, a)))[0];
    second = perpendicularProjection(leastParallel, leftFirst);
  }
  const leftSecond = unit(second);
  const leftThird = cross(leftFirst, leftSecond);
  const z = cross(v, w);
  // The positive cross product flips the least constrained axis of a reflection.
  return Float64Array.from(identity, (_, i) => {
    const row = Math.floor(i / 3), col = i % 3;
    return leftFirst[row] * v[col] + leftSecond[row] * w[col] + leftThird[row] * z[col];
  });
}

function center(positions: Float64Array, scale: number) {
  const count = positions.length / 3;
  const first = [positions[0], positions[1], positions[2]];
  const offsets = positions.map((value, i) => {
    const origin = first[i % 3];
    const difference = value - origin;
    return Number.isFinite(difference) ? difference / scale : value / scale - origin / scale;
  });
  const average = [0, 0, 0];
  for (let i = 0; i < offsets.length; i++) average[i % 3] += offsets[i] / count;
  return {
    mean: first.map((value, axis) => value / scale + average[axis]),
    centered: offsets.map((value, i) => value - average[i % 3]),
  };
}

function covariance(positions: Float64Array) {
  const matrix = new Float64Array(9);
  for (let p = 0; p < positions.length; p += 3) {
    for (let axis = 0; axis < 3; axis++) for (let column = axis; column < 3; column++) {
      matrix[3 * axis + column] += positions[p + axis] * positions[p + column];
    }
  }
  const count = positions.length / 3;
  for (let i = 0; i < 3; i++) for (let j = i; j < 3; j++) {
    matrix[3 * i + j] /= count;
    matrix[3 * j + i] = matrix[3 * i + j];
  }
  return matrix;
}

function solvePositiveSystem(matrix: Float64Array, vector: Float64Array) {
  const count = vector.length;
  const scale = vector.map((_, i) => Math.sqrt(matrix[i * count + i]));
  // Equilibrate the system before Cholesky so thin target axes stay usable.
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < i; j++) {
      let value = matrix[i * count + j] / scale[i] / scale[j];
      for (let k = 0; k < j; k++) value -= matrix[i * count + k] * matrix[j * count + k];
      matrix[i * count + j] = value / matrix[j * count + j];
    }
    let diagonal = 1 + 1e-12;
    for (let k = 0; k < i; k++) diagonal -= matrix[i * count + k] ** 2;
    matrix[i * count + i] = Math.sqrt(Math.max(diagonal, 1e-12));
  }
  for (let i = 0; i < count; i++) {
    let value = vector[i] / scale[i];
    for (let k = 0; k < i; k++) value -= matrix[i * count + k] * vector[k];
    vector[i] = value / matrix[i * count + i];
  }
  for (let i = count - 1; i >= 0; i--) {
    let value = vector[i];
    for (let k = i + 1; k < count; k++) value -= matrix[k * count + i] * vector[k];
    vector[i] = value / matrix[i * count + i];
  }
  for (let i = 0; i < count; i++) vector[i] /= scale[i];
}

/**
 * Pose-driven evolution from ShapeFlowMaya. The source and target have
 * corresponding vertices; flow time is anchored in the source's coordinate system.
 * @see https://github.com/shizuo-kaji/ShapeFlowMaya
 */
export class ShapeFlow {
  private readonly source: Float64Array;
  private readonly worldScale: number;
  private readonly shapeScale: number;
  private readonly sourceCenter: number[];
  private readonly modes: Float64Array;
  private readonly residual: Float64Array;
  private readonly residualNormSquared: number;
  private readonly sigmas: number[];
  private readonly basis: Float64Array;
  private readonly targetNorm: number;
  private readonly initial: Float64Array;
  private readonly identical: boolean;
  private cached?: { attraction: number; frames: readonly Float64Array[] };

  constructor(source: Float64Array, target: Float64Array) {
    if (!source.length || source.length !== target.length || source.length % 3 !== 0 ||
      !source.every(Number.isFinite) || !target.every(Number.isFinite)) {
      throw new RangeError('Shape Flow poses need matching finite XYZ positions.');
    }
    this.source = source.slice();
    this.identical = source.every((value, i) => value === target[i]);
    let extent = 0;
    for (let i = 0; i < source.length; i++) extent = Math.max(extent, Math.abs(source[i]), Math.abs(target[i]));
    this.worldScale = extent || 1;
    const from = center(source, this.worldScale), to = center(target, this.worldScale);
    this.sourceCenter = from.mean;
    extent = 0;
    for (let i = 0; i < source.length; i++) extent = Math.max(extent, Math.abs(from.centered[i]), Math.abs(to.centered[i]));
    this.shapeScale = extent || 1;
    const x = from.centered.map(value => value / this.shapeScale);
    const y = to.centered.map(value => value / this.shapeScale);
    const spectral = symmetricSpectrum(covariance(y));
    this.basis = spectral.basis;
    // A pseudoinverse drops directions that cannot support a reliable affine fit.
    const threshold = Math.max(1e-26, spectral.values[0] * 1e-10);
    this.sigmas = spectral.values.filter(value => value > threshold).map(Math.sqrt);
    this.targetNorm = Math.hypot(...this.sigmas);
    const rank = this.sigmas.length, count = source.length / 3;
    this.modes = new Float64Array(count * rank);
    this.initial = new Float64Array(3 * rank);
    for (let vertex = 0; vertex < count; vertex++) {
      const p = vertex * 3;
      for (let k = 0; k < rank; k++) {
        const value = (this.basis[k] * y[p] + this.basis[k + 3] * y[p + 1] + this.basis[k + 6] * y[p + 2]) / this.sigmas[k];
        this.modes[vertex * rank + k] = value;
        for (let axis = 0; axis < 3; axis++) this.initial[axis * rank + k] += x[p + axis] * value / count;
      }
    }
    this.residual = x;
    let residualNormSquared = 0;
    for (let vertex = 0; vertex < count; vertex++) for (let axis = 0; axis < 3; axis++) {
      const p = vertex * 3 + axis;
      for (let k = 0; k < rank; k++) this.residual[p] -= this.initial[axis * rank + k] * this.modes[vertex * rank + k];
      residualNormSquared += this.residual[p] ** 2 / count;
    }
    this.residualNormSquared = residualNormSquared;
  }

  flow(amount: number, { attraction = 5 }: ShapeFlowOptions = {}): Float64Array {
    if (!Number.isFinite(amount)) throw new RangeError('Shape Flow amount must be finite.');
    if (!Number.isFinite(attraction) || attraction < 0 || attraction > 10) {
      throw new RangeError('Shape Flow attraction must be between 0 and 10.');
    }
    const rank = this.sigmas.length;
    if (amount <= 0 || this.identical || rank === 0) return this.source.slice();
    const time = Math.min(amount, 1);
    const frames = this.cached?.attraction === attraction ? this.cached.frames : this.integrate(attraction);
    const frame = Math.min(Math.floor(time * steps), steps - 1);
    const fraction = time * steps - frame;
    const state = frames[frame].map((value, i) => (1 - fraction) * value + fraction * frames[frame + 1][i]);
    const fade = Math.exp(-attraction * time);
    const result = this.residual.map((residual, i) => {
      const axis = i % 3, vertex = Math.floor(i / 3);
      let value = fade * residual;
      for (let k = 0; k < rank; k++) value += state[axis * rank + k] * this.modes[vertex * rank + k];
      return (value * this.shapeScale + this.sourceCenter[axis]) * this.worldScale;
    });
    if (!result.every(Number.isFinite)) throw new RangeError('The Shape Flow result exceeds the numeric range.');
    return result;
  }

  private integrate(attraction: number) {
    // Write the centered source as M Z + residual, where Z contains whitened
    // target coordinates. The residual is orthogonal to Z and decays exactly
    // as exp(-attraction * time); only the affine fit M needs time integration.
    const { sigmas, basis, targetNorm } = this;
    const rank = sigmas.length, size = 3 * rank;
    const system = new Float64Array(size * size);
    const update = new Float64Array(size);
    const jacobian = new Float64Array(size);
    const fit = new Float64Array(9);
    const frames = [this.initial];
    for (let sample = 0; sample < steps; sample++) {
      const current = frames[sample];
      let currentNormSquared = this.residualNormSquared * Math.exp(-2 * attraction * sample * stepSize);
      for (let axis = 0; axis < 3; axis++) for (let k = 0; k < rank; k++) {
        const value = current[axis * rank + k];
        currentNormSquared += value * value;
        fit[axis * 3 + k] = value / sigmas[k];
      }
      const multiplier = stepSize * targetNorm * Math.sqrt(currentNormSquared);
      const rotation = properPolar(fit, basis);
      const distortion = gram(fit);
      for (let k = 0; k < rank; k++) distortion[4 * k]--;
      system.fill(0);
      for (let axis = 0; axis < 3; axis++) for (let k = 0; k < rank; k++) {
        const index = axis * rank + k;
        let gradient = 0;
        for (let j = 0; j < rank; j++) gradient += fit[3 * axis + j] * distortion[3 * j + k];
        update[index] = stepSize * attraction * (rotation[3 * axis + k] * sigmas[k] - current[index]) -
          multiplier * gradient / sigmas[k];
        system[index * size + index] = 1 + stepSize * attraction;
      }

      // ShapeFlowMaya subtracts the gradient of the affine rigidity residual
      // F^T F - I. A Gauss-Newton step damps that force on thin target axes.
      for (let k = 0; k < rank; k++) for (let j = k; j < rank; j++) {
        jacobian.fill(0);
        for (let axis = 0; axis < 3; axis++) {
          jacobian[axis * rank + k] += fit[3 * axis + j] / sigmas[k];
          jacobian[axis * rank + j] += fit[3 * axis + k] / sigmas[j];
        }
        const weight = k === j ? multiplier / 2 : multiplier;
        for (let row = 0; row < size; row++) for (let col = 0; col <= row; col++) {
          system[row * size + col] += weight * jacobian[row] * jacobian[col];
        }
      }
      solvePositiveSystem(system, update);
      let affineChangeSquared = 0, affineSizeSquared = 0;
      for (let i = 0; i < size; i++) {
        const k = i % rank;
        affineChangeSquared += (update[i] / sigmas[k]) ** 2;
        affineSizeSquared += fit[Math.floor(i / rank) * 3 + k] ** 2;
      }
      const damp = Math.min(1, .35 * Math.max(1, Math.sqrt(affineSizeSquared)) / Math.sqrt(affineChangeSquared));
      frames.push(current.map((value, i) => value + damp * update[i]));
    }
    this.cached = { attraction, frames };
    return frames;
  }
}
