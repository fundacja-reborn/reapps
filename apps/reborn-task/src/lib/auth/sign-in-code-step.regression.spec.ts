import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { SUPPORTED_LOCALES } from '@reborn/i18n/config';

/**
 * Regression (2026-12-26, native release smoke): the button under the code
 * field of the sign-in step said "Verify and Enable", the label of the form
 * that turns two-factor authentication on in the settings. Signing in enables
 * nothing; the step uses the shared "Verify" text.
 *
 * Source-level: the page needs $app modules, the session and the crypto
 * manager to mount.
 */
const page = readFileSync(resolve(__dirname, '../../routes/auth/2fa/+page.svelte'), 'utf-8');

describe('sign-in code step', () => {
	it('labels both submit buttons "Verify"', () => {
		expect(page.match(/\$t\('auth\.2fa\.verify_button'\)/g)).toHaveLength(2);
	});

	it('does not borrow the label of the form that enables 2FA', () => {
		expect(page).not.toContain('settings.profile.verify_and_enable');
	});

	it('has the shared text in every language', () => {
		for (const locale of SUPPORTED_LOCALES) {
			const common = JSON.parse(
				readFileSync(
					resolve(__dirname, `../../../../../packages/i18n/src/translations/common/${locale}.json`),
					'utf-8'
				)
			) as { auth?: { '2fa'?: { verify_button?: string } } };
			expect(common.auth?.['2fa']?.verify_button, locale).toBeTruthy();
		}
	});
});
