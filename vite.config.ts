import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    license: { fileName: 'third-party-licenses.md' },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/three/examples/jsm/controls/')) return 'viewport-controls';
          if (id.includes('/node_modules/three/')) return 'three';
        },
      },
    },
  },
});
