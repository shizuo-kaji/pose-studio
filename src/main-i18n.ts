import { getLocale, tr } from './i18n';
import type { DeformMethod } from './project';

const numericFormats = new Map<string, Intl.NumberFormat>();

export function numberText(value: number, decimals = 0): string {
  const locale = getLocale() === 'ja' ? 'ja-JP' : 'en-US';
  const key = `${locale}/${decimals}`;
  let format = numericFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    numericFormats.set(key, format);
  }
  return format.format(value);
}

export function percentText(value: number, decimals = 0): string {
  return `${numberText(value, decimals)}%`;
}

const controls: Record<DeformMethod, readonly [string, string]> = {
  arap: ['handle', 'ハンドル'],
  dq: ['joint', '関節'],
  collision: ['handle', 'ハンドル'],
  probe: ['probe', 'プローブ'],
  cage: ['cage point', 'ケージ頂点'],
  poisson: ['control point', '制御点'],
  flow: ['target', '目標'],
};

export function controlName(method: DeformMethod, heading = false): string {
  const [english, japanese] = controls[method];
  return tr(heading ? `${english[0].toUpperCase()}${english.slice(1)}s` : english, japanese);
}

export function exampleType(id: string): string {
  if (id.startsWith('legacy-')) return tr('Earlier topology', '旧版トポロジー');
  if (id === 'penguin') return tr('Character', 'キャラクター');
  if (id === 'spiral') return tr('Geometry', '幾何形状');
  if (id === 'sprout') return tr('Botanical', '植物');
  return tr('Custom mesh', 'カスタムメッシュ');
}
