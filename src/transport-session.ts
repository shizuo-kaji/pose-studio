import type { Engine, Job, SurfaceTexture, TransportInput } from './engine';
import { tr } from './i18n';
import { icon } from './icons';
import { importTransportFiles } from './transport-import';

export interface TransportShape extends TransportInput { id: string; name: string }

interface Selection {
  ids: string[];
  progress: number;
}

interface Request {
  selection: Selection;
  shapes: TransportShape[];
}

interface Plan {
  request: Request;
  endpoints: Float64Array[];
  colors?: Float64Array[];
  detail?: { endpoints: Float64Array[]; colors: Float64Array[] };
}

interface TransportControls {
  update(shapes: readonly { id: string; name: string }[], weights: readonly number[], disabled: boolean): void;
  modeChanged(): void;
}

type TransportMode = 'triangle' | 'pair';
const modeKey = 'pose-studio/transport-mode';
const makeSelection = (count: number): Selection => ({ ids: Array<string>(count).fill(''), progress: .5 });
const defaultWeights = [1 / 3, 1 / 3, 1 / 3];

function preferredMode(): TransportMode {
  try {
    if (globalThis.localStorage?.getItem(modeKey) === 'pair') return 'pair';
  } catch { /* The default still works when storage is unavailable. */ }
  return 'triangle';
}

function sameTexture(a: SurfaceTexture | undefined, b: SurfaceTexture | undefined) {
  return a === b || Boolean(a && b && a.uv === b.uv && a.pixels === b.pixels &&
    a.width === b.width && a.height === b.height && a.wrap === b.wrap);
}

function sameShape(a: TransportShape, b: TransportShape) {
  return a.id === b.id && a.positions === b.positions && a.indices === b.indices &&
    a.colors === b.colors && sameTexture(a.texture, b.texture);
}

function sameRequest(a: Request | undefined, b: Request | undefined) {
  return a === b || Boolean(a && b && a.selection === b.selection &&
    a.shapes.length === b.shapes.length && a.shapes.every((shape, i) => sameShape(shape, b.shapes[i])));
}

function blendArrays(output: Float32Array | Float64Array, arrays: Float64Array[], weights: readonly number[]) {
  const [a, b, c] = arrays;
  const [u, v, w] = weights;
  if (c) {
    for (let i = 0; i < output.length; i++) output[i] = u * a[i] + v * b[i] + w * c[i];
  } else {
    for (let i = 0; i < output.length; i++) output[i] = u * a[i] + v * b[i];
  }
}

/** Equal-mass point sets in transport order. Changing blend weights only moves the particles. */
export class TransportSession {
  private shapes: TransportShape[] = [];
  private uploads: TransportShape[] = [];
  private active = false;
  private contextRevision = 0;
  private regularPair = makeSelection(2);
  private regularTriangle = makeSelection(3);
  private regularMode = preferredMode();
  private weights = defaultWeights;
  private pairDefaults: readonly string[] = [];
  private triangleDefaults?: readonly string[];
  private study?: { key: object; selection: Selection };
  private selection = this.regularPair;
  private request?: Request;
  private readonly plans = new WeakMap<Selection, Plan>();
  private animation = 0;
  private working = false;
  private failed = false;
  private readonly selectors = ['transport-from', 'transport-to', 'transport-third']
    .map(id => document.querySelector<HTMLSelectElement>(`#${id}`));
  private readonly mode = document.querySelector<HTMLSelectElement>('#transport-mode');
  private readonly slider = document.querySelector<HTMLInputElement>('#transport-time')!;
  private readonly play = document.querySelector<HTMLButtonElement>('#transport-play')!;
  private points: Float64Array | null = null;
  private rgb?: Float32Array;
  private detailPoints?: Float64Array;
  private detailRgb?: Float32Array;

  constructor(private readonly engine: Pick<Engine, 'run'>,
    private readonly draw: (points: Float64Array | null, frame: boolean, colors?: Float32Array,
      framingEndpoints?: readonly Float64Array[]) => void,
    private readonly reportError: (error: unknown) => void, private readonly controls?: TransportControls) {
    this.selectors.forEach((select, slot) => select?.addEventListener('change', () => {
      if (!this.active || slot >= this.selection.ids.length) return;
      this.selection.ids[slot] = select.value;
      this.updateRequest();
    }));
    this.mode?.addEventListener('change', () => {
      if (!this.active || this.study || !this.triangleDefaults) return;
      const mode = this.mode?.value;
      if (mode !== 'pair' && mode !== 'triangle') return;
      this.regularMode = mode;
      try { globalThis.localStorage?.setItem(modeKey, mode); } catch { /* Keep the session choice. */ }
      this.activateSelection();
    });
    this.slider.addEventListener('input', () => {
      if (!this.displayed || this.triangleMode) return;
      this.selection.progress = this.slider.valueAsNumber;
      this.stop();
      this.paint();
    });
    this.play.addEventListener('click', () => this.togglePlayback());
    const file = document.querySelector<HTMLInputElement>('#cloud-file')!;
    document.getElementById('transport-import')!.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const files = Array.from(file.files ?? []);
      file.value = '';
      if (!files.length || !this.active || this.study) return;
      const revision = this.contextRevision;
      try {
        const data = await importTransportFiles(files);
        if (this.contextRevision !== revision) return;
        const shape = { ...data, id: crypto.randomUUID() };
        this.uploads.push(shape);
        this.selection.ids[this.selection.ids.length - 1] = shape.id;
        this.populate();
        this.updateRequest();
      } catch (error) { if (this.contextRevision === revision) this.reportError(error); }
    });
  }

  enter(shapes: TransportShape[], defaultFrom: string, defaultTo: string, study?: { key: object; progress: number },
    defaultTriangle?: readonly string[]) {
    this.shapes = shapes;
    this.pairDefaults = [defaultFrom, defaultTo];
    this.triangleDefaults = defaultTriangle?.length === 3 ? defaultTriangle : undefined;
    if (study && this.study?.key !== study.key) this.study = { key: study.key, selection: makeSelection(2) };
    if (!study) this.study = undefined;
    this.activateSelection(study?.progress);
  }

  private activateSelection(studyProgress?: number) {
    const triangle = !this.study && this.regularMode === 'triangle' ? this.triangleDefaults : undefined;
    const selection = this.study?.selection ?? (triangle ? this.regularTriangle : this.regularPair);
    const entering = !this.active || this.selection !== selection;
    if (entering) {
      this.contextRevision++;
      if (studyProgress !== undefined) selection.progress = studyProgress;
    }
    this.active = true;
    this.selection = selection;
    if (this.mode) {
      this.mode.value = this.triangleMode ? 'triangle' : 'pair';
      this.mode.disabled = Boolean(this.study) || !this.triangleDefaults;
    }
    const available = this.availableShapes();
    const defaults = triangle ?? this.pairDefaults;
    const validId = (id: string, fallback: string) => available.find(item => item.id === id)?.id
      ?? available.find(item => item.id === fallback)?.id ?? available[0]?.id ?? '';
    selection.ids = selection.ids.map((id, i) => validId(id, defaults[i]));
    this.populate();
    this.updateRequest(entering);
    if (entering) this.controls?.modeChanged();
  }

  leave(resetSelection = false) {
    if (this.active) {
      this.contextRevision++;
      this.active = false;
      this.request = undefined;
      this.clearPreview();
      this.failed = false;
      this.stop();
    }
    if (resetSelection) {
      this.regularPair = this.selection = makeSelection(2);
      this.regularTriangle = makeSelection(3);
      this.weights = defaultWeights;
      this.study = undefined;
    }
  }

  get displayed() { return this.points; }
  get displayedColors() { return this.rgb; }
  get progress() { return this.selection.progress; }
  get triangleMode() { return this.active && this.selection === this.regularTriangle; }

  setWeights(weights: readonly number[]) {
    if (!this.triangleMode || weights.length !== 3 || weights.some(weight => !Number.isFinite(weight) || weight < 0)) return;
    const maximum = Math.max(...weights);
    if (maximum === 0) return;
    const scaled = weights.map(weight => weight / maximum);
    const total = scaled[0] + scaled[1] + scaled[2];
    this.weights = scaled.map(weight => weight / total);
    if (this.displayed) this.paint();
    else this.refreshControls();
  }

  private availableShapes() {
    return this.study ? this.shapes : [...this.shapes, ...this.uploads];
  }

  private populate() {
    const shapes = this.availableShapes();
    for (const [slot, select] of this.selectors.entries()) {
      if (!select) continue;
      select.replaceChildren(...shapes.map(shape => new Option(shape.name, shape.id)));
      select.value = this.selection.ids[slot] ?? '';
    }
  }

  get stats() {
    if (this.failed) return tr('Transport unavailable', '輸送を計算できません');
    if (!this.displayed) return tr('Matching particles…', '粒子の対応を計算中…');
    const n = this.displayed.length / 3;
    if (this.detailPoints) {
      const samples = (this.detailPoints.length / 3).toLocaleString();
      return tr(`${n} transport particles · ${samples} display samples`, `輸送粒子 ${n} 個 · 表示 ${samples} 点`);
    }
    return tr(`${n} particles`, `粒子 ${n} 個`);
  }

  private updateRequest(entering = false) {
    if (!this.active) return;
    const selection = this.selection;
    const available = this.availableShapes();
    const shapes = selection.ids.map(id => available.find(shape => shape.id === id));
    const request = shapes.every(shape => shape !== undefined) ? { selection, shapes } : undefined;
    if (!entering && sameRequest(this.request, request)) {
      this.refreshControls();
      return;
    }
    this.request = request;
    this.failed = !request;
    this.clearPreview();
    this.stop();
    this.draw(null, false);
    if (request) void this.prepare();
  }

  private clearPreview() {
    this.points = null;
    this.rgb = this.detailRgb = this.detailPoints = undefined;
  }

  private async prepare() {
    if (this.working) return;
    this.working = true;
    try {
      while (this.active && this.request) {
        const request = this.request;
        try {
          if (!sameRequest(this.plans.get(request.selection)?.request, request)) {
            const [from, to, third] = request.shapes;
            const job: Job = third ? { type: 'transport-mix', shapes: [from, to, third] } : { type: 'transport', from, to };
            const output = await this.engine.run(job);
            if (request !== this.request) continue;
            const count = request.shapes.length;
            const length = output[0]?.length ?? 0;
            const withDetail = output.length === 4 * count;
            const coarse = withDetail ? output.slice(0, 2 * count) : output;
            const dense = withDetail ? output.slice(2 * count) : [];
            const denseLength = dense[0]?.length ?? 0;
            if (!length || length % 3 || (coarse.length !== count && coarse.length !== 2 * count)
              || coarse.some(array => array.length !== length)
              || (withDetail && (denseLength < length || denseLength % length || dense.some(array => array.length !== denseLength)))) {
              throw new Error('The particle preview needs nonempty finite XYZ positions.');
            }
            this.plans.set(request.selection, {
              request,
              endpoints: coarse.slice(0, count),
              colors: coarse.length === 2 * count ? coarse.slice(count) : undefined,
              detail: withDetail ? { endpoints: dense.slice(0, count), colors: dense.slice(count) } : undefined,
            });
          }
          this.paint(true);
        } catch (error) {
          if (request !== this.request) continue;
          this.plans.delete(request.selection);
          this.clearPreview();
          this.failed = true;
          this.refreshControls();
          this.draw(null, false);
          this.reportError(error);
        }
        break;
      }
    } finally { this.working = false; }
  }

  private paint(frame = false) {
    const plan = this.plans.get(this.selection);
    if (!plan || !this.active || !sameRequest(plan.request, this.request)) return;
    const weights = this.triangleMode ? this.weights : [1 - this.progress, this.progress];
    this.points ??= new Float64Array(plan.endpoints[0].length);
    blendArrays(this.points, plan.endpoints, weights);
    if (plan.colors) {
      this.rgb ??= new Float32Array(this.points.length);
      blendArrays(this.rgb, plan.colors, weights);
    }
    if (plan.detail) {
      this.detailPoints ??= new Float64Array(plan.detail.endpoints[0].length);
      this.detailRgb ??= new Float32Array(this.detailPoints.length);
      blendArrays(this.detailPoints, plan.detail.endpoints, weights);
      blendArrays(this.detailRgb, plan.detail.colors, weights);
    }
    const framingEndpoints = frame ? plan.detail?.endpoints ?? plan.endpoints : undefined;
    this.draw(this.detailPoints ?? this.points, frame, this.detailRgb ?? this.rgb, framingEndpoints);
    this.refreshControls();
  }

  private refreshControls() {
    const [source, target] = this.selectors;
    this.slider.value = String(this.progress);
    document.getElementById('transport-percent')!.textContent = Math.round(100 * this.progress) + '%';
    document.getElementById('transport-start-name')!.textContent = source?.selectedOptions[0]?.text ?? '';
    document.getElementById('transport-end-name')!.textContent = target?.selectedOptions[0]?.text ?? '';
    this.slider.disabled = this.play.disabled = this.triangleMode || !this.displayed;
    const title = this.animation ? tr('Pause', '一時停止') : tr('Play', '再生');
    this.play.title = title;
    this.play.setAttribute('aria-label', title);
    const glyph = this.animation ? 'pause' : 'play';
    if (this.play.dataset.glyph !== glyph) {
      this.play.innerHTML = icon(glyph);
      this.play.dataset.glyph = glyph;
    }
    if (this.controls) {
      const shapes = this.triangleMode && this.request ? this.selection.ids.map((id, slot) => ({
        id: `${slot}/${id}`, name: this.selectors[slot]?.selectedOptions[0]?.text ?? id,
      })) : [];
      this.controls.update(shapes, shapes.length ? this.weights : [], !this.displayed || !this.triangleMode);
    }
  }

  stop() {
    if (this.animation) cancelAnimationFrame(this.animation);
    this.animation = 0;
    this.refreshControls();
  }

  private togglePlayback() {
    if (this.animation) { this.stop(); return; }
    if (!this.displayed || this.triangleMode) return;
    if (this.progress >= 1) this.selection.progress = 0;
    const start = performance.now() - 2500 * this.progress;
    const tick = (now: number) => {
      this.selection.progress = Math.min(1, (now - start) / 2500);
      this.animation = this.progress < 1 ? requestAnimationFrame(tick) : 0;
      this.paint();
    };
    this.animation = requestAnimationFrame(tick);
    this.refreshControls();
  }
}
