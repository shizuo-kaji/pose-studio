import { getLocale } from './i18n';

const messages = {
  handleWeights: ['Handle weights', 'ハンドルの重み'],
  euclideanWeights: ['Euclidean distance', 'ユークリッド距離'],
  laplacianWeights: ['Surface Laplacian', '曲面ラプラシアン'],
  textureImportHelp: ['For a texture, select the OBJ and its image together. Include the MTL if available.',
    'テクスチャを使うには、OBJ と画像を一緒に選びます。MTL があれば一緒に選んでください。'],
  flowTarget: ['Target pose', '目標ポーズ'],
  flowAmount: ['Flow progress', 'フローの進行量'],
  flowAttraction: ['Target attraction', '目標への引力'],
  optimalTransport: ['Optimal Transport', '最適輸送'],
  transportMode: ['Transport mode', '輸送モード'],
  transportTriangle: ['Three-shape blend', '3 形状ブレンド'],
  transportPair: ['Two-shape blend', '2 形状ブレンド'],
  transportThird: ['Shape 3', '形状 3'],
  importCloud: ['Add OBJ or XYZ', 'OBJ・XYZ を追加'],
  particleBlend: ['Particle blend', '粒子ブレンド'],
  transportTime: ['Transport progress', '輸送の進行量'],
  pageTitle: ['Pose Studio — Mesh workbench', 'Pose Studio — 3Dメッシュ編集'],
  brandSubtitle: ['Mesh workbench', '3Dメッシュ編集'],
  language: ['Language', '言語'],
  importObj: ['Import OBJ', 'OBJ を読み込む'],
  exportObj: ['Export OBJ', 'OBJ を書き出す'],
  workspaceMode: ['Workspace mode', '作業モード'],
  modeDeform: ['Deform', '変形'],
  modeInterpolate: ['Interpolate', '補間'],
  meshes: ['Meshes', 'メッシュ'],
  explore: ['Explore', '実験'],
  halfTurnStudy: ['Half-turn study', '半回転の実験'],
  halfTurnStudySummary: ['Compare a 180° turn', '180°回転の補間を比較'],
  poseMixer: ['Pose mixer', 'ポーズミキサー'],
  poseMixerSummary: ['Explore N-way weights', '複数ポーズの重みを調整'],
  viewControls: ['View controls', 'ビューの操作'],
  orbitTip: ['Drag background to orbit', '背景をドラッグして回転'],
  zoomTip: ['Scroll to zoom', 'スクロールで拡大・縮小'],
  viewport: ['3D viewport', '3Dビューポート'],
  difference: ['Difference', '差分'],
  differenceMap: ['Difference map', '差分マップ'],
  differenceTip: ['Show vertex displacement', '頂点ごとの変位を表示'],
  wireframe: ['Wireframe', 'ワイヤーフレーム'],
  frame: ['Fit mesh to view', 'メッシュ全体を表示'],
  transformTool: ['Transform tool', '変形ツール'],
  move: ['Move', '移動'],
  moveTip: ['Move (W)', '移動 (W)'],
  rotate: ['Rotate', '回転'],
  rotateTip: ['Rotate (E)', '回転 (E)'],
  scale: ['Scale', '拡縮'],
  scaleTip: ['Scale probe (R)', 'プローブを拡縮 (R)'],
  referenceWire: ['Reference wire', '参照ワイヤー'],
  peekLinearTip: ['Hold to see the same weights with vertex-linear interpolation', '長押しすると同じ重みで頂点を線形補間した結果を表示'],
  inspector: ['Inspector', '設定パネル'],
  deformer: ['Deformer', '変形方法'],
  surfaceArap: ['Surface ARAP', 'サーフェス ARAP'],
  dqSkinning: ['DQ Skinning', 'DQ スキニング'],
  collision: ['Collision', '衝突'],
  probe: ['Probe', 'プローブ'],
  cage: ['Cage', 'ケージ'],
  editHandleTip: ['Drag a point or edit its offset.', '点をドラッグするか、オフセットを入力します。'],
  addCagePoint: ['Add point', '点を追加'],
  meshHandles: ['Mesh handles', 'メッシュのハンドル'],
  removeHandle: ['Remove handle', 'ハンドルを削除'],
  offsetX: ['X offset', 'X 方向のオフセット'],
  offsetY: ['Y offset', 'Y 方向のオフセット'],
  offsetZ: ['Z offset', 'Z 方向のオフセット'],
  rotationX: ['X rotation in degrees', 'X 軸まわりの回転角（度）'],
  rotationY: ['Y rotation in degrees', 'Y 軸まわりの回転角（度）'],
  rotationZ: ['Z rotation in degrees', 'Z 軸まわりの回転角（度）'],
  scaleX: ['X scale factor', 'X 軸の倍率'],
  scaleY: ['Y scale factor', 'Y 軸の倍率'],
  scaleZ: ['Z scale factor', 'Z 軸の倍率'],
  undo: ['Undo', '元に戻す'],
  redo: ['Redo', 'やり直す'],
  revertEdits: ['Revert edits', '編集を取り消す'],
  interpolation: ['Interpolation', '補間'],
  interpolationSummary: ['Preview motion across saved poses.', '保存したポーズの間の動きを確認します。'],
  method: ['Method', '補間方法'],
  shapePreserving: ['Shape-preserving', '形状保持'],
  linear: ['Linear', '線形'],
  nwayBlend: ['N-way Blend', '多ポーズブレンド'],
  shapeMatching: ['Shape Matching', '形状マッチング'],
  weightSliders: ['Weight sliders', '重みスライダー'],
  poseWeights: ['Pose weights', 'ポーズの重み'],
  from: ['From', '開始'],
  to: ['To', '終了'],
  leaveStudy: ['Leave study', '実験を終了'],
  savePose: ['Save pose', 'ポーズを保存'],
  poseTimeline: ['Pose timeline', 'ポーズのタイムライン'],
  poseDialogTitle: ['Save a pose', 'ポーズを保存'],
  poseName: ['Pose name', 'ポーズ名'],
  cancel: ['Cancel', 'キャンセル'],
} satisfies Record<string, readonly [string, string]>;

/** Update the static markup without resetting the current workspace state. */
export function applyStaticLocale(): void {
  const locale = getLocale();
  document.documentElement.lang = locale;
  const column = locale === 'ja' ? 1 : 0;
  const string = (key: string | null) => key && Object.hasOwn(messages, key)
    ? messages[key as keyof typeof messages][column]
    : undefined;

  for (const node of document.querySelectorAll('[data-i18n]')) {
    const label = string(node.getAttribute('data-i18n'));
    if (label !== undefined) node.textContent = label;
  }
  for (const attribute of ['title', 'aria-label']) {
    const source = `data-i18n-${attribute}`;
    for (const node of document.querySelectorAll(`[${source}]`)) {
      const label = string(node.getAttribute(source));
      if (label !== undefined) node.setAttribute(attribute, label);
    }
  }

  const select = document.querySelector<HTMLSelectElement>('#language-select');
  if (select) select.value = locale;
}
