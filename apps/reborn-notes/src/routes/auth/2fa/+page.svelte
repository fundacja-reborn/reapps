<script lang="ts">
	import { API_BASE } from '$lib/utils/api-base';
	import { nativeAuthHeaders } from '$lib/utils/native-client';
	import { persistNativeRefreshToken } from '$lib/utils/native-auth-storage';
	import { nativeSessionHeader, persistNativeSessionId } from '$lib/utils/native-session';
	import { browser } from '$app/environment';
	import { resolve } from '$app/paths';
	import { goto } from '$lib/utils/navigation';
	import { page } from '$app/stores';
	import { t } from '$lib/stores/i18n.store';
	import { authErrorKey } from '@reborn/auth';
	import { recoveryCodesLeftAfterSignIn } from '@reborn/utils';
	import { authStore, CREDENTIALS_KEY, ACCESS_TOKEN_KEY } from '$lib/stores/auth.store';
	import { sessionExpired } from '$lib/stores/sync-status.store';
	import { startAccountSessionSync } from '$lib/services/notes-auth.service';
	import { clearAllUserData, isDatabaseInitialized } from '@reborn/storage';
	import { purgeNativeExports } from '$lib/utils/native-file-export';
	import {
		Card,
		CardContent,
		Label,
		Input,
		Button,
		Alert,
		AlertDescription,
		showRecoveryCodeSignInNotice
	} from '@reborn/ui';
	import { Shield, RefreshCw, KeyRound } from '@lucide/svelte';
	import { onMount, untrack } from 'svelte';
	import {
		clearPending2faPassword,
		pending2faPasswordExpiresIn,
		readPending2faPassword
	} from '$lib/utils/pending-2fa-password';

	let challengeToken = $state('');
	let encryptedMasterKey = $state('');
	let masterKeySalt = $state('');
	let returnTo = $state('/');

	let code = $state('');
	let isLoading = $state(false);
	let error = $state<string | null>(null);
	let showRecoveryInput = $state(false);
	let recoveryCode = $state('');

	$effect(() => {
		if (browser) {
			const url = new URL($page.url);
			// The challenge token (proof of the password step, audit 012 S4) is a
			// credential - it travels via sessionStorage, not the URL.
			challengeToken = sessionStorage.getItem('2fa_challenge_token') ?? '';
			encryptedMasterKey = url.searchParams.get('emk') ?? '';
			masterKeySalt = url.searchParams.get('ms') ?? '';
			returnTo = url.searchParams.get('returnTo') ?? '/';

			if (!challengeToken) {
				untrack(() => goto('/auth/login'));
			}
		}
	});

	// The password from the login page lives no longer than this step: it is
	// dropped when it expires with the challenge while the page is open and
	// whenever the page is left (after a success it is already gone).
	onMount(() => {
		const left = pending2faPasswordExpiresIn();
		const timer = left === null ? undefined : setTimeout(clearPending2faPassword, left);
		return () => {
			clearTimeout(timer);
			clearPending2faPassword();
		};
	});

	async function handleVerify() {
		const codeToVerify = showRecoveryInput ? recoveryCode.trim() : code.trim();
		error = null;
		// Read before the request, so the expiry timer cannot drop it in between.
		// Missing (the page was reloaded): the unlock page asks for it below.
		const savedPassword = readPending2faPassword();

		if (!codeToVerify) {
			error = $t('auth.two_factor.code_required');
			return;
		}

		if (!showRecoveryInput && codeToVerify.length !== 6) {
			error = $t('auth.two_factor.code_6_digits');
			return;
		}

		isLoading = true;

		try {
			const res = await fetch(`${API_BASE}/auth/2fa/verify`, {
				method: 'POST',
				// Native also names the session it still holds, which this login replaces.
				headers: {
					'Content-Type': 'application/json',
					...nativeAuthHeaders(),
					...nativeSessionHeader()
				},
				body: JSON.stringify({ challengeToken, code: codeToVerify })
			});
			const body = await res.json();

			if (!res.ok || !body.success) {
				if (res.status === 401) {
					// Challenge token expired (5-min TTL) or already used - the user
					// must restart from the password step. The back-to-login link is
					// right below the form.
					sessionStorage.removeItem('2fa_challenge_token');
					clearPending2faPassword();
					error = $t('auth.two_factor.challenge_expired');
				} else {
					// The server's `error` is English text for logs: map it, never show it.
					error =
						body.error === 'Invalid verification code'
							? $t('auth.two_factor.invalid_code')
							: $t(authErrorKey(body.error, 'auth.two_factor.failed'));
				}
				isLoading = false;
				return;
			}

			sessionStorage.removeItem('2fa_challenge_token');
			const { data } = body;

			// Save credentials to localStorage (same format as reborn-task - SSO-compatible)
			const credentials = {
				id: data.user.id,
				// refresh_token is managed exclusively via httpOnly cookie (set by server)
				encrypted_master_key: data.encryptedMasterKey ?? encryptedMasterKey,
				master_key_salt: data.masterKeySalt ?? masterKeySalt,
				user_profile: data.user
			};
			localStorage.setItem(CREDENTIALS_KEY, JSON.stringify(credentials));
			localStorage.setItem(ACCESS_TOKEN_KEY, data.access_token);
			// Web: refresh_token is managed exclusively via httpOnly cookie (set by server).
			// Native: persist the body refresh token to secure storage. No-op on web.
			await persistNativeRefreshToken(data.refresh_token);
			// Native: 2FA users get their session created here (not at /login), so the
			// session_id arrives in this response - stash it for device-info + list highlight.
			persistNativeSessionId(data.session_id);

			// Unlock E2E with the password from the login page (pending-2fa-password.ts)
			if (savedPassword) {
				clearPending2faPassword();
				// Replace any previous (local-only or other-account) on-device data
				// before the new session's key + pull. Mirrors loginInNotes, which 2FA
				// users skip: login() returns early at the twoFactorRequired branch,
				// so this page owns the full session finalization.
				if (isDatabaseInitialized()) {
					try {
						await clearAllUserData();
					} catch {
						/* best-effort - the pull below repopulates from the server */
					}
				}
				// Native: files a previous session exported through the share sheet
				// go with its data, as in loginInNotes. No-op on web; never throws.
				await purgeNativeExports();
				sessionExpired.set(false);
				const unlocked = await authStore.unlockE2E(savedPassword);
				// Leave local-only mode + run the first sync so the footer drops
				// "Local only" and the account's notes load now. The +layout one-shot
				// initial-sync effect won't re-fire on a local -> account switch (the
				// master key never leaves memory, so hasE2E never toggles).
				if (unlocked) startAccountSessionSync();
			} else {
				// No saved password - hydrate auth state and let unlock page handle E2E
				authStore.initialize();
			}

			await goto(returnTo);

			// A recovery code is gone once used: say how many are left and point to
			// the 2FA settings. Nothing is shown after a code from the app.
			showRecoveryCodeSignInNotice(recoveryCodesLeftAfterSignIn(data), $t, () => {
				void goto('/settings/security/two-factor');
			});
		} catch (err: unknown) {
			// fetch() rejects with a TypeError when the server can't be reached.
			error = $t(
				err instanceof TypeError ? 'auth.login.errors.network_error' : 'auth.two_factor.failed'
			);
			isLoading = false;
		}
	}
</script>

<svelte:head>
	<title>{$t('auth.two_factor.title')} - re/notes</title>
</svelte:head>

<!-- height/min-height subtract --rn-keyboard-inset (set on :root by the layout's
     visual-viewport tracker) so the soft keyboard does not cover the focused
     code field on iOS native - matches AuthLayout (this page predates it). -->
<div class="relative h-[calc(100dvh-var(--rn-keyboard-inset,0px))] overflow-y-auto">
<div class="flex min-h-[calc(100dvh-var(--rn-keyboard-inset,0px))] items-center justify-center px-4 py-12">
	<div class="w-full max-w-md space-y-6">
		<!-- Header -->
		<div class="text-center space-y-2">
			<div class="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
				<Shield class="h-7 w-7 text-primary" />
			</div>
			<h1 class="text-2xl font-bold tracking-tight">
				{$t('auth.two_factor.title')}
			</h1>
			<p class="text-sm text-muted-foreground">
				{$t('auth.two_factor.totp_desc')}
			</p>
		</div>

		<Card>
			<CardContent class="pt-6">
				{#if !showRecoveryInput}
					<!-- TOTP code input -->
					<form
						onsubmit={(e) => {
							e.preventDefault();
							handleVerify();
						}}
						class="space-y-4"
					>
						<div class="space-y-2">
							<Label for="totp-code">{$t('auth.two_factor.code_label')}</Label>
							<Input
								id="totp-code"
								type="text"
								inputmode="numeric"
								autocomplete="one-time-code"
								oninput={(e) => { const next = e.currentTarget.value.replace(/\D/g, '').slice(0, 6); if (e.currentTarget.value !== next) e.currentTarget.value = next; code = next; }}
								pattern="[0-9]*"
								placeholder="000000"
								bind:value={code}
								disabled={isLoading}
								class="font-mono text-center text-2xl tracking-[0.5em] h-14"
							/>
						</div>

						{#if error}
							<Alert variant="destructive">
								<AlertDescription>{error}</AlertDescription>
							</Alert>
						{/if}

						<Button type="submit" disabled={isLoading} class="w-full h-11">
							{#if isLoading}
								<RefreshCw class="h-4 w-4 me-2 animate-spin" />
								{$t('auth.two_factor.verifying')}
							{:else}
								{$t('auth.two_factor.verify')}
							{/if}
						</Button>
					</form>

					<div class="mt-4 text-center">
						<button
							onclick={() => {
								showRecoveryInput = true;
								error = null;
							}}
							class="text-sm text-muted-foreground hover:text-foreground underline transition-colors"
						>
							<KeyRound class="h-3.5 w-3.5 inline me-1" />
							{$t('auth.two_factor.use_recovery')}
						</button>
					</div>
				{:else}
					<!-- Recovery code input -->
					<form
						onsubmit={(e) => {
							e.preventDefault();
							handleVerify();
						}}
						class="space-y-4"
					>
						<div class="space-y-2">
							<Label for="recovery-code">{$t('auth.two_factor.recovery_label')}</Label>
							<!-- A code is typed by hand from paper or a file: the keyboard
							     must not correct it, and it is no SMS one-time code. -->
							<Input
								id="recovery-code"
								type="text"
								autocomplete="off"
								autocapitalize="characters"
								autocorrect="off"
								spellcheck={false}
								maxlength={20}
								placeholder="XXXXX-XXXXX"
								bind:value={recoveryCode}
								disabled={isLoading}
								aria-describedby="recovery-code-hint"
								class="font-mono text-center text-lg tracking-wider h-12"
							/>
							<p id="recovery-code-hint" class="text-xs text-muted-foreground">
								{$t('auth.second_factor.recovery_hint')}
							</p>
						</div>

						{#if error}
							<Alert variant="destructive">
								<AlertDescription>{error}</AlertDescription>
							</Alert>
						{/if}

						<Button type="submit" disabled={isLoading} class="w-full h-11">
							{#if isLoading}
								<RefreshCw class="h-4 w-4 me-2 animate-spin" />
								{$t('auth.two_factor.verifying')}
							{:else}
								{$t('auth.two_factor.verify')}
							{/if}
						</Button>
					</form>

					<div class="mt-4 text-center">
						<button
							onclick={() => {
								showRecoveryInput = false;
								error = null;
							}}
							class="text-sm text-muted-foreground hover:text-foreground underline transition-colors"
						>
							<Shield class="h-3.5 w-3.5 inline me-1" />
							{$t('auth.two_factor.use_app')}
						</button>
					</div>
				{/if}
			</CardContent>
		</Card>

		<!-- Back to login -->
		<div class="text-center">
			<a
				href={resolve('/auth/login')}
				class="text-sm text-muted-foreground hover:text-foreground underline transition-colors"
			>
				{$t('auth.two_factor.back_to_login')}
			</a>
		</div>
	</div>
</div>
</div>
