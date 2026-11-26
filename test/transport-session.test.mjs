import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

let server;
let TransportSession;
let setLocale;
const storageKey = 'pose-studio/transport-mode';
const storage = new Map();
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

before(async () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
  } });
  server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { middlewareMode: true, ws: false, hmr: false, watch: null },
    appType: 'custom',
  });
  ({ TransportSession } = await server.ssrLoadModule('/src/transport-session.ts'));
  ({ setLocale } = await server.ssrLoadModule('/src/i18n.ts'));
});

after(async () => {
  await server?.close();
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else delete globalThis.localStorage;
});

class Control extends EventTarget {
  value = '';
  dataset = {};
  options = [];
  attributes = new Map();

  get valueAsNumber() { return Number(this.value); }
  get selectedOptions() { return this.options.filter(option => option.value === this.value); }
  replaceChildren(...options) { this.options = options; }
  setAttribute(name, value) { this.attributes.set(name, value); }
}

function mount(t, savedMode) {
  const controls = new Map();
  const control = id => {
    if (!controls.has(id)) controls.set(id, new Control());
    return controls.get(id);
  };
  const globals = {
    document: { querySelector: query => control(query.slice(1)), getElementById: control },
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
  };
  const previous = Object.entries(globals).map(([key, value]) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    return [key, descriptor];
  });
  storage.clear();
  if (savedMode) storage.set(storageKey, savedMode);
  setLocale('en');
  const jobs = [];
  const errors = [];
  const frames = [];
  const updates = [];
  const modeChanges = [];
  const session = new TransportSession({
    run(job) {
      return new Promise((resolve, reject) => {
        const shapes = job.type === 'transport-mix' ? job.shapes : [job.from, job.to];
        jobs.push({ job, shapes, finish: (output = shapes.map(shape => shape.positions)) => resolve(output), reject });
      });
    },
  }, (points, frame, colors, framingEndpoints) => {
    frames.push({ points: points?.slice() ?? null, frame, colors: colors?.slice(), framingEndpoints });
  }, error => errors.push(error), {
    update(shapes, weights, disabled) { updates.push({ shapes, weights, disabled }); },
    modeChanged() { modeChanges.push(session.triangleMode); },
  });
  t.after(() => {
    try { session.leave(); }
    finally {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    }
  });
  const change = (id, value, event = 'change') => {
    control(id).value = String(value);
    control(id).dispatchEvent(new Event(event));
  };
  return { control, jobs, frames, errors, session, change, updates, modeChanges };
}

const shape = (id, x) => ({ id, name: id, positions: Float64Array.of(x, 0, 0), indices: new Uint32Array() });

test('study and regular selections and progress stay separate while stale replies are discarded', async t => {
  const { control, jobs, frames, errors, session, change } = mount(t);
  const regular = [shape('regular-a', 0), shape('regular-b', 20), shape('regular-c', 80)];
  const study = [shape('study-start', 100), shape('study-turn', 200)];
  const context = { key: {}, progress: .25 };
  session.enter(regular, 'regular-a', 'regular-b');
  jobs[0].finish();
  await setImmediate();
  assert.equal(session.displayed[0], 10);

  change('transport-to', 'regular-c');
  assert.equal(session.displayed, null);
  assert.equal(frames.at(-1).points, null);
  jobs[1].finish();
  await setImmediate();
  change('transport-time', '.75', 'input');
  assert.equal(session.displayed[0], 60);

  session.enter(study, 'study-start', 'study-turn', context);
  assert.equal(session.displayed, null);
  assert.deepEqual(control('transport-from').options.map(option => option.value), study.map(pose => pose.id));
  assert.equal(control('transport-from').value, 'study-start');
  assert.equal(control('transport-to').value, 'study-turn');
  assert.equal(session.progress, .25);

  session.enter(regular, 'regular-a', 'regular-b');
  assert.equal(control('transport-to').value, 'regular-c');
  assert.equal(session.progress, .75);
  assert.equal(session.displayed, null);
  assert.equal(control('transport-time').disabled, true);
  change('transport-time', '.99', 'input');
  assert.equal(session.displayed, null);
  jobs[2].finish();
  await setImmediate();
  assert.equal(session.displayed[0], 60);
  assert.ok(frames.every(({ points }) => !points || points[0] < 100));
  assert.equal(jobs.length, 3);

  session.enter(study, 'study-start', 'study-turn', context);
  jobs[3].finish();
  await setImmediate();
  assert.equal(session.displayed[0], 125);
  session.enter(regular, 'regular-a', 'regular-b');
  assert.equal(control('transport-to').value, 'regular-c');
  assert.equal(session.displayed[0], 60);
  assert.equal(jobs.length, 4);
  assert.deepEqual(errors, []);
});

test('active pair data changes invalidate ready and pending export while localized names keep the plan', async t => {
  const { control, jobs, frames, errors, session } = mount(t);
  const a = shape('source', 10);
  const b = shape('target', 20);
  session.enter([a, b], a.id, b.id);
  jobs[0].finish();
  await setImmediate();
  assert.equal(session.displayed[0], 15);

  setLocale('ja');
  session.enter([{ ...a, name: '開始形状' }, b], a.id, b.id);
  assert.equal(control('transport-start-name').textContent, '開始形状');
  assert.equal(jobs.length, 1);
  assert.equal(session.displayed[0], 15);

  const changed = shape('target', 40);
  session.enter([a, changed], a.id, b.id);
  assert.equal(session.displayed, null);
  assert.equal(session.stats, '粒子の対応を計算中…');
  assert.equal(frames.at(-1).points, null);
  session.leave(true);
  const other = shape('target', 60);
  session.enter([a, other], a.id, other.id);
  jobs[1].reject(new Error('Old project'));
  await setImmediate();
  assert.equal(session.displayed, null);
  assert.equal(jobs.length, 3);
  assert.deepEqual(errors, []);
  jobs[2].finish();
  await setImmediate();
  assert.equal(session.displayed[0], 35);
});

test('triangle transport uses three slot-ordered endpoints and reuses one assignment for weight changes', async t => {
  const { control, jobs, frames, updates, session, change, modeChanges } = mount(t);
  const poses = [shape('penguin/demo-0', 0), shape('spiral/demo-0', 30), shape('sprout/demo-0', 90)];
  const defaults = poses.map(pose => pose.id);
  session.enter(poses, defaults[2], defaults[0], undefined, defaults);
  assert.deepEqual(modeChanges, [true]);
  assert.equal(control('transport-mode').value, 'triangle');
  assert.equal(control('transport-third').value, defaults[2]);
  assert.equal(jobs[0].job.type, 'transport-mix');
  assert.deepEqual(jobs[0].shapes, poses);
  assert.equal(updates.at(-1).disabled, true);

  jobs[0].finish();
  await setImmediate();
  assert.equal(session.displayed[0], 40);
  assert.equal(updates.at(-1).disabled, false);
  assert.equal(control('transport-time').disabled, true);
  session.setWeights([2, 6, 2]);
  assert.ok(Math.abs(session.displayed[0] - 36) < 1e-12);
  session.setWeights([0, 0, 1]);
  assert.deepEqual(session.displayed, poses[2].positions);
  assert.equal(jobs.length, 1);
  assert.equal(frames.at(-1).frame, false);

  change('transport-third', defaults[1]);
  assert.equal(session.displayed, null);
  assert.equal(updates.at(-1).disabled, true);
  assert.equal(new Set(updates.at(-1).shapes.map(pose => pose.id)).size, 3);
  assert.equal(updates.at(-1).shapes[1].name, updates.at(-1).shapes[2].name);
  assert.deepEqual(jobs[1].shapes, [poses[0], poses[1], poses[1]]);
  jobs[1].finish();
  await setImmediate();
  assert.deepEqual(session.displayed, poses[1].positions);
});

test('transport mode preference is restored, and late triangle results cannot replace a pair or study', async t => {
  const { control, jobs, updates, session, change, modeChanges } = mount(t, 'pair');
  const poses = [shape('a', 0), shape('b', 40), shape('c', 80), shape('d', 120)];
  const defaults = poses.slice(0, 3).map(pose => pose.id);
  session.enter(poses, 'b', 'd', undefined, defaults);
  assert.equal(session.triangleMode, false);
  assert.equal(jobs[0].job.type, 'transport');
  jobs[0].finish();
  await setImmediate();
  change('transport-time', '.25', 'input');
  assert.equal(session.displayed[0], 60);

  change('transport-mode', 'triangle');
  assert.equal(storage.get(storageKey), 'triangle');
  session.setWeights([.5, .25, .25]);
  change('transport-mode', 'pair');
  assert.equal(storage.get(storageKey), 'pair');
  assert.equal(session.displayed, null);
  assert.equal(control('transport-from').value, 'b');
  assert.equal(control('transport-to').value, 'd');
  jobs[1].finish();
  await setImmediate();
  assert.equal(session.displayed[0], 60);
  assert.equal(jobs.length, 2);

  change('transport-mode', 'triangle');
  assert.equal(jobs[2].job.type, 'transport-mix');
  assert.deepEqual(updates.at(-1).weights, [.5, .25, .25]);
  const study = [shape('study-start', 200), shape('study-turn', 400)];
  session.enter(study, 'study-start', 'study-turn', { key: {}, progress: .5 });
  assert.equal(control('transport-mode').disabled, true);
  assert.equal(session.triangleMode, false);
  assert.equal(storage.get(storageKey), 'triangle');
  jobs[2].finish();
  await setImmediate();
  assert.equal(session.displayed, null);
  jobs[3].finish();
  await setImmediate();
  assert.equal(session.displayed[0], 300);
  assert.deepEqual(modeChanges, [false, true, false, true, false]);
});

test('adding a point file replaces only the final triangle slot and keeps the weights', async t => {
  const { control, jobs, updates, session } = mount(t);
  const poses = [shape('a', 0), shape('b', 40), shape('c', 80)];
  session.enter(poses, 'a', 'b', undefined, poses.map(pose => pose.id));
  jobs[0].finish();
  await setImmediate();
  session.setWeights([.5, .25, .25]);

  const upload = control('cloud-file');
  upload.files = [{ size: 6, name: 'New cloud.xyz', text: async () => '1 2 3' }];
  upload.dispatchEvent(new Event('change'));
  await setImmediate();
  assert.equal(session.displayed, null);
  assert.equal(control('transport-from').value, 'a');
  assert.equal(control('transport-to').value, 'b');
  assert.equal(control('transport-third').selectedOptions[0].text, 'New cloud');
  assert.equal(jobs[1].shapes[2].name, 'New cloud');
  assert.deepEqual(updates.at(-1).weights, [.5, .25, .25]);
  jobs[1].finish();
  await setImmediate();
  assert.equal(session.displayed[0], 10);
});

test('pair scrubbing mixes aligned appearance while dense preview stays separate from the export cloud', async t => {
  const { jobs, frames, session, change } = mount(t);
  const a = { ...shape('a', 10), colors: Float32Array.of(1, 0, 0) };
  const b = { ...shape('b', 20), texture: {
    uv: new Float32Array(), width: 1, height: 1, pixels: Uint8ClampedArray.of(0, 0, 255, 255),
  } };
  session.enter([a, b], 'a', 'b');
  const blue = Float64Array.of(0, 0, 1);
  const finePositions = [Float64Array.of(9, 0, 0, 11, 0, 0), Float64Array.of(19, 0, 0, 21, 0, 0)];
  const fineColors = [Float64Array.of(1, 0, 0, 0, 1, 0), Float64Array.of(0, 0, 1, 1, 1, 1)];
  jobs[0].finish([a.positions, b.positions, Float64Array.from(a.colors), blue, ...finePositions, ...fineColors]);
  await setImmediate();
  assert.deepEqual(frames.at(-1).framingEndpoints, finePositions);
  change('transport-time', '.75', 'input');
  assert.deepEqual(session.displayed, Float64Array.of(17.5, 0, 0));
  assert.deepEqual(session.displayedColors, Float32Array.of(.25, 0, .75));
  assert.deepEqual(frames.at(-1).points, Float64Array.of(16.5, 0, 0, 18.5, 0, 0));
  assert.deepEqual(frames.at(-1).colors, Float32Array.of(.25, 0, .75, .75, 1, .75));
  assert.equal(frames.at(-1).framingEndpoints, undefined);
  assert.equal(jobs.length, 1);

  session.enter([a, { ...b, texture: { ...b.texture } }], 'a', 'b');
  assert.equal(jobs.length, 1);
  const changed = { ...b, texture: { ...b.texture, pixels: Uint8ClampedArray.of(0, 255, 0, 255) } };
  session.enter([a, changed], 'a', 'b');
  assert.equal(session.displayed, null);
  assert.equal(session.displayedColors, undefined);
  assert.equal(frames.at(-1).colors, undefined);
  jobs[1].finish([a.positions, changed.positions, Float64Array.from(a.colors), Float64Array.of(0, 1, 0)]);
  await setImmediate();
  assert.deepEqual(session.displayedColors, Float32Array.of(.25, .75, 0));
  assert.deepEqual(frames.at(-1).points, session.displayed);
  assert.deepEqual(frames.at(-1).colors, session.displayedColors);
});

test('triangle weights blend appearance and positions without recomputing assignments', async t => {
  const { jobs, frames, session } = mount(t);
  const poses = [shape('a', 0), shape('b', 40), shape('c', 80)].map((pose, i) => ({
    ...pose, colors: Float32Array.from([0, 1, 2], channel => Number(i === channel)),
  }));
  session.enter(poses, 'a', 'b', undefined, poses.map(pose => pose.id));
  jobs[0].finish([...poses.map(pose => pose.positions), ...poses.map(pose => Float64Array.from(pose.colors))]);
  await setImmediate();
  session.setWeights([.125, .25, .625]);
  assert.deepEqual(session.displayed, Float64Array.of(60, 0, 0));
  assert.deepEqual(session.displayedColors, Float32Array.of(.125, .25, .625));
  assert.deepEqual(frames.at(-1).colors, session.displayedColors);
  session.setWeights([0, 0, 1]);
  assert.deepEqual(session.displayedColors, poses[2].colors);
  assert.equal(jobs.length, 1);
});
