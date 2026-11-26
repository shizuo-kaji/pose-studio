/** The optional RGB values follow x, y, and z on a vertex record. */
export function appendVertexColor(channels: number[], vertexTokens: readonly string[]): void {
  const rgb = vertexTokens.slice(3, 6).map(Number);
  if (rgb.length === 3 && rgb.every((value) => Number.isFinite(value) && value >= 0 && value <= 255)) channels.push(...rgb);
  else channels.push(NaN, NaN, NaN);
}

/** Decode normalized or 8-bit sRGB to working linear RGB. */
export function vertexColors(channels: readonly number[]): Float32Array | undefined {
  if (!channels.some(Number.isFinite)) return;
  const scale = channels.some((value) => value > 1) ? 255 : 1;
  return Float32Array.from(channels, (value) => {
    if (!Number.isFinite(value)) return 0.5;
    const srgb = value / scale;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
}
