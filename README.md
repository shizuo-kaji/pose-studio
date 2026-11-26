# Pose Studio

Edit a mesh, save a pose, and blend the shapes in your browser. Start with a penguin, a spiral, or a sprout, or bring your own OBJ.

**[Open Pose Studio on GitHub Pages](https://shizuo-kaji.github.io/pose-studio/)** · [日本語](README.ja.md)

[![A penguin with deformation handles beside a triangle mixing the penguin, spiral and sprout into a point cloud.](docs/pose-studio.png)](https://shizuo-kaji.github.io/pose-studio/)

## Try it

- **Pose a mesh.** Move the penguin’s flipper and save the pose. Deformation tools include surface ARAP, dual-quaternion skinning, probes, cages, collision, Poisson MLS, and ShapeFlow.
- **Blend saved poses.** Scrub the timeline to compare linear, shape-preserving, and shape-matching interpolation, or drag a point in the N-way polygon to mix several poses.
- **Mix different shapes.** Choose **Interpolate → Optimal Transport** and move the point inside the triangle. Each corner gives you one of the three shapes. The center mixes all three equally. You can also blend OBJ or XYZ point clouds and export the result as OBJ.

## Run locally

Requires Node.js 22.12 or later.

```sh
npm ci
npm run dev
```

Run the tests with `npm test` and build the static site with `npm run build`.

## Origins

Pose Studio builds on Shizuo Kaji’s geometry tools for Autodesk Maya. [ShapeFlowMaya](https://github.com/shizuo-kaji/ShapeFlowMaya) · [ProbeDeformerMaya](https://github.com/shizuo-kaji/ProbeDeformerMaya) · [CageDeformerMaya](https://github.com/shizuo-kaji/CageDeformerMaya) · [NWayBlenderMaya](https://github.com/shizuo-kaji/NWayBlenderMaya) · [PoissonMLS](https://github.com/shizuo-kaji/PoissonMLS)
