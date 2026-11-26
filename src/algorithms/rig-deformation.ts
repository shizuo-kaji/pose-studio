import type { SurfaceInfluence } from './surface-weights';

type Vector = readonly [number, number, number];
type Quaternion = readonly [number, number, number, number];

export interface RigControl {
  anchor: Vector;
  offset: Vector;
  rotation: Vector;
  /** Surface vertex index of the bind anchor, when the control is mesh-attached. */
  vertex?: number;
  /** Probe scale along the control's local XYZ axes, before rotation. */
  scale?: Vector;
}

const unitScale: Vector = [1, 1, 1];

function validate(rest: Float64Array, controls: readonly RigControl[], radius: number): void {
  if (rest.length % 3 !== 0 || !rest.every(Number.isFinite)) {
    throw new RangeError('Expected finite packed XYZ positions.');
  }
  if (!(radius > 0) || !Number.isFinite(radius)) throw new RangeError('Radius must be positive and finite.');
  for (const { anchor, offset, rotation, scale } of controls) {
    for (const value of [anchor, offset, rotation]) {
      if (value.length !== 3 || !value.every(Number.isFinite)) {
        throw new RangeError('Each rig control needs a finite anchor, translation, and rotation.');
      }
    }
    if (scale !== undefined && (scale?.length !== 3 || !scale.every(value => Number.isFinite(value) && value > 0))) {
      throw new RangeError('Probe scale needs three positive finite factors.');
    }
  }
}

function eulerQuaternion([x, y, z]: Vector): Quaternion {
  // Intrinsic XYZ, with scalar-last quaternions and a right-handed coordinate system.
  const hx = (x % 360) * (Math.PI / 360);
  const hy = (y % 360) * (Math.PI / 360);
  const hz = (z % 360) * (Math.PI / 360);
  const sx = Math.sin(hx), sy = Math.sin(hy), sz = Math.sin(hz);
  const cx = Math.cos(hx), cy = Math.cos(hy), cz = Math.cos(hz);
  const qx = sx * cy * cz + cx * sy * sz;
  const qy = cx * sy * cz - sx * cy * sz;
  const qz = cx * cy * sz + sx * sy * cz;
  const qw = cx * cy * cz - sx * sy * sz;
  const length = Math.hypot(qx, qy, qz, qw);
  return [qx / length, qy / length, qz / length, qw / length];
}

function multiply([ax, ay, az, aw]: Quaternion, [bx, by, bz, bw]: Quaternion): Quaternion {
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by + ay * bw + az * bx - ax * bz,
    aw * bz + az * bw + ax * by - ay * bx,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function rotate([qx, qy, qz, qw]: Quaternion, x: number, y: number, z: number): Vector {
  const cx = 2 * (qy * z - qz * y);
  const cy = 2 * (qz * x - qx * z);
  const cz = 2 * (qx * y - qy * x);
  return [
    x + qw * cx + qy * cz - qz * cy,
    y + qw * cy + qz * cx - qx * cz,
    z + qw * cz + qx * cy - qy * cx,
  ];
}

function isZero(vector: Vector): boolean {
  return vector[0] === 0 && vector[1] === 0 && vector[2] === 0;
}

/** Approximate dual quaternion blending in the bind pose. */
export function dualQuaternionSkinning(
  rest: Float64Array,
  joints: readonly RigControl[],
  radius: number,
  influence?: SurfaceInfluence,
): Float64Array {
  validate(rest, joints, radius);
  const transforms = joints.map(({ anchor, offset, rotation }) => {
    const real = eulerQuaternion(rotation);
    const noRotation = real[0] === 0 && real[1] === 0 && real[2] === 0;
    const rotated = rotate(real, ...anchor);
    // x' = R(x - anchor) + anchor + offset. A unit dual quaternion stores 1/2 [t, 0] r.
    const dual = multiply([
      0.5 * (anchor[0] - rotated[0] + offset[0]),
      0.5 * (anchor[1] - rotated[1] + offset[1]),
      0.5 * (anchor[2] - rotated[2] + offset[2]),
      0,
    ], real);
    return { anchor, real, dual, neutral: noRotation && isZero(offset) };
  });

  const result = rest.slice();
  if (transforms.every(transform => transform.neutral)) return result;
  const distances = new Float64Array(transforms.length);
  const identity: Quaternion = [0, 0, 0, 1];
  for (let i = 0; i < rest.length; i += 3) {
    const x = rest[i], y = rest[i + 1], z = rest[i + 2];
    let nearest = 0;
    let uncovered = 0;
    let closest = 0;
    let reference: Quaternion;
    if (influence) {
      let covered = 0;
      for (let joint = 0; joint < transforms.length; joint++) {
        const weight = influence.fields[joint][i / 3];
        distances[joint] = weight;
        covered += weight;
        if (weight > distances[nearest]) nearest = joint;
      }
      if (covered === 0) continue;
      uncovered = Math.max(0, 1 - covered);
      reference = uncovered > distances[nearest] ? identity : transforms[nearest].real;
    } else {
      for (let joint = 0; joint < transforms.length; joint++) {
        const [ax, ay, az] = transforms[joint].anchor;
        const distance = Math.hypot(x - ax, y - ay, z - az);
        distances[joint] = distance;
        if (distance < distances[nearest]) nearest = joint;
      }
      closest = distances[nearest];
      if (!Number.isFinite(closest)) throw new RangeError('Joint distances exceed the numeric range.');
      reference = transforms[nearest].real;
    }

    let rx = 0, ry = 0, rz = 0, rw = uncovered * (reference[3] < 0 ? -1 : 1);
    let dx = 0, dy = 0, dz = 0, dw = 0;
    for (let joint = 0; joint < transforms.length; joint++) {
      const { real, dual } = transforms[joint];
      const distance = distances[joint];
      // Shifting the Gaussian by the nearest squared distance prevents underflow in Euclidean mode.
      const magnitude = influence ? distance : distance === closest ? 1
        : Math.exp(-0.5 * (((distance - closest) / radius) * (distance / radius + closest / radius)));
      const agreement = real[0] * reference[0] + real[1] * reference[1]
        + real[2] * reference[2] + real[3] * reference[3];
      const weight = magnitude * (agreement < 0 ? -1 : 1);
      rx += weight * real[0];
      ry += weight * real[1];
      rz += weight * real[2];
      rw += weight * real[3];
      dx += weight * dual[0];
      dy += weight * dual[1];
      dz += weight * dual[2];
      dw += weight * dual[3];
    }

    const length = Math.hypot(rx, ry, rz, rw);
    rx /= length;
    ry /= length;
    rz /= length;
    rw /= length;
    dx /= length;
    dy /= length;
    dz /= length;
    dw /= length;
    const inner = rx * dx + ry * dy + rz * dz + rw * dw;
    dx -= inner * rx;
    dy -= inner * ry;
    dz -= inner * rz;
    dw -= inner * rw;

    const rotated = rotate([rx, ry, rz, rw], x, y, z);
    const translation = multiply([dx, dy, dz, dw], [-rx, -ry, -rz, rw]);
    result[i] = rotated[0] + 2 * translation[0];
    result[i + 1] = rotated[1] + 2 * translation[1];
    result[i + 2] = rotated[2] + 2 * translation[2];
  }
  if (!result.every(Number.isFinite)) throw new RangeError('The skinning result exceeds the numeric range.');
  return result;
}

function rotationVector(quaternion: Quaternion): Vector {
  const [x, y, z, w] = quaternion;
  const sine = Math.hypot(x, y, z);
  if (sine === 0) return [0, 0, 0];
  const sign = w < 0 ? -1 : 1;
  const factor = sign * 2 * Math.atan2(sine, Math.abs(w)) / sine;
  return [factor * x, factor * y, factor * z];
}

function scaleDisplacement(logScale: number, velocity: number): number {
  return logScale === 0 ? velocity : (Math.expm1(logScale) / logScale) * velocity;
}

/** Local probe deformation with log-space scale, blended rotations and translations. */
export function probeDeformation(
  rest: Float64Array,
  probes: readonly RigControl[],
  radius: number,
  strength: number,
  influence?: SurfaceInfluence,
): Float64Array {
  validate(rest, probes, radius);
  if (!Number.isFinite(strength) || strength < 0 || strength > 1) {
    throw new RangeError('Probe strength must be between 0 and 1.');
  }
  const result = rest.slice();
  if (strength === 0) return result;
  const fields = probes
    .map(({ anchor, offset, rotation, scale = unitScale }, index) => ({
      anchor, offset, index,
      angular: rotationVector(eulerQuaternion(rotation)),
      stretch: [Math.log(scale[0]), Math.log(scale[1]), Math.log(scale[2])] as const,
    }))
    .filter(({ offset, angular, stretch }) => !isZero(offset) || !isZero(angular) || !isZero(stretch));
  if (fields.length === 0) return result;

  for (let i = 0; i < rest.length; i += 3) {
    const x = rest[i], y = rest[i + 1], z = rest[i + 2];
    let wx = 0, wy = 0, wz = 0;
    let vx = 0, vy = 0, vz = 0;
    let tx = 0, ty = 0, tz = 0;
    let lx = 0, ly = 0, lz = 0;
    let sx = 0, sy = 0, sz = 0;
    for (const { anchor, offset, angular, stretch, index } of fields) {
      const dx = x - anchor[0], dy = y - anchor[1], dz = z - anchor[2];
      let weight: number;
      if (influence) {
        weight = strength * influence.fields[index][i / 3];
        if (weight === 0) continue;
      } else {
        const t = Math.hypot(dx, dy, dz) / radius;
        if (t >= 1) continue;
        const edge = 1 - t;
        // Reverse quintic smoothstep, whose first two derivatives vanish at the support boundary.
        weight = strength * edge * edge * edge * (1 + 3 * t + 6 * t * t);
      }
      const ax = weight * angular[0], ay = weight * angular[1], az = weight * angular[2];
      wx += ax;
      wy += ay;
      wz += az;
      // A rotation about the anchor has velocity omega × (point - anchor) at the point.
      vx += ay * dz - az * dy;
      vy += az * dx - ax * dz;
      vz += ax * dy - ay * dx;
      tx += weight * offset[0];
      ty += weight * offset[1];
      tz += weight * offset[2];
      const gx = weight * stretch[0], gy = weight * stretch[1], gz = weight * stretch[2];
      lx += gx;
      ly += gy;
      lz += gz;
      sx += gx * dx;
      sy += gy * dy;
      sz += gz * dz;
    }
    const stretching = sx !== 0 || sy !== 0 || sz !== 0;
    if (!stretching && vx === 0 && vy === 0 && vz === 0 && tx === 0 && ty === 0 && tz === 0) continue;

    // Exponentiate the blended rigid generator in coordinates centered on this vertex.
    // The displacement is J(omega) v, with the SO(3) left Jacobian evaluated by its series near zero.
    const theta = Math.hypot(wx, wy, wz);
    const thetaSquared = theta * theta;
    const small = theta < 1e-3;
    const b = small ? 0.5 - thetaSquared / 24 : 2 * (Math.sin(theta / 2) / theta) ** 2;
    const c = small ? 1 / 6 - thetaSquared / 120 : (1 - Math.sin(theta) / theta) / thetaSquared;
    const cx = wy * vz - wz * vy;
    const cy = wz * vx - wx * vz;
    const cz = wx * vy - wy * vx;
    result[i] = x + tx + vx + b * cx + c * (wy * cz - wz * cy);
    result[i + 1] = y + ty + vy + b * cy + c * (wz * cx - wx * cz);
    result[i + 2] = z + tz + vz + b * cz + c * (wx * cy - wy * cx);

    if (stretching) {
      // Exponentiate the summed diagonal affine generators around their own pivots.
      // Rotate this extra displacement so the probe stretches before the rigid motion.
      const halfSin = theta === 0 ? .5 : Math.sin(theta / 2) / theta;
      const scaled = rotate([wx * halfSin, wy * halfSin, wz * halfSin, Math.cos(theta / 2)],
        scaleDisplacement(lx, sx), scaleDisplacement(ly, sy), scaleDisplacement(lz, sz));
      result[i] += scaled[0];
      result[i + 1] += scaled[1];
      result[i + 2] += scaled[2];
    }
  }
  if (!result.every(Number.isFinite)) throw new RangeError('The probe result exceeds the numeric range.');
  return result;
}
