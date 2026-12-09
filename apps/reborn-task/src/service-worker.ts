/// <reference types="@sveltejs/kit" />
/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />

import { build, files, version } from '$service-worker';
// Type-only (erased): no @reborn/i18n code runs in the SW, but the string
// tables below are typed against the single locale list, so a new locale
// without SW strings fails svelte-check.
import { formatTimeOfDay, intlLocale, type SupportedLocale } from '@reborn/i18n/config';
import { getTextDirection } from '@reborn/i18n/direction';
import { reminderTaskId, sameOriginTarget } from '$lib/utils/sw-push';

const sw = self as unknown as ServiceWorkerGlobalScope;

// Derive base path from service worker scope (works in both dev and production)
const base = sw.registration?.scope
	? new URL(sw.registration.scope).pathname.replace(/\/$/, '')
	: '';

// Cache names are prefixed with `reborn-task-` so we can isolate them from
// other apps deployed under the same origin (e.g. reborn-notes at /notes).
// The Cache Storage API is per-origin, NOT per-scope - without the prefix,
// each SW would wipe the other app's caches on activate.
const CACHE_PREFIX = 'reborn-task-';
const CACHE = `${CACHE_PREFIX}cache-${version}`;
const ROUTES_CACHE = `${CACHE_PREFIX}routes-${version}`;
const RUNTIME_CACHE = `${CACHE_PREFIX}runtime-${version}`;

const ASSETS = [
	...build, // the app itself
	...files // everything in `static`
];

// Critical routes to pre-cache (static paths) - prefixed with `base` so the
// pre-cache and pattern matching work under sub-path deployments
// (e.g. PUBLIC_BASE_PATH=/task → routes live at /task/auth/login, not /auth/login).
//
// The full list of main app routes is included so a cold PWA start offline
// (from home-screen icon or deep link) finds a cached HTML shell without
// waiting for network failure.
const CRITICAL_ROUTES = [
	`${base}/`,
	`${base}/auth/login`,
	`${base}/auth/register`,
	`${base}/auth/unlock`,
	`${base}/all`,
	`${base}/today`,
	`${base}/upcoming`,
	`${base}/overdue`,
	`${base}/no-date`,
	`${base}/starred`,
	`${base}/completed`,
	`${base}/trash`,
	`${base}/lists`,
	`${base}/profile`
];

// App-shell key used as SPA fallback for any navigation request whose exact
// URL isn't cached. SvelteKit's client router takes over once this HTML loads.
const APP_SHELL = `${base}/`;

// Escape regex meta-characters so `base` can be safely interpolated into a pattern.
const escapedBase = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Patterns for dynamic routes that should be cached - base-aware.
const DYNAMIC_ROUTE_PATTERNS = [
	new RegExp(`^${escapedBase}/lists/[^/]+$`), // /lists/:listId
	new RegExp(`^${escapedBase}/tasks/[^/]+$`) // /tasks/:taskId
];

// Minimal offline HTML shown when even the app shell is missing from cache
// (e.g. first install happened offline). Plain HTML + inline CSS so it does
// not require a CSP nonce. Reload button triggers a normal navigation which
// will retry the fetch handler.
//
// Strings are duplicated per locale (same reason as REMINDER_STRINGS below -
// no @reborn/i18n module can run inside the SW). Pre-built once at SW load.
interface OfflineStrings {
	title: string;
	heading: string;
	description: string;
	reload: string;
}

const OFFLINE_STRINGS: Record<SupportedLocale, OfflineStrings> = {
	en: {
		title: 'Offline - re/task',
		heading: 'No connection',
		description:
			'This page has not been saved to the app cache yet. Connect to the network and try again.',
		reload: 'Try again'
	},
	pl: {
		title: 'Offline - re/task',
		heading: 'Brak połączenia',
		description:
			'Ta strona nie została jeszcze zapisana w pamięci podręcznej aplikacji. Połącz się z siecią i spróbuj ponownie.',
		reload: 'Spróbuj ponownie'
	},
	de: {
		title: 'Offline - re/task',
		heading: 'Keine Verbindung',
		description:
			'Diese Seite wurde noch nicht im App-Cache gespeichert. Stellen Sie eine Netzwerkverbindung her und versuchen Sie es erneut.',
		reload: 'Erneut versuchen'
	},
	fr: {
		title: 'Offline - re/task',
		heading: 'Pas de connexion',
		description:
			"Cette page n'a pas encore été enregistrée dans le cache de l'application. Connectez-vous au réseau et réessayez.",
		reload: 'Réessayer'
	},
	es: {
		title: 'Offline - re/task',
		heading: 'Sin conexión',
		description:
			'Esta página aún no se ha guardado en la caché de la aplicación. Conéctese a la red e inténtelo de nuevo.',
		reload: 'Intentar de nuevo'
	},
	ar: {
		title: 'غير متصل - re/task',
		heading: 'لا يوجد اتصال',
		description:
			'لم تُحفظ هذه الصفحة في ذاكرة التخزين المؤقت للتطبيق بعد. اتصل بالشبكة وحاول مرة أخرى.',
		reload: 'إعادة المحاولة'
	}
};

function buildOfflineHtml(locale: SupportedLocale): string {
	const s = OFFLINE_STRINGS[locale];
	return `<!DOCTYPE html>
<html lang="${locale}" dir="${getTextDirection(locale)}"><head><meta charset="utf-8"><title>${s.title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>html,body{margin:0;height:100%;font-family:system-ui;background:#ffffff;color:#374151;display:flex;align-items:center;justify-content:center}
.box{max-width:320px;text-align:center;padding:24px}
h1{font-size:18px;margin:0 0 8px;font-weight:600}
p{font-size:14px;line-height:1.5;margin:0 0 16px;color:#6b7280}
button{appearance:none;border:0;border-radius:8px;padding:10px 16px;background:#43a047;color:#fff;font-size:14px;font-weight:500;cursor:pointer}
@media (prefers-color-scheme: dark){html,body{background:#0a0a0a;color:#e5e7eb}p{color:#a3a3a3}}
</style></head><body><div class="box"><h1>${s.heading}</h1>
<p>${s.description}</p>
<button onclick="location.reload()">${s.reload}</button></div></body></html>`;
}

const OFFLINE_HTML_BY_LOCALE: Record<SupportedLocale, string> = {
	en: buildOfflineHtml('en'),
	pl: buildOfflineHtml('pl'),
	de: buildOfflineHtml('de'),
	fr: buildOfflineHtml('fr'),
	es: buildOfflineHtml('es'),
	ar: buildOfflineHtml('ar')
};

const OFFLINE_RESPONSE = async (): Promise<Response> => {
	let locale: SupportedLocale = 'en';
	try {
		const db = await openIDBForRead(TASK_DB_NAME);
		if (db) {
			try {
				locale = await readReborTaskLocale(db);
			} finally {
				db.close();
			}
		}
	} catch {
		/* keep default locale */
	}
	return new Response(OFFLINE_HTML_BY_LOCALE[locale], {
		status: 503,
		headers: { 'Content-Type': 'text/html; charset=utf-8' }
	});
};

// Race a network fetch against a short timeout so slow/airplane-mode requests
// don't block the service worker while the OS waits for DNS/TCP to time out
// (30+ seconds on mobile). Rejects on timeout, letting callers fall back to
// cache immediately.
async function fetchWithTimeout(request: Request, timeoutMs: number): Promise<Response> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		return await fetch(request, { signal: controller.signal });
	} finally {
		clearTimeout(timer);
	}
}

// Background refresh for stale-while-revalidate - never throws.
function refreshInBackground(cache: Cache, request: Request, timeoutMs = 5000): Promise<void> {
	return fetchWithTimeout(request, timeoutMs)
		.then((response) => {
			if (response.ok) return cache.put(request, response.clone()).catch(() => {});
		})
		.catch(() => {
			/* best-effort refresh - silent on failure */
		});
}

// Install service worker
sw.addEventListener('install', (event) => {
	// Create a new cache and add all files to it
	async function addFilesToCache() {
		const cache = await caches.open(CACHE);
		// Resilient install: cache each asset individually so a single
		// failure doesn't prevent the rest from being cached.
		await Promise.all(
			ASSETS.map(async (asset) => {
				try {
					await cache.add(asset);
				} catch {
					console.warn(`Failed to pre-cache asset: ${asset}`);
				}
			})
		);

		// Pre-cache critical routes
		const routesCache = await caches.open(ROUTES_CACHE);
		// Try to pre-cache critical routes
		const criticalPromises = CRITICAL_ROUTES.map(async (route) => {
			try {
				const response = await fetch(route);
				if (response.ok) {
					await routesCache.put(route, response);
				}
			} catch {
				console.warn(`Failed to pre-cache route: ${route}`);
			}
		});

		await Promise.all(criticalPromises);
	}

	event.waitUntil(addFilesToCache());
	// Force immediate activation
	sw.skipWaiting();
});

// Activate service worker
sw.addEventListener('activate', (event) => {
	// Remove previous cached data from disk - but ONLY caches owned by this app.
	// Cache Storage is per-origin, so iterating without the prefix filter would
	// wipe out other apps' caches (e.g. reborn-notes) on every activation.
	async function deleteOldCaches() {
		for (const key of await caches.keys()) {
			if (!key.startsWith(CACHE_PREFIX)) continue;
			if (key !== CACHE && key !== ROUTES_CACHE && key !== RUNTIME_CACHE) {
				await caches.delete(key);
			}
		}
	}

	event.waitUntil(deleteOldCaches());
	// Take control of all clients immediately
	sw.clients.claim();
});

// Fetch handler
sw.addEventListener('fetch', (event) => {
	// Ignore POST requests etc
	if (event.request.method !== 'GET') return;

	// Public read-only share routes (`${base}/s/<slug>`) are capability URLs
	// that must always go to the network: max_access_count enforcement and
	// revocation must reflect the server's current state on every open, so
	// serving any cached response here would defeat the access-count gate and
	// let revoked shares keep opening.
	//
	// The API (`${base}/api/`, share snapshots included) is never cached
	// either. The app's data lives in IndexedDB, so offline needs no copy of
	// an API answer; a cached one would outlive sign-out on a shared device
	// (ids, timestamps, the session list), could answer an offline
	// connectivity probe with a stale 200, and the catch-all below would cut
	// API calls off after its 3 s timeout.
	const sharePath = `${base}/s/`;
	const apiPath = `${base}/api/`;
	const reqUrl = new URL(event.request.url);
	if (reqUrl.pathname.startsWith(sharePath) || reqUrl.pathname.startsWith(apiPath)) {
		return;
	}

	async function respond() {
		const url = new URL(event.request.url);
		const cache = await caches.open(CACHE);

		// `build`/`files` can always be served from the cache
		if (ASSETS.includes(url.pathname)) {
			const cachedResponse = await cache.match(url.pathname);
			if (cachedResponse) {
				return cachedResponse;
			}
			// Cross-cache fallback: asset may have been cached at runtime
			const runtimeFallback = await (await caches.open(RUNTIME_CACHE)).match(url.pathname);
			if (runtimeFallback) {
				return runtimeFallback;
			}
		}

		// Check if this is a critical route
		const isCriticalRoute = CRITICAL_ROUTES.includes(url.pathname);

		// Check if this matches a dynamic route pattern
		const isDynamicRoute = DYNAMIC_ROUTE_PATTERNS.some((pattern) => pattern.test(url.pathname));

		// Navigation requests: cache-first with SPA app-shell fallback.
		//
		// We flipped from "network-first with cache fallback" because the old
		// strategy blocked offline cold start - mobile browsers wait 30+ s for
		// `fetch()` to reject before the fallback ran, producing the multi-second
		// splash screen users saw in airplane mode. Cache-first returns the shell
		// immediately and refreshes in the background (stale-while-revalidate).
		if (event.request.mode === 'navigate' || isCriticalRoute || isDynamicRoute) {
			const routesCache = await caches.open(ROUTES_CACHE);

			// 1. Exact URL cached → return immediately, refresh in background.
			const cachedExact = await routesCache.match(event.request);
			if (cachedExact) {
				event.waitUntil(refreshInBackground(routesCache, event.request));
				return cachedExact;
			}

			// 2. SPA fallback - any cached app-shell HTML. SvelteKit's client
			//    router takes over after hydration and resolves the real route.
			const shell = await routesCache.match(APP_SHELL);
			if (shell) {
				// Still try to populate this specific URL in the background so
				// subsequent visits get a perfect match.
				event.waitUntil(refreshInBackground(routesCache, event.request));
				return shell;
			}

			// 3. No cached shell - try network with a short timeout so we don't
			//    hang on a stale DNS lookup.
			try {
				const response = await fetchWithTimeout(event.request, 3000);
				if (response.ok) {
					routesCache.put(event.request, response.clone()).catch(() => {});
				}
				return response;
			} catch {
				// 4. Absolute last resort - minimal inline offline page.
				return await OFFLINE_RESPONSE();
			}
		}

		if (
			url.pathname.startsWith('/_app/') ||
			url.pathname.includes('.js') ||
			url.pathname.includes('.css')
		) {
			// Application code: Stale while revalidate
			const runtimeCache = await caches.open(RUNTIME_CACHE);
			const cachedResponse = await runtimeCache.match(event.request);

			// Return cached version immediately if available
			if (cachedResponse) {
				// Update cache in background (timeout-bounded, silent on failure)
				event.waitUntil(refreshInBackground(runtimeCache, event.request));
				return cachedResponse;
			}

			// No cache, fetch from network with a timeout
			try {
				const response = await fetchWithTimeout(event.request, 3000);

				if (response.ok) {
					runtimeCache.put(event.request, response.clone()).catch(() => {});
				}

				return response;
			} catch {
				// Network failed - cross-cache fallback: check build assets cache
				const buildFallback = await cache.match(url.pathname);
				if (buildFallback) {
					return buildFallback;
				}
				return new Response('Not found', { status: 404 });
			}
		}

		// Other resources: Try network with a timeout, fall back to cache
		try {
			const response = await fetchWithTimeout(event.request, 3000);

			if (response.ok) {
				cache.put(event.request, response.clone()).catch(() => {});
			}

			return response;
		} catch {
			const cachedResponse = await cache.match(event.request);
			if (cachedResponse) {
				return cachedResponse;
			}
		}

		// SvelteKit fetches `__data.json` for any route that has a server load.
		// Offline, we can't reach the server; returning 404 makes SvelteKit
		// render its own 404 page, producing a broken offline cold start.
		// Respond with an empty server-data payload so the universal load
		// (`+layout.ts` / `+page.ts`) still runs and the client router can
		// take over. The shape matches SvelteKit's on-the-wire format for a
		// route with no server data.
		if (url.pathname.endsWith('/__data.json') || url.pathname.endsWith('__data.json')) {
			return new Response(JSON.stringify({ type: 'data', nodes: [] }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' }
			});
		}

		return new Response('Not found', { status: 404 });
	}

	event.respondWith(respond());
});

// ---- Push Notifications ----

interface ScheduledNotification {
	taskId: string;
	title: string;
	body: string;
	fireAt: number; // timestamp ms
	url: string;
}

// In-memory map: taskId → ScheduledNotification
//
// NOTE: We intentionally avoid `setTimeout(delay)` per task - the browser
// terminates idle service workers after ~30 seconds, so any long-lived
// timeouts would be silently lost. Instead, we keep a map of pending
// notifications and a single short-interval poll (`checkNotifications`) that
// fires whichever ones are due. The poll interval (30 s) is short enough to
// stay inside the SW lifecycle, and the main thread re-pushes the schedule
// on `visibilitychange` / a 15-minute timer to recover after the SW is killed.
const scheduledNotifications = new Map<string, ScheduledNotification>();
let checkIntervalId: ReturnType<typeof setInterval> | null = null;
const CHECK_INTERVAL_MS = 30_000;

function ensureCheckInterval(): void {
	if (checkIntervalId !== null) return;
	checkIntervalId = setInterval(checkNotifications, CHECK_INTERVAL_MS);
}

function stopCheckInterval(): void {
	if (checkIntervalId === null) return;
	clearInterval(checkIntervalId);
	checkIntervalId = null;
}

function checkNotifications(): void {
	const now = Date.now();
	for (const [taskId, notification] of scheduledNotifications) {
		if (notification.fireAt <= now) {
			scheduledNotifications.delete(taskId);
			sw.registration.showNotification(notification.title, {
				body: notification.body,
				icon: `${base}/icons/icon-192.png`,
				badge: `${base}/icons/icon-192.png`,
				data: { url: notification.url },
				tag: `task-${taskId}`
			});
		}
	}
	if (scheduledNotifications.size === 0) stopCheckInterval();
}

/**
 * Push event - triggered by server-sent Web Push.
 *
 * The server cron (apps/reborn-task/src/lib/server/push-cron.ts) sends one
 * shape, `{type: 'task_reminder', task_id}`, and NEVER task content. We open
 * local IndexedDB, decrypt the task with the master key (also in IDB after
 * first unlock), and show the real title/body. If the master key is not
 * available (user locked the app since the schedule was registered), fall
 * back to a generic "open the app" notification - tap navigates to the
 * task's URL so the user is prompted to unlock and lands directly on the
 * right task.
 *
 * Any other payload (malformed, or not from the cron) gets the generic
 * reminder that opens the app's start page. Text and links in a push are
 * never shown or opened (`$lib/utils/sw-push.ts`); a notification is still
 * shown because browsers expect one for every push (`userVisibleOnly`).
 *
 * Generic strings are inlined per supported locale (read from app settings
 * IDB). The SW intentionally does NOT import @reborn/i18n - bundle size and
 * the cryptoManager singleton (window/sessionStorage refs) are out of place
 * here. Per planning doc:
 *   docs/development/planning/task-push-notifications-server-side.md
 */
sw.addEventListener('push', (event) => {
	if (!event.data) {
		return;
	}

	let payload: unknown = null;
	try {
		payload = event.data.json();
	} catch {
		/* not JSON: generic reminder below */
	}

	event.waitUntil(handleTaskReminderPush(reminderTaskId(payload)));
});

// ── Task reminder push handler ───────────────────────────────

interface TaskReminderStrings {
	appName: string;
	genericTitle: string;
	genericBody: string;
	bodyTime: (timeFormatted: string) => string;
	bodyToday: string;
	bodyDate: (dateFormatted: string) => string;
	bodyUnknown: string;
}

// Mirrors the keys used in formatReminderBody (reminder-schedule.ts)
// and notifications.task_due.* in the i18n bundles. Duplicated here because
// the SW must run before any module from packages/i18n has loaded.
const REMINDER_STRINGS: Record<SupportedLocale, TaskReminderStrings> = {
	en: {
		appName: 're/task',
		genericTitle: 'Task reminder',
		genericBody: 'You have a task scheduled - open the app to see details.',
		bodyTime: (t) => `Scheduled for ${t}`,
		bodyToday: 'Scheduled for today',
		bodyDate: (d) => `Scheduled for ${d}`,
		bodyUnknown: 'Task reminder'
	},
	pl: {
		appName: 're/task',
		genericTitle: 'Przypomnienie o zadaniu',
		genericBody: 'Masz zaplanowane zadanie - otwórz aplikację, aby zobaczyć szczegóły.',
		bodyTime: (t) => `Zaplanowane na ${t}`,
		bodyToday: 'Zaplanowane na dziś',
		bodyDate: (d) => `Zaplanowane na ${d}`,
		bodyUnknown: 'Przypomnienie o zadaniu'
	},
	de: {
		appName: 're/task',
		genericTitle: 'Aufgabenerinnerung',
		genericBody: 'Sie haben eine geplante Aufgabe - öffnen Sie die App für Details.',
		bodyTime: (t) => `Geplant für ${t}`,
		bodyToday: 'Heute geplant',
		bodyDate: (d) => `Geplant für ${d}`,
		bodyUnknown: 'Aufgabenerinnerung'
	},
	es: {
		appName: 're/task',
		genericTitle: 'Recordatorio de tarea',
		genericBody: 'Tienes una tarea programada - abre la app para ver los detalles.',
		bodyTime: (t) => `Programada para las ${t}`,
		bodyToday: 'Programada para hoy',
		bodyDate: (d) => `Programada para ${d}`,
		bodyUnknown: 'Recordatorio de tarea'
	},
	fr: {
		appName: 're/task',
		genericTitle: 'Rappel de tâche',
		genericBody: "Vous avez une tâche planifiée - ouvrez l'application pour voir les détails.",
		bodyTime: (t) => `Prévue à ${t}`,
		bodyToday: "Prévue aujourd'hui",
		bodyDate: (d) => `Prévue le ${d}`,
		bodyUnknown: 'Rappel de tâche'
	},
	ar: {
		appName: 're/task',
		genericTitle: 'تذكير بمهمة',
		genericBody: 'لديك مهمة مجدولة - افتح التطبيق لعرض التفاصيل.',
		bodyTime: (t) => `مجدولة في الساعة ${t}`,
		bodyToday: 'مجدولة اليوم',
		bodyDate: (d) => `مجدولة بتاريخ ${d}`,
		bodyUnknown: 'تذكير بمهمة'
	}
};

const CRYPTO_DB_NAME = 'reborn_crypto_keys';
const CRYPTO_STORE_NAME = 'master_key';
const CRYPTO_KEY_ID = 'current';
const TASK_DB_NAME = 'Reborn_task_DB';
const TASK_STORE_NAME = 'tasks';
const APP_SETTINGS_STORE_NAME = 'appSettings';
const IDB_OPEN_TIMEOUT_MS = 3_000;

function openIDBForRead(dbName: string): Promise<IDBDatabase | null> {
	return new Promise((resolve) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			resolve(null);
		}, IDB_OPEN_TIMEOUT_MS);

		try {
			// `indexedDB.open` without `version` opens the existing DB and never
			// triggers onupgradeneeded - we must not create or migrate stores
			// from the SW (the main thread owns the schema).
			const req = indexedDB.open(dbName);
			req.onsuccess = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve(req.result);
			};
			req.onerror = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve(null);
			};
			req.onblocked = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				resolve(null);
			};
		} catch {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(null);
		}
	});
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: IDBValidKey): Promise<T | null> {
	return new Promise((resolve) => {
		if (!db.objectStoreNames.contains(storeName)) {
			resolve(null);
			return;
		}
		try {
			const tx = db.transaction(storeName, 'readonly');
			const req = tx.objectStore(storeName).get(key);
			req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
			req.onerror = () => resolve(null);
		} catch {
			resolve(null);
		}
	});
}

function idbGetAll<T>(db: IDBDatabase, storeName: string): Promise<T[]> {
	return new Promise((resolve) => {
		if (!db.objectStoreNames.contains(storeName)) {
			resolve([]);
			return;
		}
		try {
			const tx = db.transaction(storeName, 'readonly');
			const req = tx.objectStore(storeName).getAll();
			req.onsuccess = () => resolve((req.result as T[] | undefined) ?? []);
			req.onerror = () => resolve([]);
		} catch {
			resolve([]);
		}
	});
}

function base64ToBytes(input: string): Uint8Array {
	let s = input.trim().replace(/-/g, '+').replace(/_/g, '/');
	const pad = s.length % 4;
	if (pad === 2) s += '==';
	else if (pad === 3) s += '=';
	const bin = atob(s);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

async function decryptIvCiphertext(value: string, key: CryptoKey): Promise<string | null> {
	const sep = value.indexOf(':');
	if (sep <= 0) return null;
	try {
		const iv = base64ToBytes(value.slice(0, sep));
		const ciphertext = base64ToBytes(value.slice(sep + 1));
		const buf = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: iv.buffer as ArrayBuffer, tagLength: 128 },
			key,
			ciphertext.buffer as ArrayBuffer
		);
		return new TextDecoder().decode(buf);
	} catch {
		return null;
	}
}

interface AppSettingsRecord {
	app_name?: string;
	language?: SupportedLocale;
	timeFormat?: string;
}

interface TaskRecord {
	id: string;
	title_encrypted?: string;
	metadata_encrypted?: string;
}

interface TaskMetadata {
	due_date?: string | null;
	has_time?: boolean;
}

async function readReborTaskSettings(db: IDBDatabase): Promise<AppSettingsRecord | undefined> {
	const all = await idbGetAll<AppSettingsRecord>(db, APP_SETTINGS_STORE_NAME);
	return all.find((s) => s.app_name === 'reborn-task');
}

function reminderLocale(settings: AppSettingsRecord | undefined): SupportedLocale {
	const lang = settings?.language;
	if (lang && lang in REMINDER_STRINGS) return lang;
	return 'en';
}

async function readReborTaskLocale(db: IDBDatabase): Promise<SupportedLocale> {
	return reminderLocale(await readReborTaskSettings(db));
}

function formatBody(
	strings: TaskReminderStrings,
	metadata: TaskMetadata | null,
	locale: SupportedLocale,
	timeFormat: string | undefined
): string {
	if (!metadata?.due_date) return strings.bodyUnknown;
	const due = new Date(metadata.due_date);
	if (Number.isNaN(due.getTime())) return strings.bodyUnknown;

	const localeTag = intlLocale(locale);

	if (metadata.has_time) {
		// The user's 12h/24h setting, as in the app (issue #581); 24h when unknown.
		return strings.bodyTime(formatTimeOfDay(due, locale, timeFormat));
	}

	const today = new Date();
	if (
		due.getUTCFullYear() === today.getFullYear() &&
		due.getUTCMonth() === today.getMonth() &&
		due.getUTCDate() === today.getDate()
	) {
		return strings.bodyToday;
	}

	const taskLocalDay = new Date(
		due.getUTCFullYear(),
		due.getUTCMonth(),
		due.getUTCDate()
	);
	// date-format-ignore: a sentence in a system notification ("... scheduled for November 17, 2026"), outside the app's layout
	const date = taskLocalDay.toLocaleDateString(localeTag, {
		year: 'numeric',
		month: 'long',
		day: 'numeric'
	});
	return strings.bodyDate(date);
}

async function handleTaskReminderPush(taskId: string | null): Promise<void> {
	const url = taskId ? `${base}/tasks/${taskId}` : `${base}/`;

	// English fallback when the IDB locale read fails - keeps notification copy
	// in the project's source-of-truth language.
	let locale: SupportedLocale = 'en';
	let strings = REMINDER_STRINGS[locale];
	let timeFormat: string | undefined;

	try {
		const taskDb = await openIDBForRead(TASK_DB_NAME);
		if (taskDb) {
			try {
				const settings = await readReborTaskSettings(taskDb);
				locale = reminderLocale(settings);
				strings = REMINDER_STRINGS[locale];
				timeFormat = settings?.timeFormat;
			} catch {
				/* keep default locale */
			}
		}

		const cryptoDb = await openIDBForRead(CRYPTO_DB_NAME);
		const masterKey = cryptoDb
			? await idbGet<CryptoKey>(cryptoDb, CRYPTO_STORE_NAME, CRYPTO_KEY_ID)
			: null;
		cryptoDb?.close();

		let title: string | null = null;
		let body: string = strings.bodyUnknown;

		if (taskDb && masterKey && taskId) {
			const task = await idbGet<TaskRecord>(taskDb, TASK_STORE_NAME, taskId);
			if (task) {
				if (task.title_encrypted) {
					title = await decryptIvCiphertext(task.title_encrypted, masterKey);
				}
				if (task.metadata_encrypted) {
					const json = await decryptIvCiphertext(task.metadata_encrypted, masterKey);
					if (json) {
						try {
							const meta = JSON.parse(json) as TaskMetadata;
							body = formatBody(strings, meta, locale, timeFormat);
						} catch {
							/* keep bodyUnknown */
						}
					}
				}
			}
		}
		taskDb?.close();

		const tagSuffix = taskId ?? 'unknown';
		await sw.registration.showNotification(title ?? strings.genericTitle, {
			body: title ? body : strings.genericBody,
			icon: `${base}/icons/icon-192.png`,
			badge: `${base}/icons/icon-192.png`,
			data: { url },
			tag: `task-${tagSuffix}`
		});
	} catch (error) {
		console.warn('handleTaskReminderPush failed, falling back to generic:', error);
		await sw.registration.showNotification(strings.genericTitle, {
			body: strings.genericBody,
			icon: `${base}/icons/icon-192.png`,
			badge: `${base}/icons/icon-192.png`,
			data: { url },
			tag: `task-${taskId ?? 'unknown'}`
		});
	}
}

/**
 * Notification click - focus or open the app
 */
sw.addEventListener('notificationclick', (event) => {
	event.notification.close();

	// Only pages of this app: a notification's URL off this origin (it never
	// should be) opens the start page instead.
	const url = sameOriginTarget(
		(event.notification.data as { url?: unknown } | null)?.url,
		self.location.origin,
		`${base}/`
	);

	event.waitUntil(
		sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
			for (const client of clientList) {
				if (client.url.includes(self.location.origin) && 'focus' in client) {
					client.navigate(url);
					return client.focus();
				}
			}
			return sw.clients.openWindow(url);
		})
	);
});

/**
 * Message handler - schedule/cancel local notifications from the app
 */
sw.addEventListener('message', (event) => {
	const data = event.data as
		| { type: 'SCHEDULE_NOTIFICATION'; notification: ScheduledNotification }
		| { type: 'CANCEL_NOTIFICATION'; taskId: string }
		| { type: 'CANCEL_ALL_NOTIFICATIONS' };

	if (!data?.type) return;

	if (data.type === 'SCHEDULE_NOTIFICATION') {
		const { notification } = data;
		if (notification.fireAt <= Date.now()) return; // already past
		scheduledNotifications.set(notification.taskId, notification);
		ensureCheckInterval();
	} else if (data.type === 'CANCEL_NOTIFICATION') {
		scheduledNotifications.delete(data.taskId);
		if (scheduledNotifications.size === 0) stopCheckInterval();
	} else if (data.type === 'CANCEL_ALL_NOTIFICATIONS') {
		scheduledNotifications.clear();
		stopCheckInterval();
	}
});
