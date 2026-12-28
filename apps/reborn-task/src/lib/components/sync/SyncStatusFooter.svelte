<!--
  @component
  Sync status footer for the task sidebar.
  Shows last sync state, click to trigger manual sync. Above it, in the native
  apps, the automatic backup when it stopped working, with the reason and the
  fix (BackupAttentionNotice); nothing while backups work.
-->
<script lang="ts">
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
	import { syncService } from '$lib/services/sync.service';
	import { failedOperations } from '$lib/stores/offline-operations.store';
	import { t } from '$lib/stores/i18n.store';
	import { notifyChangesStillWaiting, notifySyncFailed } from '$lib/services/sync-error-notify';
	import BackupAttentionNotice from './BackupAttentionNotice.svelte';

	// Automatic backup exists in the native apps only (guideline 71).
	const backupNotice = __REBORN_NATIVE__;

	let isSyncing = $state(false);

	async function handleSync() {
		if (
			isSyncing ||
			$syncStatus.status === 'syncing' ||
			$syncStatus.status === 'offline' ||
			$syncStatus.status === 'update_required' ||
			$syncStatus.status === 'auth-error' ||
			$syncStatus.status === 'local_only'
		)
			return;

		isSyncing = true;
		try {
			// A tap on "Sync error" sends the failed changes again. It gives up
			// only those the server refuses once more, and marks them as not
			// synced; a change that could not be delivered stays in the queue.
			// (Until 2026-12 this tap removed every failed operation.)
			await syncService.initialSync({
				giveUpRefused: $syncStatus.status === 'error' && $syncStatus.failedCount > 0
			});
			if ($failedOperations.length > 0) {
				notifyChangesStillWaiting();
			}
		} catch {
			notifySyncFailed();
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
				return 'text-amber-700 dark:text-amber-400';
			case 'auth-error':
				return 'text-destructive';
			case 'local_only':
				return 'text-muted-foreground';
			case 'update_required':
				return 'text-muted-foreground';
		}
	}

	function getLabel(status: SyncStatusType): string {
		switch (status) {
			case 'synced':
				return $t('sync.indicator.synced');
			case 'syncing':
				// Not `$syncStatus.message`: that is the sync service's step name,
				// English only, and it changed four times within a second.
				return $t('sync.indicator.syncing');
			case 'offline':
				return $t('sync.indicator.offline');
			case 'error':
				return $t('sync.indicator.error');
			case 'sync_error':
				return $t('sync.errors.count', { values: { count: $syncStatus.errorCount } });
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
	let spinning = $derived($syncStatus.status === 'syncing' || isSyncing);
	let isClickable = $derived(
		$syncStatus.status !== 'offline' &&
			$syncStatus.status !== 'update_required' &&
			$syncStatus.status !== 'syncing' &&
			$syncStatus.status !== 'auth-error' &&
			$syncStatus.status !== 'local_only' &&
			!isSyncing
	);
</script>

<div
	class="border-t px-3 py-2"
	style="padding-bottom: max(0.5rem, env(safe-area-inset-bottom, 0px));"
>
	{#if backupNotice}
		<BackupAttentionNotice />
	{/if}
	<button
		type="button"
		onclick={handleSync}
		disabled={!isClickable}
		class="flex items-center gap-1.5 min-w-0 w-full rounded-md px-1 py-1 md:py-0.5 text-sm md:text-xs transition-colors
           hover:bg-sidebar-accent disabled:pointer-events-none disabled:opacity-70
           {getColorClass($syncStatus.status)}"
		title={isClickable ? $t('sync.indicator.tap_to_sync') : getLabel($syncStatus.status)}
	>
		<Icon class="h-4 w-4 md:h-3.5 md:w-3.5 shrink-0 {spinning ? 'animate-spin' : ''}" />
		<span class="truncate">{getLabel($syncStatus.status)}</span>
	</button>
</div>
