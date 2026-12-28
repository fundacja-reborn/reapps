import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';
import { resolve } from 'path';
import { readFileSync } from 'fs';
import tailwindcss from '@tailwindcss/vite';

const rootPkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf-8'));

/** The desktop (Tauri) build: a native build whose shell is not Capacitor. */
const desktopBuild = process.env.BUILD_TARGET === 'native' && process.env.NATIVE_SHELL === 'tauri';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(rootPkg.version),
    // Build-time native flag. Statically `false` on the web build, so every
    // `if (__REBORN_NATIVE__)` branch (and the secure-storage plugin behind it)
    // is dead-code-eliminated - keeping the web bundle byte-identical.
    __REBORN_NATIVE__: JSON.stringify(process.env.BUILD_TARGET === 'native'),
    // Build-time desktop (Tauri) flag: a native build whose shell is Tauri
    // instead of Capacitor (`build-desktop*` targets set NATIVE_SHELL=tauri).
    // `__REBORN_NATIVE__` stays true there - the desktop shell is a native
    // shell (static SPA, token auth, no Service Worker); this flag only picks
    // the desktop implementations where Capacitor plugins do not exist.
    __REBORN_DESKTOP__: JSON.stringify(desktopBuild)
  },
  plugins: [tailwindcss(), sveltekit()],
  // Load .env from monorepo root. Consequence for store builds: every PUBLIC_*
  // the dev box happens to have in that file is baked into the bundle, so the
  // `build-native*` targets pin the user-facing ones inline (process.env wins
  // over .env in Vite's loadEnv). Without the pin a local
  // PUBLIC_SITE_URL=http://localhost:4300 shipped to Play, pointing the
  // donations/changelog/legal links at the dev machine (fixed 2026-07-30);
  // `scripts/build-native-aab.mjs` now re-reads them out of the built AAB.
  envDir: '../../',
  resolve: {
    alias: {
      // Desktop build: Capacitor's core swapped for a stub that only throws.
      // The Capacitor bridges import it statically (iOS boot-wedge rule), so
      // without this the desktop bundle kept the whole package as a
      // side-effect import; the stub also fails the build if desktop code
      // starts using Capacitor (see the stub's header).
      ...(desktopBuild && {
        '@capacitor/core': resolve('./src/lib/platform/desktop-capacitor-stub.ts')
      }),
      $lib: resolve('./src/lib'),
      '@reborn/auth/server': resolve('../../packages/auth/src/server.ts'),
      '@reborn/auth/native-client': resolve('../../packages/auth/src/utils/native-client.ts'),
      '@reborn/auth': resolve('../../packages/auth/src/index.ts'),
      '@reborn/crypto': resolve('../../packages/crypto/src/index.ts'),
      '@reborn/types': resolve('../../packages/types/src/index.ts'),
      '@reborn/utils': resolve('../../packages/utils/src/index.ts'),
      '@reborn/storage': resolve('../../packages/storage/src/index.ts'),
      // Source, like the packages above: a native / desktop build must never
      // bundle a stale `dist` of the backup logic.
      '@reborn/backup': resolve('../../packages/backup/src/index.ts'),
      // Subpaths first, or the alias below would capture them as
      // `index.ts/native` / `index.ts/desktop`.
      '@reborn/platform/native': resolve('../../packages/platform/src/native/index.ts'),
      '@reborn/platform/desktop': resolve('../../packages/platform/src/desktop/index.ts'),
      '@reborn/platform': resolve('../../packages/platform/src/index.ts'),
      // Subpaths first: the alias below would otherwise also capture
      // `@reborn/i18n/direction` / `/config` (used by server code) as
      // `index.ts/direction`.
      '@reborn/i18n/direction': resolve('../../packages/i18n/src/direction.ts'),
      '@reborn/i18n/config': resolve('../../packages/i18n/src/config.ts'),
      '@reborn/i18n': resolve('../../packages/i18n/src/index.ts'),
      // jsPDF's `html()` does `await import("html2canvas")` internally. The
      // upstream package (1.4.1, last released 2022) cannot parse modern CSS
      // color functions like `oklch()` - Tailwind v4 emits oklch in :root
      // variables, and html2canvas reads computed styles across the whole
      // ancestor chain, so it fails on the very first parse. `html2canvas-pro`
      // is the maintained fork that adds oklch / lab / lch support; aliasing
      // here makes jsPDF resolve to it without modifying jsPDF source.
      html2canvas: 'html2canvas-pro'
    }
  },
  server: {
    port: 4201,
    host: 'localhost',
    allowedHosts: ['reapps.eu'],
    // When behind nginx proxy (PUBLIC_BASE_PATH set), HMR connects directly to Vite
    // instead of going through the proxy - avoids WebSocket path mismatch
    ...(process.env.PUBLIC_BASE_PATH && {
      hmr: {
        protocol: 'ws',
        host: 'localhost',
        clientPort: 4201
      }
    })
  },
  optimizeDeps: {
    exclude: ['@prisma/client', '.prisma/client', '@reborn/database']
  },
  ssr: {
    noExternal: process.env.NODE_ENV === 'production' ? [] : [/^@reborn\/(?!database).*/],
    external: ['@reborn/database', '@prisma/client', '.prisma/client']
  },
  build: {
    // Native (Capacitor) + CapacitorHttp: CapacitorHttp patches window.fetch, and
    // Vite's modulePreload polyfill warms cold dynamic-import chunks via that fetch
    // - so first-time lazy imports (CodeMirror code-block languages, jszip
    // export/import, periodic-dedup scan) fail with "Failed to fetch dynamically
    // imported module". Disable preloading on native: the Android System WebView
    // (Chromium) loads chunks via native import() without window.fetch. Web keeps
    // Vite's default preloading.
    modulePreload: process.env.BUILD_TARGET === 'native' ? false : undefined,
    rollupOptions: {
      external: ['@prisma/client', '.prisma/client']
    }
  }
});
