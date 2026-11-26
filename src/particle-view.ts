import { Box3, BufferAttribute, BufferGeometry, Color, DynamicDrawUsage, Points, ShaderMaterial } from 'three';

/** A single draw call with a reusable, unindexed position buffer. */
export class ParticleView {
  private readonly material = new ShaderMaterial({
    uniforms: {
      pixelDiameter: { value: 4 },
      focusDistance: { value: 1 },
      useSurfaceColor: { value: false },
      splatScale: { value: 0 },
      maxDiameter: { value: 32 },
      nearColor: { value: new Color(0xf1e8ff) },
      farColor: { value: new Color(0x877af5) },
    },
    transparent: true,
    toneMapped: false,
    vertexShader: `
      uniform float pixelDiameter;
      uniform float focusDistance;
      uniform bool useSurfaceColor;
      uniform float splatScale;
      uniform float maxDiameter;
      attribute vec3 surfaceColor;
      varying vec3 sampleColor;
      varying float depthTint;
      void main() {
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        float depth = max(0.001, -view.z);
        gl_Position = projectionMatrix * view;
        gl_PointSize = pixelDiameter * clamp(focusDistance / depth, 0.66, 1.55);
        if (useSurfaceColor) {
          gl_PointSize = clamp(splatScale * projectionMatrix[1][1] / depth, pixelDiameter, maxDiameter);
        }
        sampleColor = surfaceColor;
        depthTint = clamp(0.54 + 1.1 * (1.0 - depth / focusDistance), 0.0, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 nearColor;
      uniform vec3 farColor;
      uniform bool useSurfaceColor;
      varying vec3 sampleColor;
      varying float depthTint;
      void main() {
        vec2 xy = 2.0 * gl_PointCoord - 1.0;
        float r2 = dot(xy, xy);
        if (r2 >= 1.0) discard;
        float alpha = 1.0 - smoothstep(0.52, 1.0, r2);
        vec3 normal = vec3(xy, sqrt(1.0 - r2));
        float light = 0.70 + 0.30 * max(0.0, dot(normal, vec3(-0.35, -0.45, 0.82)));
        vec3 rgb = useSurfaceColor ? sampleColor : mix(farColor, nearColor, depthTint);
        gl_FragColor = vec4(rgb * (useSurfaceColor ? mix(0.94, 1.0, depthTint) : light), alpha);
        #include <colorspace_fragment>
      }
    `,
  });
  readonly object = new Points(new BufferGeometry(), this.material);
  private diameter = 4;
  private worldDiameter = 0;

  constructor() {
    this.object.visible = false;
    // Interpolation can move the cloud outside its previous frame's bounds.
    this.object.frustumCulled = false;
  }

  get visible(): boolean { return this.object.visible; }

  update(positions: Float64Array, colors?: Float32Array, reframe = false): void {
    if (!positions.length || positions.length % 3 !== 0 || !positions.every(Number.isFinite)) {
      throw new RangeError('The particle preview needs nonempty finite XYZ positions.');
    }
    let buffer = this.object.geometry.getAttribute('position') as BufferAttribute | undefined;
    if (colors && colors.length !== positions.length) throw new RangeError('Each particle needs one RGB color.');
    if (!buffer || buffer.array.length !== positions.length) {
      buffer = new BufferAttribute(new Float32Array(positions.length), 3).setUsage(DynamicDrawUsage);
      this.object.geometry.dispose();
      this.object.geometry = new BufferGeometry().setAttribute('position', buffer);
      this.object.geometry.setAttribute('surfaceColor',
        new BufferAttribute(new Float32Array(positions.length), 3).setUsage(DynamicDrawUsage));
      this.diameter = Math.max(2.6, 8.3 - 1.45 * Math.log10(buffer.count));
      reframe = true;
    }
    (buffer.array as Float32Array).set(positions);
    buffer.needsUpdate = true;
    if (colors) {
      const color = this.object.geometry.getAttribute('surfaceColor') as BufferAttribute;
      (color.array as Float32Array).set(colors);
      color.needsUpdate = true;
      if (reframe || !this.material.uniforms.useSurfaceColor.value || !this.visible) {
        const { min, max } = this.bounds();
        this.worldDiameter = 1.9 * max.distanceTo(min) / Math.sqrt(buffer.count);
      }
    }
    this.material.uniforms.useSurfaceColor.value = Boolean(colors);
    this.object.visible = true;
  }

  bounds(): Box3 {
    this.object.geometry.computeBoundingBox();
    return this.object.geometry.boundingBox!.clone();
  }

  setView(distance: number, pixelRatio: number, height: number): void {
    this.material.uniforms.focusDistance.value = Math.max(distance, .001);
    this.material.uniforms.pixelDiameter.value = this.diameter * pixelRatio;
    this.material.uniforms.splatScale.value = .5 * this.worldDiameter * height * pixelRatio;
    this.material.uniforms.maxDiameter.value = 32 * pixelRatio;
  }

  hide(): void { this.object.visible = false; }
}
