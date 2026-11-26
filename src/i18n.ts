export type Locale = 'en' | 'ja';

const preferenceKey = 'pose-studio/language';

export function preferredLocale(saved: unknown, languages: readonly string[]): Locale {
  if (saved === 'en' || saved === 'ja') return saved;
  for (const language of languages) {
    const base = language.toLowerCase().split('-')[0];
    if (base === 'ja' || base === 'en') return base;
  }
  return 'en';
}

let saved: string | null = null;
try { saved = globalThis.localStorage?.getItem(preferenceKey); } catch { /* Storage may be disabled. */ }
let locale = preferredLocale(saved, globalThis.navigator?.languages ?? []);

export function getLocale(): Locale { return locale; }

export function setLocale(value: Locale) {
  locale = value;
  try { globalThis.localStorage?.setItem(preferenceKey, value); } catch { /* Keep the session preference. */ }
}

export function tr(english: string, japanese: string) {
  return locale === 'ja' ? japanese : english;
}

const samples: Record<string, { name: string; description: string }> = {
  penguin: { name: 'ペンギン', description: '丸いお腹と小さな翼のペンギン。首をかしげたり、翼を振ったりできます。' },
  spiral: { name: 'らせん', description: 'ねじれたリボンを使って、曲げ・回転・伸びを試せます。' },
  sprout: { name: '若葉', description: '陶器の鉢に、しなやかな茎と大きな葉が2枚伸びています。' },
};

export function meshName(mesh: { id: string; name: string }): string {
  const sample = samples[mesh.id.replace(/^legacy-/, '')];
  if (locale !== 'ja' || !sample) return mesh.name;
  return sample.name + (mesh.id.startsWith('legacy-') ? '（旧版）' : '');
}

export function meshDescription(mesh: { id: string; description: string }): string {
  if (locale !== 'ja') return mesh.description;
  if (mesh.id === 'imported' || mesh.id.startsWith('imported-')) return '読み込んだ OBJ メッシュです。表面にハンドルを追加して変形できます。';
  return samples[mesh.id.replace(/^legacy-/, '')]?.description ?? mesh.description;
}

const seedPoseNames: Record<string, string> = {
  Rest: '初期姿勢', 'Little wave': '手を振る', 'Curious lean': '首をかしげる', 'Happy hop': 'ジャンプ',
  'Open coil': 'らせんを開く', 'Double bend': '二段曲げ', 'Counter twist': '逆ひねり',
  Sunward: '陽に向かう', Breeze: 'そよ風', 'New growth': '芽吹き',
};

export function poseName(meshId: string, pose: { id: string; name: string; automaticName?: boolean }): string {
  if (locale !== 'ja') return pose.name;
  if (pose.id === 'study-start') return '元の形状 · 0°';
  if (pose.id === 'study-turn') return '半回転 · 180°';
  if (pose.automaticName) return pose.name.replace(/^Pose (\d+)$/, 'ポーズ $1');
  if (pose.id === 'demo-0' || (samples[meshId.replace(/^legacy-/, '')] && /^demo-\d+$/.test(pose.id))) {
    return seedPoseNames[pose.name] ?? pose.name;
  }
  return pose.name;
}

const handleNames: Record<string, string> = {
  Head: '頭', 'Left flipper': '左の翼', 'Right flipper': '右の翼', Belly: 'お腹', Feet: '足',
  Tip: '先端', 'Upper bend': '上の曲がり', 'Lower bend': '下の曲がり', Base: '根元',
  'Left leaf': '左の葉', 'Right leaf': '右の葉', 'Left fork': '左の分岐', 'Right fork': '右の分岐',
  Stem: '茎', Pot: '鉢',
};
const numberedHandles: Record<string, string> = {
  Handle: 'ハンドル', Joint: '関節', Probe: 'プローブ', Point: '制御点', 'Control point': '制御点', 'Cage point': 'ケージ頂点',
};

export function handleName(meshId: string, { name }: { name: string; index: number }): string {
  if (locale !== 'ja') return name;
  if (samples[meshId.replace(/^legacy-/, '')] && Object.hasOwn(handleNames, name)) return handleNames[name];
  if (name === 'Collider') return '衝突球';
  const numbered = /^(Handle|Joint|Probe|Point|Control point|Cage point) (\d+)$/.exec(name);
  if (numbered) return `${numberedHandles[numbered[1]]} ${numbered[2]}`;
  const corner = /^(Upper|Lower) (left|right) (front|back)$/.exec(name);
  if (corner) return (corner[2] === 'left' ? '左' : '右') + (corner[1] === 'Upper' ? '上' : '下') +
    (corner[3] === 'front' ? '・手前' : '・奥');
  return name;
}
