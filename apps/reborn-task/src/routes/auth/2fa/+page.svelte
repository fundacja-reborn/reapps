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
	import { authOperationsService } from '$lib/services/auth-operations.service';
	import { syncService } from '$lib/services/sync.service';
	import { createLogger, recoveryCodesLeftAfterSignIn } from '@reborn/utils';
	import { authErrorKey } from '@reborn/auth';
	import {
		Card,
		CardContent,
		CardHeader,
		CardTitle,
		CardDescription,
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

	const logger = createLogger('2FAVerifyPage');

	let challengeToken = $state('');
	let returnTo = $state('/all');
	let encryptedMasterKey = $state('');
	let masterKeySalt = $state('');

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
			challengeToken = sessionStorage.getItem('2fa_challenge_token') || '';
			returnTo = url.searchParams.get('returnTo') || '/all';
			encryptedMasterKey = url.searchParams.get('emk') || '';
			masterKeySalt = url.searchParams.get('ms') || '';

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
		// Missing (the page was reloaded): the unlock screen asks for it below.
		const password = readPending2faPassword();

		if (!codeToVerify) {
			error = $t('settings.profile.verification_code_required');
			return;
		}

		if (!showRecoveryInput && codeToVerify.length !== 6) {
			error = $t('settings.profile.verification_code_invalid');
			return;
		}

		isLoading = true;

		try {
			const response = await fetch(`${API_BASE}/auth/2fa/verify`, {
				method: 'POST',
				// Native shell: ask for the refresh token in the body (no-op on web).
				// Native also names the session it still holds, which this login replaces.
				headers: {
					'Content-Type': 'application/json',
					...nativeAuthHeaders(),
					...nativeSessionHeader()
				},
				body: JSON.stringify({ challengeToken, code: codeToVerify })
			});

			const data = await response.json();

			if (!response.ok || !data.success) {
				if (response.status === 401) {
					// Challenge token expired (5-min TTL) or already used - the user
					// must restart from the password step. The back-to-login link is
					// right below the form.
					sessionStorage.removeItem('2fa_challenge_token');
					clearPending2faPassword();
					error = $t('auth.2fa.errors.challenge_expired');
				} else {
					// The server's `error` is English text for logs: map it, never show it.
					error =
						data.error === 'Invalid verification code'
							? $t('settings.profile.verification_code_invalid')
							: $t(authErrorKey(data.error, 'auth.2fa.errors.verification_failed'));
				}
				isLoading = false;
				return;
			}

			sessionStorage.removeItem('2fa_challenge_token');

			// Store access token. Web: the refresh token is managed via httpOnly
			// cookie. Native: it came in the body - keep it in the Keychain /
			// Keystore with the session id (both no-ops on web).
			if (data.data.access_token) {
				localStorage.setItem('access_token', data.data.access_token);
			}
			await persistNativeRefreshToken(data.data.refresh_token);
			persistNativeSessionId(data.data.session_id);

			// Set token in sync service
			if (data.data.access_token) {
				syncService.setAuthToken(data.data.access_token);
			}

			logger.info('2FA verification successful, completing login...');

			// Now complete the login flow via AuthService
			// We need to call completeLogin which decrypts master key and initializes E2E
			const { getAuthService, AuthStorageAdapter } = await import('$lib/auth');
			const authService = getAuthService();

			const loginResult = {
				success: true as const,
				user: data.data.user,
				accessToken: data.data.access_token,
				// refresh_token is managed exclusively via httpOnly cookie (set by server)
				encryptedMasterKey: data.data.encryptedMasterKey || encryptedMasterKey,
				masterKeySalt: data.data.masterKeySalt || masterKeySalt
			};

			// The password from the login page unwraps the master key
			// (pending-2fa-password.ts); it is not needed past this point.
			clearPending2faPassword();
			if (password) {
				await authService.completeLogin(loginResult, password);
			} else {
				// A reload of this page dropped the password (it is kept in memory
				// only). Store the account's wrap as completeLogin does - replacing
				// the interim pending-2fa entry of the password step - and let the
				// app's guard send the user to the unlock screen for the password.
				logger.info('No password after 2FA (page reloaded), unlocking on the unlock screen');
				await new AuthStorageAdapter().saveCredentials({
					id: 'currentUser',
					encrypted_master_key: loginResult.encryptedMasterKey,
					master_key_salt: loginResult.masterKeySalt,
					user_profile: loginResult.user
				});
			}

			// Wait for state to settle
			await new Promise((resolve) => setTimeout(resolve, 100));

			logger.info('Redirecting to:', returnTo);
			await goto(returnTo);

			// A recovery code is gone once used: say how many are left and point to
			// the 2FA settings. Nothing is shown after a code from the app.
			showRecoveryCodeSignInNotice(recoveryCodesLeftAfterSignIn(data.data), $t, () => {
				void goto('/settings/security/two-factor');
			});
		} catch (err: unknown) {
			logger.error('2FA verification error:', err);
			// fetch() rejects with a TypeError when the server can't be reached.
			error = $t(
				err instanceof TypeError
					? 'auth.login.errors.network_error'
					: 'auth.2fa.errors.verification_failed'
			);
			isLoading = false;
		}
	}
</script>

<div class="flex min-h-screen items-center justify-center px-4 py-12">
	<div class="w-full max-w-md space-y-6">
		<!-- Header -->
		<div class="text-center space-y-2">
			<div class="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-primary/10">
				<Shield class="h-7 w-7 text-primary" />
			</div>
			<h1 class="text-2xl font-bold tracking-tight">
				{$t('settings.profile.two_factor_auth')}
			</h1>
			{#if !showRecoveryInput}
				<p class="text-sm text-muted-foreground">
					{$t('settings.profile.two_factor_auth_step3')}
				</p>
			{/if}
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
							<Label for="totp-code">{$t('settings.profile.verification_code')}</Label>
							<Input
								id="totp-code"
								type="text"
								inputmode="numeric"
								autocomplete="one-time-code"
								oninput={(e) => {
									const next = e.currentTarget.value.replace(/\D/g, '').slice(0, 6);
									if (e.currentTarget.value !== next) e.currentTarget.value = next;
									code = next;
								}}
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
								{$t('common.loading')}
							{:else}
								{$t('auth.2fa.verify_button')}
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
							{$t('auth.session.use_recovery')}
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
							<Label for="recovery-code">{$t('auth.session.recovery_label')}</Label>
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
								{$t('common.loading')}
							{:else}
								{$t('auth.2fa.verify_button')}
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
							{$t('auth.session.use_app')}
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
				{$t('auth.back_to_login')}
			</a>
		</div>
	</div>
</div>
