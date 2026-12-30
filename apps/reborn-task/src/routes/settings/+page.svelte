<script lang="ts">
	import { API_BASE } from '$lib/utils/api-base';
	import { onMount } from 'svelte';
	import {
		Palette,
		Bell,
		Shield,
		Info,
		Lock,
		FileDown,
		DatabaseBackup,
		FileUp,
		Monitor,
		RefreshCw,
		Trash2,
		ExternalLink,
		Globe,
		CircleHelp,
		FileText,
		Scale,
		User,
		LogOut,
		StickyNote,
		ShieldAlert,
		ScrollText,
		Share2,
		UserPlus,
		Sparkles,
		AppWindow,
		ChevronRight,
		LockKeyhole,
		Fingerprint
	} from '@lucide/svelte';
	import { t } from '$lib/stores/i18n.store';
	import { locale } from '$lib/stores/i18n.store';
	import { textDirection } from '@reborn/i18n';
	import { dateFormat } from '$lib/stores/app-settings.store';
	import { cn, SettingsLayout, GithubMark, Switch, WhatsNewUnreadDot } from '@reborn/ui';
	import { user, isAuthenticated, isLocalOnly } from '$lib/stores/auth.store';
	import { authOperationsService } from '$lib/services/auth-operations.service';
	import AccountRequiredDialog, {
		type AccountRequiredReason
	} from '$lib/components/shared/AccountRequiredDialog.svelte';
	import { openWhatsNew, whatsNew } from '$lib/stores/whats-new.svelte';
	import {
		isWhatsNewAutoOpenEnabled,
		setWhatsNewAutoOpen
	} from '$lib/services/whats-new.service';
	import { resolve } from '$app/paths';
	import {
		createLogger,
		formatDateWithSetting,
		readRecoveryCodesStatus,
		recoveryCodesLevel,
		twoFactorRowMessage,
		type RecoveryCodesStatus
	} from '@reborn/utils';
	import { getNativeVersionInfo, type NativeVersionInfo } from '$lib/utils/native-version-info';

	const logger = createLogger('SettingsPage');

	// Bypass SvelteKit typed routes for dynamic string hrefs
	const resolveHref = resolve as unknown as (path: string) => string;

	const siteBaseUrl: string =
		(import.meta.env.PUBLIC_SITE_URL as string | undefined) ?? 'https://reapps.eu';

	const notesUrl: string =
		(import.meta.env.PUBLIC_NOTES_URL as string | undefined) ?? 'https://reapps.eu/notes';

	function siteUrl(path: string): string {
		const prefix = $locale !== 'en' ? '/' + $locale : '';
		return `${siteBaseUrl}${prefix}${path}`;
	}

	async function handleLogout() {
		await authOperationsService.logout();
	}

	// Settings structure
	const preferencesSections = [
		{
			title: $t('settings.preferences'),
			items: [
				{
					icon: Palette,
					title: $t('settings.appearance.title'),
					description: $t('settings.appearance.expanded_description', {
						default: 'Motyw aplikacji, język interfejsu, format daty i czasu'
					}),
					href: '/settings/appearance'
				},
				{
					icon: Bell,
					title: $t('settings.notifications.title'),
					description: $t('settings.notifications.expanded_description', {
						default: 'Włączanie powiadomień, dźwięki, czas przypomnień, dzienny raport'
					}),
					href: '/settings/notifications'
				}
			]
		}
	];

	const TWO_FACTOR_HREF = '/settings/security/two-factor';

	const securityItems = [
		{
			icon: Lock,
			title: $t('settings.security.password.title', { default: 'Zmiana hasła' }),
			description: $t('settings.security.password.description', {
				default: 'Zmień hasło do swojego konta'
			}),
			href: '/settings/security/password'
		},
		// Recovery codes have no row of their own: they are part of 2FA and live
		// on its page. This row's description says whether 2FA is on and how
		// many codes are left (`securityItemDescription`).
		{
			icon: Shield,
			title: $t('settings.security.two_factor.title', { default: 'Weryfikacja dwuetapowa' }),
			description: $t('settings.security.two_factor.description', {
				default: 'Dodatkowe zabezpieczenie konta'
			}),
			href: TWO_FACTOR_HREF
		}
	];

	const dataSections = [
		{
			title: $t('settings.data'),
			items: [
				{
					icon: FileDown,
					title: $t('settings.import_export.export_title', { default: 'Eksport danych' }),
					description: $t('settings.import_export.export_description', {
						default: 'Pobierz kopię swoich zadań i list'
					}),
					href: '/settings/import-export#export'
				},
				{
					icon: FileUp,
					title: $t('settings.import_export.import_title', { default: 'Import danych' }),
					description: $t('settings.import_export.import_description', {
						default: 'Przywróć dane z kopii zapasowej'
					}),
					href: '/settings/import-export#import'
				},
				{
					icon: DatabaseBackup,
					title: $t('backup.hub_title'),
					description: $t('backup.hub_desc'),
					href: '/settings/backup'
				}
			]
		}
	];

	const linkItems = [
		{
			icon: Globe,
			title: $t('settings.links.website.title'),
			description: $t('settings.links.website.description'),
			href: siteBaseUrl
		},
		{
			icon: CircleHelp,
			title: $t('settings.links.faq.title'),
			description: $t('settings.links.faq.description'),
			href: siteUrl('/#faq')
		},
		{
			icon: FileText,
			title: $t('settings.links.privacy_policy.title'),
			description: $t('settings.links.privacy_policy.description'),
			href: siteUrl('/privacy')
		},
		{
			icon: Scale,
			title: $t('settings.links.terms.title'),
			description: $t('settings.links.terms.description'),
			href: siteUrl('/terms')
		},
		{
			icon: GithubMark,
			title: $t('settings.links.github.title'),
			description: $t('settings.links.github.description'),
			href: 'https://github.com/fundacja-reborn/reapps'
		},
		{
			icon: ShieldAlert,
			title: $t('settings.links.security_policy.title'),
			description: $t('settings.links.security_policy.description'),
			href: 'https://github.com/fundacja-reborn/reapps?tab=security-ov-file#readme'
		},
		{
			// Notices of the bundled third-party components (MIT / BSD / Apache ask
			// for them with binary distribution).
			icon: ScrollText,
			title: $t('settings.links.licenses.title'),
			description: $t('settings.links.licenses.description'),
			href: 'https://github.com/fundacja-reborn/reapps/blob/main/THIRD-PARTY-NOTICES.md'
		}
	];

	// Account-only security features, surfaced as locked rows in local-only mode
	// so users see what registering unlocks (clicking opens the account-required
	// prompt, mirroring the Share affordance). Curated to genuine account *value* -
	// management-only items (password change, sessions, delete account) are
	// meaningless without an account and stay hidden.
	//
	// `reason` picks the sentence in the prompt: only the shares row is about
	// sharing, the others get the one that names no feature.
	const lockedAccountSecurityItems: {
		icon: typeof Shield;
		title: string;
		description: string;
		reason: AccountRequiredReason;
	}[] = [
		{
			icon: Shield,
			title: $t('settings.security.two_factor.title', { default: 'Weryfikacja dwuetapowa' }),
			description: $t('settings.security.two_factor.description', {
				default: 'Dodatkowe zabezpieczenie konta'
			}),
			reason: 'feature'
		},
		{
			icon: Share2,
			title: $t('share.list.settings_title'),
			description: $t('share.list.settings_desc'),
			reason: 'sharing'
		}
	];

	let accountRequiredOpen = $state(false);
	let accountRequiredReason = $state<AccountRequiredReason>('feature');

	function openAccountRequired(reason: AccountRequiredReason) {
		accountRequiredReason = reason;
		accountRequiredOpen = true;
	}

	// Sessions count
	let sessionsCount = $state<number | null>(null);
	let loadingSessions = $state(true);

	async function loadSessionsCount() {
		const accessToken = localStorage.getItem('access_token');
		// Local-only mode has no account/token - the sessions UI is hidden anyway.
		if (!accessToken) {
			loadingSessions = false;
			return;
		}
		try {
			const response = await fetch(`${API_BASE}/auth/sessions`, {
				headers: { Authorization: `Bearer ${accessToken}` }
			});
			const data = await response.json();
			if (data.success) {
				sessionsCount = data.data.length;
			}
		} catch (err: unknown) {
			logger.error('Failed to load sessions count:', err);
		} finally {
			loadingSessions = false;
		}
	}

	// 2FA row: off, or on with the state of the recovery codes. Null until the
	// status is known (and when it cannot be read): the row then keeps its
	// plain description.
	let twoFactorState = $state<{
		isEnabled: boolean;
		recoveryCodes: RecoveryCodesStatus | null;
	} | null>(null);

	async function loadTwoFactorStatus() {
		const accessToken = localStorage.getItem('access_token');
		// Local-only mode has no account/token - the row is hidden anyway.
		if (!accessToken) return;
		try {
			const response = await fetch(`${API_BASE}/auth/2fa`, {
				headers: { Authorization: `Bearer ${accessToken}` }
			});
			const data = await response.json();
			if (data.success) {
				twoFactorState = {
					isEnabled: data.data.isEnabled === true,
					recoveryCodes: readRecoveryCodesStatus(data.data.recoveryCodes)
				};
			}
		} catch (err: unknown) {
			logger.error('Failed to load the 2FA status:', err);
		}
	}

	// Two codes or fewer: the row says so in the warning colour (guideline 17),
	// so it is seen before the last code is needed.
	const recoveryCodesRunningOut = $derived(
		twoFactorState?.isEnabled === true &&
			twoFactorState.recoveryCodes !== null &&
			recoveryCodesLevel(twoFactorState.recoveryCodes) !== 'ok'
	);

	function securityItemDescription(item: { href: string; description: string }): string {
		if (item.href !== TWO_FACTOR_HREF) return item.description;
		const message = twoFactorRowMessage(twoFactorState);
		return message ? $t(message.key, { values: message.values }) : item.description;
	}

	// Native-only: store-installed version + live backend version (drift detail),
	// as in re/notes. Null on web - the single __APP_VERSION__ line stays there.
	let versionInfo = $state<NativeVersionInfo | null>(null);

	onMount(() => {
		loadSessionsCount();
		void loadTwoFactorStatus();
		void getNativeVersionInfo().then((info) => {
			versionInfo = info;
		});
	});

	const itemClasses = cn(
		'flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/50 rounded-lg'
	);

	// Device-local opt-out of the automatic What's new dialog (highlights then
	// only light the unread dot, like smaller updates).
	let whatsNewAutoOpen = $state(isWhatsNewAutoOpenEnabled('task'));
	function updateWhatsNewAutoOpen(enabled: boolean) {
		whatsNewAutoOpen = enabled;
		setWhatsNewAutoOpen('task', enabled);
	}
</script>

<SettingsLayout title={$t('settings.title')} backHref="/">
	<p class="text-sm text-muted-foreground mb-8">{$t('settings.about.description')}</p>

	<div class="space-y-8">
		<!-- Account (real account session) -->
		{#if $isAuthenticated}
			<div class="space-y-1">
				<h2 class="text-lg font-semibold mb-3">{$t('settings.account.title')}</h2>
				<div class="space-y-1">
					<div class={itemClasses}>
						<User class="h-5 w-5 text-muted-foreground shrink-0" />
						<div class="flex-1 min-w-0">
							<div class="font-medium">{$user?.username ?? 'User'}</div>
							<div class="text-sm text-muted-foreground">
								{#if $user?.created_at}
									{$t('profile.member_since')}
									<bdi dir={$textDirection}
										>{formatDateWithSetting(new Date($user.created_at), $dateFormat)}</bdi
									>
								{/if}
							</div>
						</div>
					</div>
					<button
						type="button"
						onclick={handleLogout}
						class={cn(itemClasses, 'w-full text-destructive hover:bg-destructive/5')}
					>
						<LogOut class="h-5 w-5 shrink-0" />
						<div class="flex-1 min-w-0 text-start">
							<div class="font-medium">{$t('settings.account.log_out')}</div>
						</div>
					</button>
				</div>
			</div>
		{:else if $isLocalOnly}
			<!-- Local-only mode: invite to create an account (keeps existing tasks) -->
			<div class="space-y-1">
				<h2 class="text-lg font-semibold mb-3">{$t('settings.account.title')}</h2>
				<a href={resolve('/auth/register')} class={itemClasses}>
					<UserPlus class="h-5 w-5 text-primary shrink-0" />
					<div class="flex-1 min-w-0">
						<div class="font-medium">{$t('local_mode.create_account')}</div>
						<div class="text-sm text-muted-foreground">
							{$t('local_mode.account_invite_desc')}
						</div>
					</div>
				</a>
				<div class="px-4 pt-1">
					<p class="text-xs text-muted-foreground">{$t('local_mode.backup_reminder')}</p>
				</div>
			</div>
		{/if}
		<!-- Preferences sections -->
		{#each preferencesSections as section}
			<div class="space-y-1">
				<h2 class="text-lg font-semibold mb-3">{section.title}</h2>
				<div class="space-y-1">
					{#each section.items as item}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
					<a href={resolveHref(item.href)} class={itemClasses}>
							<item.icon class="h-5 w-5 text-muted-foreground shrink-0" />
							<div class="flex-1 min-w-0">
								<div class="font-medium">{item.title}</div>
								{#if item.description}
									<div class="text-sm text-muted-foreground">{item.description}</div>
								{/if}
							</div>
						</a>
					{/each}
				</div>
			</div>
		{/each}

		<!-- Security (local-only mode: device passcode + locked account features) -->
		{#if $isLocalOnly}
		<div class="space-y-1">
			<h2 class="text-lg font-semibold mb-3">{$t('settings.security.title')}</h2>
			<div class="space-y-1">
				<a href={resolve('/settings/security/passcode')} class={itemClasses}>
					<Lock class="h-5 w-5 text-muted-foreground shrink-0" />
					<div class="flex-1 min-w-0">
						<div class="font-medium">{$t('local_mode.passcode.settings_item_title')}</div>
						<div class="text-sm text-muted-foreground">
							{$t('local_mode.passcode.settings_item_desc')}
						</div>
					</div>
				</a>
			</div>

			<!-- Account-only features, shown locked to surface what registering
			     unlocks. Each opens the account-required prompt (like Share). -->
			<h3 class="text-sm font-medium text-muted-foreground mt-5 mb-2 px-4">
				{$t('local_mode.account_features_title')}
			</h3>
			<div class="space-y-1">
				{#each lockedAccountSecurityItems as item (item.title)}
					<button
						type="button"
						onclick={() => openAccountRequired(item.reason)}
						class={cn(itemClasses, 'w-full text-start opacity-60')}
					>
						<item.icon class="h-5 w-5 text-muted-foreground shrink-0" />
						<div class="flex-1 min-w-0">
							<div class="font-medium">{item.title}</div>
							<div class="text-sm text-muted-foreground">{item.description}</div>
						</div>
						<Lock class="h-4 w-4 text-muted-foreground shrink-0" />
					</button>
				{/each}
			</div>
		</div>
		{/if}

		<!-- Security section (account-only - hidden in local-only mode) -->
		{#if $isAuthenticated}
		<div class="space-y-1">
			<h2 class="text-lg font-semibold mb-3">{$t('settings.security.title')}</h2>

			<!-- Auth method links -->
			<div class="space-y-1">
				<!-- App Lock: opt-in, off by default, first in the section. Web: the
				     encryption key is kept in memory only and the account password is
				     needed to open the app (guideline 82). Native shell: biometrics or
				     the device PIN gate reading the key from the device vault, as in
				     re/notes (guideline 66). Same place and name, two mechanisms. -->
				<a href={resolve('/settings/security/app-lock')} class={itemClasses}>
					{#if __REBORN_NATIVE__}
						<Fingerprint class="h-5 w-5 text-muted-foreground shrink-0" />
						<div class="flex-1 min-w-0">
							<div class="font-medium">{$t('app_lock.settings_item_title')}</div>
							<div class="text-sm text-muted-foreground">
								{$t('app_lock.settings_item_desc')}
							</div>
						</div>
					{:else}
						<LockKeyhole class="h-5 w-5 text-muted-foreground shrink-0" />
						<div class="flex-1 min-w-0">
							<div class="font-medium">{$t('web_lock.title')}</div>
							<div class="text-sm text-muted-foreground">
								{$t('web_lock.settings_item_desc')}
							</div>
						</div>
					{/if}
				</a>

				{#each securityItems as item}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
				<a href={resolveHref(item.href)} class={itemClasses}>
						<item.icon class="h-5 w-5 text-muted-foreground shrink-0" />
						<div class="flex-1 min-w-0">
							<div class="font-medium">{item.title}</div>
							{#if item.description}
								<div
									class={item.href === TWO_FACTOR_HREF && recoveryCodesRunningOut
										? 'text-sm text-amber-600 dark:text-amber-400'
										: 'text-sm text-muted-foreground'}
								>
									{securityItemDescription(item)}
								</div>
							{/if}
						</div>
					</a>
				{/each}

				<!-- Active read-only shares -->
				<a href={resolve('/settings/security/shares')} class={itemClasses}>
					<Share2 class="h-5 w-5 text-muted-foreground shrink-0" />
					<div class="flex-1 min-w-0">
						<div class="font-medium">{$t('share.list.settings_title')}</div>
						<div class="text-sm text-muted-foreground">
							{$t('share.list.settings_desc')}
						</div>
					</div>
				</a>

				<!-- Active sessions link with counter -->
				<a href={resolve('/settings/security/sessions')} class={itemClasses}>
					<Monitor class="h-5 w-5 text-muted-foreground shrink-0" />
					<div class="flex-1 min-w-0">
						<div class="font-medium flex items-center gap-2">
							{$t('settings.security.sessions.title')}
							{#if loadingSessions}
								<RefreshCw class="h-3.5 w-3.5 animate-spin text-muted-foreground" />
							{:else if sessionsCount !== null}
								<span
									class="inline-flex items-center justify-center rounded-full bg-primary/10 text-primary text-xs font-medium px-2 py-0.5"
								>
									{sessionsCount}
								</span>
							{/if}
						</div>
						<div class="text-sm text-muted-foreground">
							{$t('settings.security.sessions.description')}
						</div>
					</div>
				</a>

				<!-- Delete account -->
				<a
					href={resolve('/settings/security/delete-account')}
					class={cn(itemClasses, 'text-destructive hover:bg-destructive/5')}
				>
					<Trash2 class="h-5 w-5 shrink-0" />
					<div class="flex-1 min-w-0">
						<div class="font-medium">{$t('settings.delete_account.title')}</div>
						<div class="text-sm text-muted-foreground">
							{$t('settings.delete_account.description')}
						</div>
					</div>
				</a>
			</div>
		</div>
		{/if}

		<!-- Data & Info sections -->
		{#each dataSections as section}
			<div class="space-y-1">
				<h2 class="text-lg font-semibold mb-3">{section.title}</h2>
				<div class="space-y-1">
					{#each section.items as item}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
					<a href={resolveHref(item.href)} class={itemClasses}>
							<item.icon class="h-5 w-5 text-muted-foreground shrink-0" />
							<div class="flex-1 min-w-0">
								<div class="font-medium">{item.title}</div>
								{#if item.description}
									<div class="text-sm text-muted-foreground">{item.description}</div>
								{/if}
							</div>
						</a>
					{/each}
				</div>
			</div>
		{/each}

		<!-- Information -->
		<div class="space-y-1">
			<h2 class="text-lg font-semibold mb-3">{$t('settings.information')}</h2>
			<div class="space-y-1">
				<div class={itemClasses}>
					<Info class="h-5 w-5 text-muted-foreground shrink-0" />
					<div class="flex-1 min-w-0">
						<div class="font-medium">{$t('settings.about.name')}</div>
						{#if versionInfo}
							<!-- Native: store-installed version, then the frozen bundled
							     frontend vs the live backend so the drift is visible. -->
							<div class="text-sm text-muted-foreground">
								{$t('settings.about.version')}
								{$t('settings.about.native_app_version', {
									values: { version: versionInfo.appVersion, build: versionInfo.appBuild }
								})}
							</div>
							<div class="text-xs text-muted-foreground">
								{$t('settings.about.frontend_version')}
								{__APP_VERSION__}
								<span aria-hidden="true" class="px-0.5">·</span>
								{$t('settings.about.backend_version')}
								{versionInfo.backendVersion ?? '-'}
							</div>
						{:else}
							<div class="text-sm text-muted-foreground">
								{$t('settings.about.version')}
								{__APP_VERSION__}
							</div>
						{/if}
					</div>
				</div>
				<button
					type="button"
					onclick={() => openWhatsNew()}
					class={cn(itemClasses, 'w-full text-start')}
				>
					<Sparkles class="h-5 w-5 text-muted-foreground shrink-0" />
					<div class="flex-1 min-w-0">
						<div class="flex items-center gap-2 font-medium">
							{$t('whats_new.settings_row')}
							{#if whatsNew.unread}
								<WhatsNewUnreadDot label={$t('whats_new.unread')} />
							{/if}
						</div>
						<div class="text-sm text-muted-foreground">{$t('whats_new.settings_row_desc')}</div>
					</div>
					<ChevronRight class="h-5 w-5 text-muted-foreground shrink-0" />
				</button>
				<div class={itemClasses}>
					<AppWindow class="h-5 w-5 text-muted-foreground shrink-0" />
					<div class="flex-1 min-w-0">
						<label for="whats-new-auto-open" class="block font-medium">{$t('whats_new.auto_open')}</label>
						<div id="whats-new-auto-open-desc" class="text-sm text-muted-foreground">
							{$t('whats_new.auto_open_desc')}
						</div>
					</div>
					<Switch
						id="whats-new-auto-open"
						aria-describedby="whats-new-auto-open-desc"
						checked={whatsNewAutoOpen}
						onCheckedChange={(v: boolean) => updateWhatsNewAutoOpen(v)}
					/>
				</div>
				<div class={itemClasses}>
					<Scale class="h-5 w-5 text-muted-foreground shrink-0" />
					<div class="flex-1 min-w-0">
						<div class="font-medium">{$t('settings.about.license')}</div>
						<div class="text-sm text-muted-foreground">{$t('brand.license')}</div>
					</div>
				</div>
				<div class="px-4 pt-2 pb-1">
					<p class="text-xs text-muted-foreground">
						{$t('brand.copyright', { values: { years: '2025' } })}
					</p>
				</div>
			</div>
		</div>

		<!-- External links -->
		<div class="space-y-1">
			<h2 class="text-lg font-semibold mb-3">{$t('settings.links.title')}</h2>
			<!-- eslint-disable svelte/no-navigation-without-resolve -- external links -->
			<div class="space-y-1">
				<a href={notesUrl} class={itemClasses}>
					<StickyNote class="h-5 w-5 text-muted-foreground shrink-0" />
					<div class="flex-1 min-w-0">
						<div class="font-medium">{$t('settings.about.open_notes')}</div>
					</div>
					<ExternalLink class="h-4 w-4 text-muted-foreground shrink-0" />
				</a>
				{#each linkItems as item}
					<a href={item.href} target="_blank" rel="noopener noreferrer" class={itemClasses}>
						<item.icon class="h-5 w-5 text-muted-foreground shrink-0" />
						<div class="flex-1 min-w-0">
							<div class="font-medium">{item.title}</div>
							{#if item.description}
								<div class="text-sm text-muted-foreground">{item.description}</div>
							{/if}
						</div>
						<ExternalLink class="h-4 w-4 text-muted-foreground shrink-0" />
					</a>
				{/each}
			</div>
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
		</div>
	</div>
</SettingsLayout>

<!-- Account-required prompt (locked security feature tapped in local-only mode) -->
<AccountRequiredDialog bind:open={accountRequiredOpen} reason={accountRequiredReason} />
