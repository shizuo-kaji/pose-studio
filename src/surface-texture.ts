/** Per-triangle-corner OBJ UVs (v grows upward) and top-down sRGB image pixels. */
export interface SurfaceTexture {
  wrap?: 'repeat' | 'clamp';
  uv: Float32Array;
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}
