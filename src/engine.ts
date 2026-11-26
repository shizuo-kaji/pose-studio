import type { Constraint } from './algorithms/deformation';
import type { RigControl } from './algorithms/rig-deformation';
import type { CageTriangle } from './algorithms/cage-deformation';
import type { DeformMethod, WeightMode } from './project';
import type { SurfaceTexture } from './surface-texture';
export type { SurfaceTexture } from './surface-texture';

export type BlendMethod = 'shape' | 'linear' | 'nway' | 'matching' | 'transport';
export interface TransportInput {
  positions: Float64Array;
  indices?: Uint32Array;
  colors?: Float32Array;
  texture?: SurfaceTexture;
}
interface Seed { id: string; positions?: Float64Array; constraints?: readonly Constraint[] }
interface RigJob {
  method: DeformMethod;
  weightMode?: WeightMode;
  key: number;
  rest: Float64Array;
  controls: readonly RigControl[];
  cageFaces?: readonly CageTriangle[];
  flowTarget?: string;
  flowAmount?: number;
  radius: number;
  strength: number;
}
export type Job =
  | { type: 'initialize'; positions: Float64Array; indices: Uint32Array; seeds: Seed[] }
  | { type: 'deform'; constraints: readonly Constraint[]; iterations: number; initial: Float64Array; rig?: RigJob }
  | { type: 'store'; poseId: string; positions: Float64Array }
  | { type: 'transport'; from: TransportInput; to: TransportInput }
  | { type: 'transport-mix'; shapes: TransportInput[] }
  | { type: 'interpolate'; from: string; to: string; t: number; method: Exclude<BlendMethod, 'nway' | 'transport'> }
  | { type: 'mix'; poses: string[]; weights: number[] };

export interface Request {
  id: number;
  job: Job;
}

export interface Reply {
  id: number;
  output?: Float64Array[];
  error?: string;
}

export class Engine {
  private readonly worker = new Worker(new URL('./geometry.worker.ts', import.meta.url), { type: 'module' });
  private sequence = 0;
  private failed: string | null = null;
  private readonly requests = new Map<number, {
    resolve: (output: Float64Array[]) => void;
    reject: (error: Error) => void;
  }>();

  constructor() {
    this.worker.addEventListener('message', (event: MessageEvent<Reply>) => {
      const { id, output, error } = event.data;
      const pending = this.requests.get(id);
      if (!pending) return;
      this.requests.delete(id);
      if (error) pending.reject(new Error(error));
      else pending.resolve(output ?? []);
    });
    this.worker.addEventListener('error', () => {
      this.failed = 'The geometry worker closed. Reload to start a new session.';
      for (const request of this.requests.values()) request.reject(new Error(this.failed));
      this.requests.clear();
    });
  }

  run(job: Job): Promise<Float64Array[]> {
    if (this.failed) return Promise.reject(new Error(this.failed));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      this.requests.set(id, { resolve, reject });
      try {
        this.worker.postMessage({ id, job } satisfies Request);
      } catch (error) {
        this.requests.delete(id);
        reject(error);
      }
    });
  }
}
