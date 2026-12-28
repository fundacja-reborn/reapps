import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('$app/environment', () => ({ browser: true }));

/**
 * Regression: re/task in local-only mode (no account) could show the red
 * "Session expired - click to sign in again" banner right after start.
 *
 * `localOnly` gates every server round-trip of the sync layer. It started as
 * `false` and was set by `initializeAuth()` only after an await, while
 * `network.store.ts` starts a push as soon as the connectivity probe answers
 * "online". When the probe won that race, the operations queued in local-only
 * mode went to the server without a token, the server answered 401 and the
 * session was reported as expired (2 of 5 reloads on the local stack,
 * 2026-12-28). The store now starts from what storage says.
 */
const LOCAL_ID = 'ad202674-cc3b-4622-be0b-330c4db55e2e';

async function loadStore() {
	vi.resetModules();
	return import('./local-mode.store');
}

function markLocalMode(userId = LOCAL_ID) {
	localStorage.setItem('reborn_local_mode', '1');
	localStorage.setItem('reborn_local_user_id', userId);
}

describe('local-mode store - what `localOnly` starts as', () => {
	beforeEach(() => localStorage.clear());
	afterEach(() => localStorage.clear());

	it('is true from the first read when storage says local-only mode', async () => {
		markLocalMode();
		const { localOnly, startsInLocalMode } = await loadStore();
		expect(startsInLocalMode()).toBe(true);
		expect(get(localOnly)).toBe(true);
	});

	it('is false on a device that never entered local-only mode', async () => {
		const { localOnly } = await loadStore();
		expect(get(localOnly)).toBe(false);
	});

	it('is false without a valid local user id, like the boot path', async () => {
		markLocalMode('not-a-uuid');
		const { localOnly } = await loadStore();
		expect(get(localOnly)).toBe(false);
	});

	it('an account session wins over the marker: an access token', async () => {
		markLocalMode();
		localStorage.setItem('access_token', 'token');
		const { localOnly } = await loadStore();
		expect(get(localOnly)).toBe(false);
	});

	it('an account session wins over the marker: stored credentials', async () => {
		markLocalMode();
		localStorage.setItem(
			'reborn_auth_credentials',
			JSON.stringify({ id: 'currentUser', user_profile: { id: 'u1', username: 'someone' } })
		);
		const { localOnly } = await loadStore();
		expect(get(localOnly)).toBe(false);
	});

	it('a credentials entry without a user profile is not an account, as in initializeAuth()', async () => {
		markLocalMode();
		localStorage.setItem('reborn_auth_credentials', JSON.stringify({ id: 'currentUser' }));
		const { localOnly } = await loadStore();
		expect(get(localOnly)).toBe(true);
	});

	it('unreadable credentials do not break the start', async () => {
		markLocalMode();
		localStorage.setItem('reborn_auth_credentials', '{not json');
		const { localOnly } = await loadStore();
		expect(get(localOnly)).toBe(true);
	});
});

describe('the sync layer still gates on `localOnly` before it sends anything', () => {
	const sync = readFileSync(resolve(__dirname, '../services/sync/sync.service.ts'), 'utf-8');

	function body(start: string): string {
		const from = sync.indexOf(start);
		expect(from).toBeGreaterThan(-1);
		return sync.slice(from, from + 600);
	}

	it('the push started by the connectivity probe', () => {
		const push = body('async syncToServer(): Promise<{ failedCount: number }> {');
		expect(push.indexOf('if (get(localOnly)) return')).toBeGreaterThan(-1);
		expect(push.indexOf('if (get(localOnly)) return')).toBeLessThan(push.indexOf('checkOnline()'));
	});

	it('the queue run itself', () => {
		const run = body('private async runOfflineOperations(');
		expect(run.indexOf('if (get(localOnly)) return nothingSent;')).toBeGreaterThan(-1);
		expect(run.indexOf('if (get(localOnly)) return nothingSent;')).toBeLessThan(
			run.indexOf('withQueueLock(')
		);
	});

	it('the store that starts that push reads the same flag', () => {
		const network = readFileSync(resolve(__dirname, './network.store.ts'), 'utf-8');
		expect(network).toContain('syncService.syncToServer()');
	});
});
