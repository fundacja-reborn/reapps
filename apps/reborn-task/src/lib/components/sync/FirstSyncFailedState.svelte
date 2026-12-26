<!--
  @component
  Shown in place of an empty state when the first sync of the session failed
  (isInitialSyncFailed). After a sign-in the local database is empty, so "No
  tasks" or "No lists" would tell the user the account has none while they are
  still on the server. This says what happened and offers the retry.

  Renders a paragraph and a link-style button: the caller provides the
  centred box it uses for its own empty state.

  The button needs no busy state: the retry puts the sync in progress, the
  caller's first-sync branch takes over, and this component is gone until
  the sync fails again.
-->
<script lang="ts">
	import { t } from '$lib/stores/i18n.store';
	import { syncService } from '$lib/services/sync.service';
	import { createLogger } from '@reborn/utils';

	const logger = createLogger('FirstSyncFailedState');

	function retry() {
		// initialSync() does not reject (it ends its own progress on failure,
		// which brings this component back), but a caller without `await`
		// still needs a catch.
		syncService.initialSync().catch((err: unknown) => {
			logger.error('Retry of the first sync failed:', err);
		});
	}
</script>

<p class="text-sm text-muted-foreground" role="status">
	{$t('sync.initial.failed')}
</p>
<button
	type="button"
	onclick={retry}
	class="mt-2 text-xs text-primary underline-offset-4 hover:underline"
>
	{$t('error.retry')}
</button>
