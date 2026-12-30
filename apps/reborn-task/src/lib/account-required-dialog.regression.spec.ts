import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// In local-only mode an account-only action opens AccountRequiredDialog. The
// dialog had one sentence, about sharing, and the locked "Two-factor
// authentication" row in Settings opened it too. The dialog now takes a
// `reason`: share actions ask for the sentence about sharing, everything else
// gets one that names no feature.

// __dirname, not import.meta.url: this app's tests run in a DOM environment,
// where import.meta.url is not a file: URL.
const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf-8');

const dialog = read('components/shared/AccountRequiredDialog.svelte');
const settings = read('../routes/settings/+page.svelte');
const texts = JSON.parse(
	read('../../../../packages/i18n/src/translations/tasks/en/local_mode.json')
) as Record<string, unknown>;

/** The object literal of the locked row whose title uses `titleKey`. */
function lockedRow(titleKey: string): string {
	const list = settings.slice(settings.indexOf('const lockedAccountSecurityItems'));
	const at = list.indexOf(titleKey);
	expect(at, titleKey).toBeGreaterThan(-1);
	return list.slice(at, list.indexOf('}', list.indexOf('reason:', at)));
}

describe('account-required dialog in local-only mode', () => {
	it('names no feature unless the caller asks for the sharing sentence', () => {
		expect(dialog).toContain("reason = 'feature'");
		expect(dialog).toMatch(
			/reason === 'sharing'\s*\?\s*'local_mode\.account_required_desc'\s*:\s*'local_mode\.feature_required_desc'/
		);
	});

	it('the sentence without a feature name does not mention sharing', () => {
		expect(texts.feature_required_desc).toMatch(/^This feature needs an account\./);
		expect(texts.feature_required_desc).not.toMatch(/shar/i);
		expect(texts.account_required_desc).toMatch(/^Sharing needs an account\./);
	});

	it.each(['components/layout/IconNav.svelte', '../routes/(app)/+layout.svelte'])(
		'%s: a share action asks for the sharing sentence',
		(path) => {
			expect(read(path)).toContain(
				'<AccountRequiredDialog bind:open={accountRequiredOpen} reason="sharing" />'
			);
		}
	);

	it('Settings: the two-factor row gets the sentence without a feature name', () => {
		expect(lockedRow('settings.security.two_factor.title')).toContain("reason: 'feature'");
	});

	it('Settings: the shares row keeps the sharing sentence', () => {
		expect(lockedRow('share.list.settings_title')).toContain("reason: 'sharing'");
	});

	it('Settings: a locked row opens the dialog with its own reason', () => {
		expect(settings).toContain('onclick={() => openAccountRequired(item.reason)}');
		expect(settings).toContain(
			'<AccountRequiredDialog bind:open={accountRequiredOpen} reason={accountRequiredReason} />'
		);
	});
});
