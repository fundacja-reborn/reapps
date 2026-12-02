import { defineConfig } from 'tsup';

// Three entries: the dependency-free main entry, the Capacitor one
// (`@reborn/platform/native`) and the desktop (Tauri) one
// (`@reborn/platform/desktop`, no dependency: it reads `window.__TAURI__`).
// Capacitor packages are dependencies, so tsup keeps them external.
const entry = {
  index: 'src/index.ts',
  'native/index': 'src/native/index.ts',
  'desktop/index': 'src/desktop/index.ts'
};

export default defineConfig({
  entry,
  format: ['esm'],
  dts: {
    resolve: true,
    entry,
    compilerOptions: {
      composite: false,
      incremental: false
    }
  },
  sourcemap: false,
  clean: true,
  treeshake: true,
  splitting: false,
  minify: false,
  target: 'es2022',
  outDir: 'dist'
});
