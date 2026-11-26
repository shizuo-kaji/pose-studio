import { SurfaceDeformer } from './algorithms/deformation';
import { PoseInterpolator } from './algorithms/interpolation';
import { CageDeformer } from './algorithms/cage-deformation';
import { SphereCollisionDeformer } from './algorithms/collision';
import { PoissonMlsDeformer } from './algorithms/poisson-mls';
import { PoseBlender } from './algorithms/pose-blending';
import { ShapeFlow } from './algorithms/shape-flow';
import { alignParticleClouds, ParticleTransport, sampleParticles } from './algorithms/optimal-transport';
import { dualQuaternionSkinning, probeDeformation } from './algorithms/rig-deformation';
import type { Job, Reply, Request } from './engine';

const worker = self as unknown as {
  addEventListener: (kind: 'message', handler: (event: MessageEvent<Request>) => void) => void;
  postMessage: (reply: Reply, transfer?: Transferable[]) => void;
};

let deformer: SurfaceDeformer | undefined;
let interpolator: PoseInterpolator | undefined;
let blender: PoseBlender | undefined;
let blendReference: Float64Array | undefined;
let indices: Uint32Array | undefined;
let currentRig: {
  key: number;
  rest: Float64Array;
  arap?: SurfaceDeformer;
  cage?: CageDeformer;
  collision?: SphereCollisionDeformer;
  poisson?: PoissonMlsDeformer;
  flow?: { target: Float64Array; solver: ShapeFlow };
} | undefined;
const poses = new Map<string, Float64Array>();

function pose(id: string) {
  const value = poses.get(id);
  if (!value) throw new Error('The selected pose is unavailable.');
  return value;
}

function compute(job: Job): Float64Array[] {
  if (job.type === 'transport-mix') {
    return alignParticleClouds(job.shapes.map(({ positions, indices }) => sampleParticles(positions, indices)));
  }
  if (job.type === 'transport') {
    const a = sampleParticles(job.from.positions, job.from.indices);
    const b = sampleParticles(job.to.positions, job.to.indices);
    const plan = new ParticleTransport(a, b);
    return [plan.interpolate(0), plan.interpolate(1)];
  }
  if (job.type === 'initialize') {
    indices = job.indices;
    deformer = new SurfaceDeformer(job.positions, indices);
    interpolator = new PoseInterpolator(indices, job.positions.length / 3);
    blender = undefined;
    blendReference = job.positions;
    currentRig = undefined;
    poses.clear();
    return job.seeds.map(seed => {
      const position = seed.positions ?? deformer!.solve(seed.constraints ?? [], { iterations: 12 });
      poses.set(seed.id, position);
      return position.slice();
    });
  }
  if (!deformer || !interpolator || !indices || !blendReference) throw new Error('Load a mesh to start editing.');
  if (job.type === 'deform') {
    const options = { iterations: job.iterations, initial: job.initial };
    const rig = job.rig;
    if (!rig) return [deformer.solve(job.constraints, options)];
    if (currentRig?.key !== rig.key) currentRig = { key: rig.key, rest: rig.rest };
    const rest = currentRig.rest;
    const { controls, radius, strength } = rig;
    switch (rig.method) {
      case 'flow': {
        if (!rig.flowTarget || !rig.flowAmount) return [rest.slice()];
        const target = pose(rig.flowTarget);
        if (currentRig.flow?.target !== target) currentRig.flow = { target, solver: new ShapeFlow(rest, target) };
        return [currentRig.flow.solver.flow(rig.flowAmount, { attraction: strength })];
      }
      case 'arap':
        currentRig.arap ??= new SurfaceDeformer(rest, indices);
        return [currentRig.arap.solve(job.constraints, options)];
      case 'dq':
        return [dualQuaternionSkinning(rest, controls, radius)];
      case 'probe':
        return [probeDeformation(rest, controls, radius, strength)];
      case 'cage':
        currentRig.cage ??= new CageDeformer(rest, controls.map(control => control.anchor), rig.cageFaces);
        return [currentRig.cage.deform(controls.map(control => control.offset))];
      case 'poisson':
        currentRig.poisson ??= new PoissonMlsDeformer(rest, indices);
        return [currentRig.poisson.deform(controls, radius, strength, options.iterations < 5 ? 30 : 120)];
      case 'collision': {
        const control = controls[0];
        if (!control) return [rest.slice()];
        currentRig.collision ??= new SphereCollisionDeformer(rest, indices);
        return [currentRig.collision.deform([
          control.anchor[0] + control.offset[0],
          control.anchor[1] + control.offset[1],
          control.anchor[2] + control.offset[2],
        ], radius, strength)];
      }
    }
  }
  if (job.type === 'store') {
    poses.set(job.poseId, job.positions);
    return [];
  }
  if (job.type === 'mix') {
    blender ??= new PoseBlender(blendReference, indices);
    return [blender.nway(job.poses.map(pose), job.weights)];
  }
  const from = pose(job.from);
  const to = pose(job.to);
  if (job.method === 'matching') {
    blender ??= new PoseBlender(blendReference, indices);
    return [blender.shapeMatching(from, to, job.t)];
  }
  return [interpolator.interpolate(from, to, job.t, job.method)];
}

worker.addEventListener('message', ({ data }: MessageEvent<Request>) => {
  try {
    const output = compute(data.job);
    worker.postMessage({ id: data.id, output }, output.map(positions => positions.buffer));
  } catch (error) {
    worker.postMessage({ id: data.id, error: error instanceof Error ? error.message : 'Geometry calculation failed.' });
  }
});
