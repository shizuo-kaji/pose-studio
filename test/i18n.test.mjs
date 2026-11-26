import assert from 'node:assert/strict';
import test from 'node:test';
import { errorText } from '../src/error-i18n.ts';
import { importObj, persistProject, restoreProject } from '../src/project.ts';

const preferenceKey = 'pose-studio/language';
const obj = '# Tetrahedron\n\nv 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 3 2\nf 1 2 4\nf 1 4 3\nf 2 3 4';
let loads = 0;

function mockBrowser(t, languages, denied = false) {
  const state = new Map();
  const globals = {
    navigator: { value: { languages } },
    localStorage: {
      get() {
        if (denied) throw new Error('Storage is denied');
        return {
          getItem: key => state.get(key) ?? null,
          setItem: (key, value) => state.set(key, String(value)),
        };
      },
    },
  };
  for (const [key, descriptor] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  return state;
}

function reloadLocale() {
  const url = new URL('../src/i18n.ts', import.meta.url);
  url.searchParams.set('load', String(++loads));
  return import(url.href);
}

test('stored locales take precedence, otherwise browser preferences stay in order', async t => {
  const storage = mockBrowser(t, ['es', 'ja-JP', 'en-GB']);
  storage.set(preferenceKey, 'de');
  const firstVisit = await reloadLocale();
  const { preferredLocale } = firstVisit;
  assert.equal(preferredLocale('en', ['ja-JP']), 'en');
  assert.equal(preferredLocale('ja', ['en-US']), 'ja');
  assert.equal(preferredLocale(undefined, ['fr-FR', 'JA-jp', 'en-US']), 'ja');
  assert.equal(preferredLocale('stale', ['fr-FR', 'en-GB', 'ja-JP']), 'en');
  assert.equal(preferredLocale(null, ['fr-FR']), 'en');

  assert.equal(firstVisit.getLocale(), 'ja');
  firstVisit.setLocale('en');
  assert.equal(storage.get(preferenceKey), 'en');
  assert.equal((await reloadLocale()).getLocale(), 'en');
});

test('denied storage still allows a browser default and an in-session language choice', async t => {
  mockBrowser(t, ['ja-JP'], true);
  const loaded = await reloadLocale();
  assert.equal(loaded.getLocale(), 'ja');
  assert.doesNotThrow(() => loaded.setLocale('en'));
  assert.equal(loaded.getLocale(), 'en');
  assert.equal((await reloadLocale()).getLocale(), 'ja');
});

test('only built-in or explicitly automatic names are localized, including after reload', async t => {
  const storage = mockBrowser(t, ['ja']);
  const { handleName, meshName, poseName, setLocale } = await reloadLocale();
  assert.equal(meshName({ id: 'penguin', name: 'Penguin' }), 'ペンギン');
  assert.equal(meshName({ id: 'legacy-sprout', name: 'Sprout (legacy)' }), '若葉（旧版）');
  assert.equal(handleName('penguin', { name: 'Head', index: 1 }), '頭');
  assert.equal(handleName('imported-custom', { name: 'Head', index: 1 }), 'Head');
  assert.equal(poseName('penguin', { id: 'demo-1', name: 'Little wave' }), '手を振る');
  assert.equal(poseName('penguin', { id: 'user-pose', name: 'Little wave' }), 'Little wave');

  // Using a built-in-looking filename or title does not change user-authored names.
  const mesh = importObj(obj, 'Penguin.obj');
  const poses = [
    { id: 'demo-0', name: 'Rest' },
    { id: 'named-pose', name: 'Pose 4' },
    { id: 'automatic-pose', name: 'Pose 4', automaticName: true },
    { id: 'named-ja', name: '手を振る' },
  ].map(pose => ({ ...pose, positions: mesh.positions.slice(), handles: [], offsets: [] }));
  assert.ok(persistProject({ mesh, poses, selected: 'automatic-pose', drafts: new Map() }));
  const key = `pose-studio/v1/${mesh.id}`;
  const stored = storage.get(key);
  assert.ok(stored);
  const restored = restoreProject(mesh.id);
  assert.equal(meshName(restored.mesh), 'Penguin');
  assert.equal(restored.selected, 'automatic-pose');
  assert.deepEqual(restored.poses.map(pose => pose.automaticName), [undefined, undefined, true, undefined]);
  assert.deepEqual(restored.poses.map(pose => poseName(mesh.id, pose)), ['初期姿勢', 'Pose 4', 'ポーズ 4', '手を振る']);

  setLocale('en');
  const reopened = restoreProject(mesh.id);
  const english = await reloadLocale();
  assert.equal(english.getLocale(), 'en');
  assert.deepEqual(reopened.poses.map(pose => english.poseName(mesh.id, pose)), ['Rest', 'Pose 4', 'Pose 4', '手を振る']);
  assert.equal(storage.get(key), stored);
});

test('OBJ errors keep line numbers and polygon counts when the locale changes', async t => {
  mockBrowser(t, ['en']);
  const { getLocale, setLocale } = await reloadLocale();
  const cases = [
    { source: obj.replace('f 1 3 2', 'f 1 3 2 4'), english: /line 7 has 4 corners/, japanese: /7 行目は 4 角形/ },
    { source: obj.replace('v 0 1 0', 'v NaN 1 0'), english: /invalid on line 5/, japanese: /5 行目の頂点座標/ },
    { source: obj.replace('f 1 2 4', 'f 1 2 5'), english: /missing vertex on line 8/, japanese: /8 行目の面/ },
  ];
  for (const { source, english, japanese } of cases) {
    assert.throws(() => importObj(source, 'bad.obj'), error => {
      const diagnostic = error.message;
      setLocale('en');
      assert.match(errorText(diagnostic, getLocale()), english);
      setLocale('ja');
      assert.match(errorText(diagnostic, getLocale()), japanese);
      setLocale('en');
      assert.equal(errorText(diagnostic, getLocale()), diagnostic);
      return true;
    });
  }
});
