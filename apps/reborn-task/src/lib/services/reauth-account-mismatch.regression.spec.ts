import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Re-auth (session-expired banner) and the unlock fallback sign in with the
 * username stored on this device. Deleting an account frees its name, so the
 * password may open a DIFFERENT account registered under it since. Adopting
 * that session mixed two accounts on one device (smoke 2026-12-05: the old
 * account's tasks shown, the new account's lists undecryptable, new tasks
 * rejected by sync).
 *
 * Source-level, like native-sign-out.regression.spec.ts: the auth service
 * pulls in IndexedDB, crypto and SvelteKit modules that are impractical to
 * mount here. The behaviour itself is tested against the same flow in
 * re/notes (notes-auth.account-mismatch.spec.ts).
 */

const SRC = resolve(__dirname, '../..');
const service = readFileSync(resolve(SRC, 'lib/services/auth-operations.service.ts'), 'utf-8');

function between(src: string, from: string, to: string): string {
	const start = src.indexOf(from);
	expect(start, `not found: ${from}`).toBeGreaterThan(-1);
	const end = src.indexOf(to, start + from.length);
	expect(end, `not found after ${from}: ${to}`).toBeGreaterThan(start);
	return src.slice(start, end);
}

describe('re-auth never adopts a different account', () => {
	const signInStep = between(
		service,
		'private async signInStep(password: string)',
		'async verifyTotpForReauth('
	);

	it('compares the answering account with the stored profile id', () => {
		expect(signInStep).toContain('storedUserId = parsed.user_profile?.id');
		expect(signInStep).toContain('data?.user?.id ?? data?.userId');
		expect(signInStep).toMatch(/accountId !== storedUserId[\s\S]{0,200}kind: 'account_mismatch'/);
	});

	it('names the account it holds and maps the server refusal (409)', () => {
		expect(signInStep).toContain('expectedUserId: storedUserId');
		expect(signInStep).toContain("if (res.status === 409) return { kind: 'account_mismatch' };");
	});

	it('compares before the key wrap is stored or a token is returned', () => {
		const check = signInStep.indexOf("return { kind: 'account_mismatch' }");
		expect(check).toBeGreaterThan(-1);
		expect(signInStep.indexOf('this.storeAccountWrap(data)')).toBeGreaterThan(check);
		expect(signInStep.indexOf('accessToken: data.access_token')).toBeGreaterThan(check);
	});

	it('the unlock fallback reports it without counting a wrong password', () => {
		const unlock = between(
			service,
			'async unlockWithPassword(password: string)',
			'recordAccountUnlockFailure()'
		);
		expect(unlock).toContain(
			"if (fresh.kind === 'account_mismatch') return { kind: 'account_mismatch' };"
		);
	});

	it('the banner and the session prompt can sign out', () => {
		const layout = readFileSync(resolve(SRC, 'routes/+layout.svelte'), 'utf-8');
		expect(layout.match(/onSignOut=\{\(\) => authOperationsService\.logout\(\)\}/g)).toHaveLength(
			2
		);
	});
});
