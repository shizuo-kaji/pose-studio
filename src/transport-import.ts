import { importPointCloud, importTexturedObj } from './point-cloud-io.ts';
import type { PointCloudAsset } from './point-cloud-io';
import type { SurfaceTexture } from './surface-texture';

const maxFileSize = 10_000_000;
const maxTextureSide = 1024;

interface TextureMap {
  path: string;
  scale: [number, number];
  offset: [number, number];
  wrap: 'repeat' | 'clamp';
}

function unquote(value: string): string {
  return value.trim().replace(/^(["'])(.*)\1$/, '$2');
}

function basename(value: string): string {
  return unquote(value).split(/[/\\]/).pop() ?? '';
}

function sameFile(file: File, path: string): boolean {
  return file.name.toLowerCase() === basename(path).toLowerCase();
}

function mapOptions(value: string): TextureMap {
  const scale: TextureMap['scale'] = [1, 1];
  const offset: TextureMap['offset'] = [0, 0];
  let wrap: TextureMap['wrap'] = 'repeat';
  let remaining = value.trim();
  while (remaining.startsWith('-')) {
    const argument = /^-(\S+)\s+/.exec(remaining);
    if (!argument) throw new Error('Unsupported map_Kd texture options.');
    remaining = remaining.slice(argument[0].length);
    if (argument[1] === 'clamp') {
      const flag = /^(on|off)\s+/i.exec(remaining);
      if (!flag) throw new Error('Unsupported map_Kd texture options.');
      wrap = flag[1].toLowerCase() === 'on' ? 'clamp' : 'repeat';
      remaining = remaining.slice(flag[0].length);
      continue;
    }
    const transform = argument[1] === 's' ? scale : argument[1] === 'o' ? offset : undefined;
    if (!transform) throw new Error('Unsupported map_Kd texture options.');
    for (let i = 0; i < 3; i++) {
      const token = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s+/i.exec(remaining);
      if (!token || !Number.isFinite(Number(token[1]))) {
        if (i === 0) throw new Error('Invalid map_Kd UV transform.');
        break;
      }
      if (i < 2) transform[i] = Number(token[1]);
      remaining = remaining.slice(token[0].length);
    }
  }
  const path = unquote(remaining);
  if (!path) throw new Error('The selected MTL material needs a map_Kd base-color image.');
  return { path, scale, offset, wrap };
}

function readMaterial(source: string, material: string | undefined): TextureMap {
  const maps = new Map<string, string | undefined>();
  let name = '';
  for (const raw of source.split(/\r\n?|\n/)) {
    const line = raw.split('#', 1)[0].trim();
    const definition = /^newmtl\s+(.+)$/i.exec(line);
    const map = /^map_kd\s+(.+)$/i.exec(line);
    if (definition) {
      name = unquote(definition[1]);
      maps.set(name, undefined);
    } else if (map && name) maps.set(name, map[1]);
  }
  const selected = material === undefined && maps.size === 1 ? maps.keys().next().value : unquote(material ?? '');
  if (!selected || !maps.has(selected)) throw new Error('The OBJ material is missing from the selected MTL file.');
  const map = maps.get(selected);
  if (!map) throw new Error('The selected MTL material needs a map_Kd base-color image.');
  return mapOptions(map);
}

async function texturePixels(file: File): Promise<Pick<SurfaceTexture, 'width' | 'height' | 'pixels'>> {
  let image: ImageBitmap;
  try { image = await createImageBitmap(file); }
  catch { throw new Error('The texture image could not be decoded.'); }
  try {
    const ratio = Math.min(1, maxTextureSide / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(ratio * image.width));
    const height = Math.max(1, Math.round(ratio * image.height));
    const options = { colorSpace: 'srgb', willReadFrequently: true } as const;
    let context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (typeof OffscreenCanvas === 'function') context = new OffscreenCanvas(width, height).getContext('2d', options);
    else {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const candidate = canvas.getContext('2d', options);
      context = candidate && 'drawImage' in candidate ? candidate : null;
    }
    if (!context) throw new Error('The browser could not read the texture image.');
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    return { width, height, pixels: context.getImageData(0, 0, width, height).data };
  } catch {
    throw new Error('The browser could not read the texture image.');
  } finally {
    image.close();
  }
}

/** Import one shape and any explicitly selected local material and base-color image. */
export async function importTransportFiles(files: readonly File[]): Promise<PointCloudAsset> {
  if (files.some((file) => file.size > maxFileSize)) throw new Error('Point files must be 10 MB or smaller.');
  const geometry = files.filter((file) => /\.(obj|xyz)$/i.test(file.name.trim()));
  if (geometry.length !== 1) throw new Error('Choose exactly one OBJ or XYZ file.');
  const [mesh] = geometry;
  if (files.length === 1) return importPointCloud(await mesh.text(), mesh.name);
  if (!/\.obj$/i.test(mesh.name.trim())) throw new Error('Only OBJ files can be paired with a material or texture image.');

  const materials = files.filter((file) => /\.mtl$/i.test(file.name.trim()));
  const images = files.filter((file) => /\.(png|jpe?g|webp|avif)$/i.test(file.name.trim()));
  if (materials.length > 1 || images.length > 1 || 1 + materials.length + images.length !== files.length) {
    throw new Error('Use one optional MTL file and one PNG, JPEG, WebP, or AVIF image.');
  }
  const [material] = materials;
  const [image] = images;
  const entry = importTexturedObj(await mesh.text(), mesh.name);
  const uv = entry.uv;
  let wrap: TextureMap['wrap'] = 'repeat';
  if (material) {
    const mentioned = entry.libraries.some((library) => sameFile(material, library)
      || (library.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).some((path) => sameFile(material, path)));
    if (entry.libraries.length && !mentioned) throw new Error('Select the MTL file referenced by the OBJ.');
    if (entry.materials.length !== 1) throw new Error('Textured OBJ import supports one material.');
    const map = readMaterial(await material.text(), entry.materials[0]);
    if (!image || !sameFile(image, map.path)) throw new Error(`Select the map_Kd image “${basename(map.path)}”.`);
    wrap = map.wrap;
    for (let i = 0; i < uv.length; i++) {
      uv[i] = map.scale[i % 2] * uv[i] + map.offset[i % 2];
      if (!Number.isFinite(uv[i])) throw new Error('Invalid map_Kd UV transform.');
    }
  }
  if (!image) throw new Error('Use one optional MTL file and one PNG, JPEG, WebP, or AVIF image.');
  return { ...entry.asset, texture: { uv, wrap, ...await texturePixels(image) } };
}
