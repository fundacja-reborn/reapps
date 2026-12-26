<!--
	@component
	Compact sync status indicator for the app header.
	Shows current sync state (synced/syncing/offline/error/pending) with icon.
	Click triggers manual sync when online.
-->
<script lang="ts">
	import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from '@reborn/ui';
	import { toastStore } from '@reborn/ui';
	import {
		RefreshCw,
		Check,
		WifiOff,
		AlertCircle,
		AlertTriangle,
		CloudUpload,
		ShieldAlert,
		HardDrive,
		CirclePause
	} from '@lucide/svelte';
	import { syncStatus, type SyncStatusType } from '$lib/stores/sync-status.store';
	import { accountDeleted } from '$lib/stores/session-expired.store';
	import { failedOperations } from '$lib/stores/offline-operations.store';
	import { offlineOperationsStore } from '$lib/stores/offline-operations.store';
	import { syncService } from '$lib/services/sync.service';
	import { t } from '$lib/stores/i18n.store';

	let isSyncing = $state(false);

	async function handleManualSync() {
		if (
			isSyncing ||
			$syncStatus.status === 'syncing' ||
			$syncStatus.status === 'offline' ||
			$syncStatus.status === 'update_required' ||
			$syncStatus.status === 'auth-error'
		)
			return;

		// If there are failed operations and user clicks again, offer to clear them
		if ($syncStatus.status === 'error' && $syncStatus.failedCount > 0) {
			await handleSyncWithCleanup();
			return;
		}

		isSyncing = true;
		try {
			const result = await syncService.syncToServer();
			await syncService.initialSync();

			if (result.failedCount > 0) {
				toastStore.error($t('sync.partial_failure', { values: { count: result.failedCount } }));
			}
		} catch {
			toastStore.error($t('sync.failed'));
		} finally {
			isSyncing = false;
		}
	}

	async function handleSyncWithCleanup() {
		isSyncing = true;
		try {
			// First, try to sync again — maybe the errors are transient
			const result = await syncService.syncToServer();
			await syncService.initialSync();

			// Check if there are still failed operations after retry
			const stillFailed = $failedOperations.length;
			if (stillFailed > 0) {
				// Clean up only failed operations that can't be synced
				const count = stillFailed;
				for (const op of $failedOperations) {
					await offlineOperationsStore.removeOperation(op.id);
				}
				// Re-sync from server to get clean state
				await syncService.initialSync();
				toastStore.success($t('sync.cleanup_result', { values: { count } }));
			}
		} catch {
			toastStore.error($t('sync.failed'));
		} finally {
			isSyncing = false;
		}
	}

	function getIcon(status: SyncStatusType) {
		switch (status) {
			case 'synced':
				return Check;
			case 'syncing':
				return RefreshCw;
			case 'offline':
				return WifiOff;
			case 'error':
				return AlertCircle;
			case 'sync_error':
				return AlertTriangle;
			case 'pending':
				return CloudUpload;
			case 'auth-error':
				return ShieldAlert;
			case 'local_only':
				return HardDrive;
			case 'update_required':
				return CirclePause;
		}
	}

	function getColorClass(status: SyncStatusType): string {
		switch (status) {
			case 'synced':
				return 'text-muted-foreground';
			case 'syncing':
				return 'text-primary';
			case 'offline':
				return 'text-muted-foreground';
			case 'error':
				return 'text-destructive';
			case 'sync_error':
				return 'text-destructive';
			case 'pending':
				return 'text-amber-600 dark:text-amber-400';
			case 'auth-error':
				return 'text-destructive';
			case 'local_only':
				return 'text-muted-foreground';
			case 'update_required':
				return 'text-muted-foreground';
		}
	}

	function getTooltipText(status: SyncStatusType): string {
		switch (status) {
			case 'synced':
				return $t('sync.indicator.synced');
			case 'syncing':
				// The step name in `$syncStatus.message` is English only.
				return $t('sync.indicator.syncing');
			case 'offline':
				return $t('sync.indicator.offline');
			case 'error':
				return (
					$t('sync.indicator.error') +
					($syncStatus.failedCount > 0 ? ` (${$syncStatus.failedCount})` : '') +
					' - ' +
					$t('sync.indicator.tap_to_retry')
				);
			case 'sync_error':
				return (
					$t('sync.errors.count', { values: { count: $syncStatus.errorCount } }) +
					' - ' +
					$t('sync.indicator.tap_to_sync')
				);
			case 'pending':
				return $t('sync.indicator.pending', { values: { count: $syncStatus.pendingCount } });
			case 'auth-error':
				// Unless the server said the account itself is gone (deleted from
				// another device).
				return $accountDeleted
					? $t('sync.indicator.account_deleted')
					: $t('sync.indicator.session_expired');
			case 'local_only':
				return $t('sync.indicator.local_only');
			case 'update_required':
				return $t('app.update_gate.sync_paused');
		}
	}

	let Icon = $derived(getIcon($syncStatus.status));

	let isClickable = $derived(
		$syncStatus.status !== 'offline' &&
			$syncStatus.status !== 'update_required' &&
			$syncStatus.status !== 'syncing' &&
			$syncStatus.status !== 'auth-error' &&
			$syncStatus.status !== 'local_only' &&
			!isSyncing
	);
</script>

<TooltipProvider>
	<Tooltip>
		<TooltipTrigger>
			{#snippet child({ props })}
				<button
					{...props}
					type="button"
					class="inline-flex items-center justify-center h-8 w-8 rounded-md transition-colors hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 {getColorClass(
						$syncStatus.status
					)}"
					onclick={handleManualSync}
					disabled={!isClickable}
					aria-label={getTooltipText($syncStatus.status)}
				>
					<Icon
						class="h-4 w-4 {$syncStatus.status === 'syncing' || isSyncing ? 'animate-spin' : ''}"
					/>
					<!-- Count badges: white digits need a deep fill (amber-700, and in dark
					     mode the red mixed 60% into the page, as the destructive Button
					     does but opaque - the badge overlaps the icon). amber-500 or the
					     light dark-mode red gave white about 2-3:1. -->
					{#if $syncStatus.status === 'pending' && $syncStatus.pendingCount > 0}
						<span
							class="absolute -top-0.5 -inset-e-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-amber-700 text-[9px] font-bold text-white"
						>
							{$syncStatus.pendingCount > 9 ? '9+' : $syncStatus.pendingCount}
						</span>
					{/if}
					{#if $syncStatus.status === 'error' && $syncStatus.failedCount > 0}
						<span
							class="absolute -top-0.5 -inset-e-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-destructive text-[9px] font-bold text-white dark:bg-[color-mix(in_oklab,var(--destructive)_60%,var(--background))]"
						>
							{$syncStatus.failedCount > 9 ? '9+' : $syncStatus.failedCount}
						</span>
					{/if}
					{#if $syncStatus.status === 'sync_error' && $syncStatus.errorCount > 0}
						<span
							class="absolute -top-0.5 -inset-e-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-destructive text-[9px] font-bold text-white dark:bg-[color-mix(in_oklab,var(--destructive)_60%,var(--background))]"
						>
							{$syncStatus.errorCount > 9 ? '9+' : $syncStatus.errorCount}
						</span>
					{/if}
				</button>
			{/snippet}
		</TooltipTrigger>
		<TooltipContent>
			<p>{getTooltipText($syncStatus.status)}</p>
			{#if isClickable && $syncStatus.status !== 'synced'}
				<p class="text-xs text-muted-foreground">{$t('sync.indicator.tap_to_sync')}</p>
			{/if}
		</TooltipContent>
	</Tooltip>
</TooltipProvider>
