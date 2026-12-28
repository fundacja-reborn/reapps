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
		// Build-time native (Capacitor) flag. Statically `false` on the web build,
		// so every `if (__REBORN_NATIVE__)` branch (and the Capacitor plugins
		// behind it) is dead-code-eliminated - keeping the web bundle unchanged.
		__REBORN_NATIVE__: JSON.stringify(process.env.BUILD_TARGET === 'native'),
		// Build-time desktop (Tauri) flag: a native build whose shell is Tauri
		// instead of Capacitor (`build-desktop*` targets set NATIVE_SHELL=tauri).
		// `__REBORN_NATIVE__` stays true there - the desktop shell is a native
		// shell (static SPA, token auth, no Service Worker); this flag only picks
		// the desktop implementations where Capacitor plugins do not exist. Same
		// setup as re/notes.
		__REBORN_DESKTOP__: JSON.stringify(desktopBuild)
	},
	plugins: [
		tailwindcss(),
		sveltekit(),
		{
			name: 'fix-svelte-toolbelt',
			enforce: 'pre',
			resolveId(id) {
				if (id === 'svelte-toolbelt') {
					return resolve('../../node_modules/svelte-toolbelt/dist/index.js');
				}
			}
		}
	],
	// Load .env from monorepo root. Consequence for store builds: every PUBLIC_*
	// the dev box happens to have in that file is baked into the bundle, so the
	// `build-native*` targets pin the user-facing ones inline (process.env wins
	// over .env in Vite's loadEnv) - same rule as re/notes (fixed there 2026-07-30).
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
			'@reborn/api-client': resolve('../../packages/api-client/src/index.ts'),
			// Source, like the packages above: a native / desktop build must never
			// bundle a stale `dist` of the backup logic.
			'@reborn/backup': resolve('../../packages/backup/src/index.ts'),
			// Subpaths first, or the alias below would capture them as
			// `index.ts/native` / `index.ts/desktop`.
			'@reborn/platform/native': resolve('../../packages/platform/src/native/index.ts'),
			'@reborn/platform/desktop': resolve('../../packages/platform/src/desktop/index.ts'),
			'@reborn/platform': resolve('../../packages/platform/src/index.ts'),
			// Removed @reborn/ui alias to let Vite use package.json exports
			// Subpaths first: the alias below would otherwise also capture
			// `@reborn/i18n/direction` / `/config` (used by server code) as
			// `index.ts/direction`.
			'@reborn/i18n/direction': resolve('../../packages/i18n/src/direction.ts'),
			'@reborn/i18n/config': resolve('../../packages/i18n/src/config.ts'),
			'@reborn/i18n': resolve('../../packages/i18n/src/index.ts')
		}
	},
	server: {
		port: 4200,
		host: 'localhost',
		allowedHosts: ['reapps.eu'],
		// When behind nginx proxy (PUBLIC_BASE_PATH set), HMR connects directly to Vite
		// instead of going through the proxy - avoids WebSocket path mismatch
		...(process.env.PUBLIC_BASE_PATH && {
			hmr: {
				protocol: 'ws',
				host: 'localhost',
				clientPort: 4200
			}
		}),
		// Warm up files for faster loading
		warmup: {
			clientFiles: [
				'./src/routes/+layout.svelte',
				'./src/routes/+layout.ts',
				'./src/lib/stores/auth.store.ts',
				'./src/lib/stores/decrypted-lists.store.ts',
				'./src/routes/+page.svelte',
				'./src/routes/+page.svelte',
				'./src/routes/auth/login/+page.svelte'
			]
		}
	},
	optimizeDeps: {
		include: [
			'svelte-i18n',
			// NOTE: @reborn/* packages are NOT pre-bundled here - they have resolve.alias
			// entries pointing to source .ts files, so Vite transforms them as app code.
			// Pre-bundling would cache stale versions and break HMR for package changes.
			'@lucide/svelte',
			'clsx',
			'tailwind-merge',
			'dexie',
			'bits-ui',
			'svelte-toolbelt',
			'zod',
			// Add missing dependencies that cause runtime optimization
			'deepmerge',
			'intl-messageformat',
			'jose',
			'uuid',
			'idb',
			'tailwind-variants',
			'class-variance-authority'
		],
		exclude: [
			'@prisma/client',
			'.prisma/client',
			'@reborn/database',
			'@reborn/ui',
			'mode-watcher',
			'svelte-sonner'
		],
		entries: [
			'./src/routes/+layout.ts',
			'./src/routes/+layout.svelte',
			'./src/lib/stores/auth.store.ts',
			'./src/lib/auth/authService.ts'
		]
	},
	ssr: {
		noExternal:
			process.env.NODE_ENV === 'production'
				? ['@lucide/svelte', 'bits-ui', 'svelte-toolbelt', 'runed', 'esm-env']
				: [
						/^@reborn\/(?!database).*/,
						'@lucide/svelte',
						'bits-ui',
						'svelte-toolbelt',
						'runed',
						'esm-env'
					],
		external: ['@reborn/database', '@prisma/client', '.prisma/client']
	},
	build: {
		sourcemap: false,
		rollupOptions: {
			external: ['@prisma/client', '.prisma/client'],
			output: {
				// Split vendor chunks for better caching
				manualChunks: (id) => {
					// Skip SSR externals and node_modules that might be problematic
					if (id.includes('node_modules')) {
						// Group by package name for vendor chunks
						if (id.includes('svelte') || id.includes('@sveltejs/kit')) {
							return 'vendor-svelte';
						}
						if (
							id.includes('clsx') ||
							id.includes('tailwind-merge') ||
							id.includes('tailwind-variants')
						) {
							return 'vendor-ui';
						}
						if (id.includes('dexie') || id.includes('idb')) {
							return 'vendor-storage';
						}
						if (
							id.includes('zod') ||
							id.includes('uuid') ||
							id.includes('deepmerge') ||
							id.includes('intl-messageformat')
						) {
							return 'vendor-utils';
						}
					}
				}
			}
		},
		// Optimize chunk size
		chunkSizeWarningLimit: 1000
	}
});
