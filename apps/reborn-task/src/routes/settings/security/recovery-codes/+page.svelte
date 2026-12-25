<script lang="ts">
	import { API_BASE } from '$lib/utils/api-base';
	import { copyText } from '$lib/utils/clipboard';
	import { downloadBlob } from '$lib/utils/download';
	import { onMount, tick } from 'svelte';
	import {
		SettingsLayout,
		Card,
		CardContent,
		CardHeader,
		CardTitle,
		CardDescription,
		Button,
		Alert,
		AlertDescription,
		Separator,
		SecondFactorField
	} from '@reborn/ui';
	import {
		ShieldCheck,
		ShieldAlert,
		Download,
		Copy,
		Check,
		RefreshCw,
		AlertTriangle
	} from '@lucide/svelte';
	import { t, locale } from '$lib/stores/i18n.store';
	import { formatDateTime } from '@reborn/i18n';
	import { timeFormat } from '$lib/stores/app-settings.store';
	import { toast } from '@reborn/ui';
	import {
		createLogger,
		secondFactorFieldErrorKey,
		TWO_FACTOR_INVALID,
		TWO_FACTOR_REQUIRED
	} from '@reborn/utils';

	const logger = createLogger('RecoveryCodesPage');

	type CodesStatus = {
		hasCodesGenerated: boolean;
		totalCount: number;
		usedCount: number;
		availableCount: number;
		generatedAt: string | null;
		/** New codes would replace a set that guards an account with 2FA on. */
		secondFactorRequired?: boolean;
	};

	let isLoading = $state(true);
	let isGenerating = $state(false);
	let status = $state<CodesStatus | null>(null);
	let newCodes = $state<string[]>([]);
	let showConfirmRegenerate = $state(false);
	let copiedIndex = $state<number | null>(null);
	// Errors sit next to what the user acted on (guideline 02): a failed load
	// (nothing clicked) at the top, a failed generate right above its button.
	let loadError = $state<string | null>(null);
	let generateError = $state<string | null>(null);

	// Replacing the codes of an account with 2FA on takes a second factor
	// (authenticator or one of the current codes): the status says so, and if it
	// is out of date the server asks (`two_factor_required`, not a failed attempt).
	let codeRequested = $state(false);
	let code = $state('');
	let codeAttempted = $state(false);
	let codeRejected = $state(false);
	let codeInput = $state<HTMLElement | null>(null);

	const needsCode = $derived(Boolean(status?.secondFactorRequired) || codeRequested);

	const codeError = $derived.by(() => {
		const key = secondFactorFieldErrorKey(code, {
			attempted: codeAttempted,
			rejected: codeRejected
		});
		return key ? $t(key) : null;
	});

	function resetRegenerateForm() {
		showConfirmRegenerate = false;
		codeRequested = false;
		code = '';
		codeAttempted = false;
		codeRejected = false;
		generateError = null;
	}

	async function fetchStatus() {
		try {
			const accessToken = localStorage.getItem('access_token');
			const response = await fetch(`${API_BASE}/auth/recovery-codes`, {
				headers: { Authorization: `Bearer ${accessToken}` }
			});
			const data = await response.json();
			if (data.success) {
				status = data.data;
				loadError = null;
			} else {
				loadError = $t('settings.security.backup_codes.error_load');
			}
		} catch (err: unknown) {
			logger.error('Failed to fetch recovery codes status:', err);
			loadError = $t('settings.security.backup_codes.error_load');
		} finally {
			isLoading = false;
		}
	}

	async function generateCodes() {
		generateError = null;
		codeRejected = false;
		if (needsCode) {
			codeAttempted = true;
			// A text that cannot be a code is not sent: it would only use up an attempt.
			if (secondFactorFieldErrorKey(code, { attempted: true, rejected: false })) {
				codeInput?.focus();
				return;
			}
		}

		let focusCode = false;
		isGenerating = true;

		try {
			const accessToken = localStorage.getItem('access_token');
			const response = await fetch(
				`${API_BASE}/auth/recovery-codes`,
				needsCode
					? {
							method: 'POST',
							headers: {
								'Content-Type': 'application/json',
								Authorization: `Bearer ${accessToken}`
							},
							body: JSON.stringify({ code: code.trim() })
						}
					: { method: 'POST', headers: { Authorization: `Bearer ${accessToken}` } }
			);
			const data = await response.json();

			if (data.success) {
				newCodes = data.data.codes;
				resetRegenerateForm();
				await fetchStatus();
				toast.success(
					$t('settings.security.backup_codes.generated_success').replace(
						'{count}',
						String(data.data.count)
					)
				);
			} else if (data.code === TWO_FACTOR_REQUIRED) {
				// The status on this page was out of date: show the field, no error yet.
				codeRequested = true;
				codeAttempted = false;
				showConfirmRegenerate = true;
				focusCode = true;
				await fetchStatus();
			} else if (data.code === TWO_FACTOR_INVALID) {
				codeRejected = true;
				focusCode = true;
			} else if (response.status === 429) {
				generateError = $t('settings.security.two_factor.too_many_attempts');
			} else {
				generateError = $t('settings.security.backup_codes.error_generate');
			}
		} catch (err: unknown) {
			logger.error('Failed to generate recovery codes:', err);
			generateError = $t('settings.security.backup_codes.error_generate');
		} finally {
			isGenerating = false;
		}
		if (focusCode) {
			await tick();
			codeInput?.focus();
		}
	}

	function downloadCodes() {
		if (!newCodes.length) return;
		const content = [
			$t('settings.security.backup_codes.file_header'),
			// date-format-ignore: text written into a file the user keeps, read outside the app
			`${$t('settings.security.backup_codes.file_generated')} ${formatDateTime(new Date(), $locale, $timeFormat)}`,
			'',
			$t('settings.security.backup_codes.file_warning'),
			'',
			...newCodes.map((code, i) => `${i + 1}. ${code}`)
		].join('\n');

		// Native shells save through the share sheet (`<a download>` does nothing in WKWebView).
		void downloadBlob(new Blob([content], { type: 'text/plain' }), 'reborn-backup-codes.txt');
	}

	async function copyCode(code: string, index: number) {
		try {
			await copyText(code);
			copiedIndex = index;
			setTimeout(() => (copiedIndex = null), 2000);
		} catch {
			// Clipboard not available
		}
	}

	async function copyAllCodes() {
		if (!newCodes.length) return;
		try {
			await copyText(newCodes.join('\n'));
			toast.success($t('settings.security.backup_codes.copied'));
		} catch {
			// Clipboard not available
		}
	}

	onMount(() => {
		fetchStatus();
	});
</script>

{#snippet generateFailure()}
	{#if generateError}
		<Alert variant="destructive">
			<AlertDescription>{generateError}</AlertDescription>
		</Alert>
	{/if}
{/snippet}

<SettingsLayout title={$t('settings.security.backup_codes.title')} backHref="/settings">
	<div class="space-y-6">
		<!-- Info card -->
		<Alert>
			<ShieldCheck class="h-4 w-4" />
			<AlertDescription>
				{$t('settings.security.backup_codes.info')}
			</AlertDescription>
		</Alert>

		{#if loadError}
			<Alert variant="destructive">
				<AlertDescription>{loadError}</AlertDescription>
			</Alert>
		{/if}

		{#if isLoading}
			<Card>
				<CardContent class="pt-6">
					<div class="flex items-center justify-center py-8">
						<RefreshCw class="h-6 w-6 animate-spin text-muted-foreground" />
					</div>
				</CardContent>
			</Card>
		{:else}
			<!-- Status card -->
			<Card>
				<CardHeader>
					<CardTitle class="text-base flex items-center gap-2">
						{#if status?.availableCount === 0 && status?.hasCodesGenerated}
							<ShieldAlert class="h-4 w-4 text-destructive" />
						{:else}
							<ShieldCheck class="h-4 w-4 text-muted-foreground" />
						{/if}
						{$t('settings.security.backup_codes.title')}
					</CardTitle>
					<CardDescription>
						{#if !status?.hasCodesGenerated}
							{$t('settings.security.backup_codes.status_not_generated')}
						{:else if status.availableCount === 0}
							{$t('settings.security.backup_codes.status_all_used')}
						{:else}
							{$t('settings.security.backup_codes.status_generated')
								.replace('{available}', String(status.availableCount))
								.replace('{total}', String(status.totalCount))}
						{/if}
					</CardDescription>
				</CardHeader>
				<CardContent class="space-y-4">
					{#if !status?.hasCodesGenerated && !needsCode}
						<!-- No codes yet -->
						{@render generateFailure()}
						<Button onclick={generateCodes} disabled={isGenerating} class="w-full sm:w-auto">
							{isGenerating
								? $t('common.loading')
								: $t('settings.security.backup_codes.generate_button')}
						</Button>
					{:else if !showConfirmRegenerate}
						<!-- Has codes - show regenerate option -->
						<Button
							variant="outline"
							onclick={() => (showConfirmRegenerate = true)}
							disabled={isGenerating}
							class="w-full sm:w-auto"
						>
							<RefreshCw class="h-4 w-4 me-2" />
							{$t('settings.security.backup_codes.regenerate_button')}
						</Button>
					{:else}
						<!-- Confirm regenerate -->
						<form
							onsubmit={(e) => {
								e.preventDefault();
								generateCodes();
							}}
							class="space-y-4"
						>
							<Alert variant="destructive">
								<AlertTriangle class="h-4 w-4" />
								<AlertDescription>
									{$t('settings.security.backup_codes.regenerate_warning')}
								</AlertDescription>
							</Alert>

							{#if needsCode}
								<SecondFactorField
									id="regenerate-code"
									bind:value={code}
									bind:ref={codeInput}
									error={codeError}
									disabled={isGenerating}
									oninput={() => (codeRejected = false)}
								/>
							{/if}

							{@render generateFailure()}

							<div class="flex gap-2 flex-wrap">
								<Button type="submit" variant="destructive" disabled={isGenerating}>
									{isGenerating
										? $t('common.loading')
										: $t('settings.security.backup_codes.regenerate_confirm')}
								</Button>
								<Button
									type="button"
									variant="outline"
									onclick={resetRegenerateForm}
									disabled={isGenerating}
								>
									{$t('common.cancel')}
								</Button>
							</div>
						</form>
					{/if}
				</CardContent>
			</Card>

			<!-- New codes (shown once after generation) -->
			{#if newCodes.length > 0}
				<Card class="border-primary/50">
					<CardHeader>
						<CardTitle class="text-base text-primary">
							{$t('settings.security.backup_codes.one_time_warning')}
						</CardTitle>
						<CardDescription>
							{$t('settings.security.backup_codes.generated_success').replace(
								'{count}',
								String(newCodes.length)
							)}
						</CardDescription>
					</CardHeader>
					<CardContent class="space-y-4">
						<!-- Code grid -->
						<div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
							{#each newCodes as code, i}
								<div
									class="flex items-center justify-between font-mono text-sm bg-muted px-3 py-2 rounded border"
								>
									<span class="tracking-widest">{code}</span>
									<button
										onclick={() => copyCode(code, i)}
										class="ms-2 text-muted-foreground hover:text-foreground transition-colors"
										aria-label={$t('settings.security.backup_codes.copy_code')}
									>
										{#if copiedIndex === i}
											<Check class="h-4 w-4 text-green-500" />
										{:else}
											<Copy class="h-4 w-4" />
										{/if}
									</button>
								</div>
							{/each}
						</div>

						<Separator />

						<div class="flex gap-2 flex-wrap">
							<Button onclick={downloadCodes} variant="outline">
								<Download class="h-4 w-4 me-2" />
								{$t('settings.security.backup_codes.download_button')}
							</Button>
							<Button onclick={copyAllCodes} variant="outline">
								<Copy class="h-4 w-4 me-2" />
								{$t('settings.security.backup_codes.copy_all')}
							</Button>
						</div>
					</CardContent>
				</Card>
			{/if}
		{/if}
	</div>
</SettingsLayout>
