<script lang="ts">
	import { API_BASE } from '$lib/utils/api-base';
	import { authOperationsService } from '$lib/services/auth-operations.service';
	import { onMount, tick } from 'svelte';
	import {
		SettingsLayout,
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
		SecondFactorField,
		leaveSignInNotice
	} from '@reborn/ui';
	import { AlertTriangle, Trash2, Eye, EyeOff } from '@lucide/svelte';
	import { t } from '$lib/stores/i18n.store';
	import {
		createLogger,
		secondFactorFieldErrorKey,
		TWO_FACTOR_INVALID,
		TWO_FACTOR_REQUIRED
	} from '@reborn/utils';

	const logger = createLogger('DeleteAccountPage');

	let password = $state('');
	let showPassword = $state(false);
	let isLoading = $state(false);
	let submitAttempted = $state(false);
	// Errors sit next to what the user acted on (guideline 02): the password's
	// error under the field, any other failure right above the delete button.
	let passwordRejected = $state(false);
	let submitError = $state<string | null>(null);
	let passwordInput = $state<HTMLElement | null>(null);

	// An account with 2FA on also gives its second factor (authenticator or
	// recovery code). The field shows once the 2FA state says so; if that state
	// could not be read, or changed meanwhile, the server asks for the code and
	// the field shows then (`two_factor_required`, not a failed attempt).
	let needsCode = $state(false);
	let code = $state('');
	let codeAttempted = $state(false);
	let codeRejected = $state(false);
	let codeInput = $state<HTMLElement | null>(null);

	const passwordError = $derived.by(() => {
		if (!submitAttempted) return null;
		if (!password) return $t('auth.validation.required');
		if (passwordRejected) return $t('settings.delete_account.error_invalid_password');
		return null;
	});

	const codeError = $derived.by(() => {
		const key = secondFactorFieldErrorKey(code, {
			attempted: codeAttempted,
			rejected: codeRejected
		});
		return key ? $t(key) : null;
	});

	async function loadTwoFactorState() {
		try {
			const accessToken = localStorage.getItem('access_token');
			if (!accessToken) return;
			const response = await fetch(`${API_BASE}/auth/2fa`, {
				headers: { Authorization: `Bearer ${accessToken}` }
			});
			const data = await response.json();
			if (data.success && data.data?.isEnabled) needsCode = true;
		} catch (err: unknown) {
			// Not shown: the form works without it, the server asks for the code.
			logger.warn('Failed to read the 2FA state:', err);
		}
	}

	onMount(() => {
		void loadTwoFactorState();
	});

	async function handleDelete() {
		submitAttempted = true;
		passwordRejected = false;
		codeRejected = false;
		submitError = null;

		if (!password) {
			passwordInput?.focus();
			return;
		}
		if (needsCode) {
			codeAttempted = true;
			// A text that cannot be a code is not sent: it would only use up an attempt.
			if (secondFactorFieldErrorKey(code, { attempted: true, rejected: false })) {
				codeInput?.focus();
				return;
			}
		}

		let codeRequested = false;
		isLoading = true;
		try {
			const accessToken = localStorage.getItem('access_token');
			if (!accessToken) {
				submitError = $t('settings.security.session_expired');
				return;
			}

			const response = await fetch(`${API_BASE}/auth/delete-account`, {
				method: 'DELETE',
				headers: {
					'Content-Type': 'application/json',
					Authorization: `Bearer ${accessToken}`
				},
				body: JSON.stringify(needsCode ? { password, code: code.trim() } : { password })
			});

			const data = await response.json();

			if (!response.ok || !data.success) {
				if (response.status === 400 && data.error === 'Invalid password') {
					passwordRejected = true;
				} else if (data.code === TWO_FACTOR_REQUIRED) {
					// 2FA is on and this page did not know: show the field, no error yet.
					needsCode = true;
					codeAttempted = false;
					codeRequested = true;
				} else if (data.code === TWO_FACTOR_INVALID) {
					codeRejected = true;
				} else if (response.status === 429) {
					submitError = $t('settings.security.two_factor.too_many_attempts');
				} else {
					submitError = $t('settings.delete_account.error_generic');
				}
			} else {
				// The account is gone on the server: sign this device out (tokens,
				// reminders, local data, hard redirect to login). One path for every
				// sign-out, see signOutLocally(). The sign-in page confirms the deletion.
				leaveSignInNotice('account_deleted');
				await authOperationsService.signOutLocally();
			}
		} catch (err: unknown) {
			logger.error('Failed to delete account:', err);
			submitError = $t('settings.delete_account.error_generic');
		} finally {
			isLoading = false;
		}
		// The field is disabled while the request runs; focus it once it is back.
		if (passwordRejected) {
			await tick();
			passwordInput?.focus();
		} else if (codeRejected || codeRequested) {
			await tick();
			codeInput?.focus();
		}
	}
</script>

<SettingsLayout title={$t('settings.delete_account.page_title')} backHref="/settings">
	<div class="space-y-6">
		<!-- Danger warning -->
		<Alert variant="destructive">
			<AlertTriangle class="h-4 w-4" />
			<AlertDescription class="space-y-1">
				<div class="font-semibold">{$t('settings.delete_account.warning_title')}</div>
				<div>{$t('settings.delete_account.warning_description')}</div>
				<div>{$t('auth.delete_account_shared_note')}</div>
			</AlertDescription>
		</Alert>

		<Card class="border-destructive/40">
			<CardHeader>
				<CardTitle class="text-base flex items-center gap-2 text-destructive">
					<Trash2 class="h-4 w-4" />
					{$t('settings.delete_account.page_title')}
				</CardTitle>
				<CardDescription>{$t('settings.delete_account.description')}</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					onsubmit={(e) => {
						e.preventDefault();
						handleDelete();
					}}
					class="space-y-4"
				>
					<div class="space-y-2">
						<Label for="confirm-password">{$t('settings.delete_account.confirm_label')}</Label>
						<div class="relative">
							<Input
								id="confirm-password"
								type={showPassword ? 'text' : 'password'}
								bind:value={password}
								bind:ref={passwordInput}
								oninput={() => (passwordRejected = false)}
								placeholder={$t('settings.delete_account.password_placeholder')}
								autocomplete="current-password"
								disabled={isLoading}
								aria-invalid={passwordError ? 'true' : undefined}
								aria-describedby={passwordError ? 'confirm-password-error' : undefined}
								class="pe-10 {passwordError ? 'border-destructive' : ''}"
							/>
							<button
								type="button"
								class="absolute inset-y-0 inset-e-0 flex items-center pe-3 text-muted-foreground hover:text-foreground"
								onclick={() => (showPassword = !showPassword)}
								aria-label={showPassword
									? $t('auth.unlock.hide_password')
									: $t('auth.unlock.show_password')}
								aria-pressed={showPassword}
							>
								{#if showPassword}<EyeOff class="h-4 w-4" />{:else}<Eye class="h-4 w-4" />{/if}
							</button>
						</div>
						{#if passwordError}
							<p id="confirm-password-error" class="text-sm text-destructive">{passwordError}</p>
						{/if}
					</div>

					{#if needsCode}
						<SecondFactorField
							id="confirm-code"
							bind:value={code}
							bind:ref={codeInput}
							error={codeError}
							disabled={isLoading}
							oninput={() => (codeRejected = false)}
						/>
					{/if}

					{#if submitError}
						<Alert variant="destructive">
							<AlertDescription>{submitError}</AlertDescription>
						</Alert>
					{/if}

					<Button type="submit" variant="destructive" disabled={isLoading} class="w-full sm:w-auto">
						{#if isLoading}
							{$t('settings.delete_account.deleting_button')}
						{:else}
							{$t('settings.delete_account.delete_button')}
						{/if}
					</Button>
				</form>
			</CardContent>
		</Card>
	</div>
</SettingsLayout>
