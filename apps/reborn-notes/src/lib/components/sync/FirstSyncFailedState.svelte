<!--
  @component
  Shown in place of "No notes yet" when the first pull of the session failed
  and none has succeeded since (syncError with lastSyncedAt still null). After
  a sign-in the local database is empty, so "No notes yet" with "Create one"
  would tell the user the account has none while the notes are still on the
  server. This says what happened and offers the retry (the same pull the
  sync indicator runs).

  Renders a paragraph and a link-style button: the caller provides the
  centred box it uses for its own empty state.

  The button needs no busy state: the retry raises isInitialSync, the
  caller's first-sync branch takes over, and this component is gone until
  the pull fails again.
-->
<script lang="ts">
  import { t } from '$lib/stores/i18n.store';
  import { pullFromServer, refreshStoresAfterPull } from '$lib/services/notes-sync.service';
  import { createLogger } from '@reborn/utils';

  const logger = createLogger('FirstSyncFailedState');

  function retry() {
    pullFromServer()
      .then((synced) => (synced ? refreshStoresAfterPull() : undefined))
      .catch((err: unknown) => {
        logger.error('Retry of the first pull failed:', err);
      });
  }
</script>

<p class="text-sm text-muted-foreground" role="status">
  {$t('sync_status.initial.failed')}
</p>
<button
  type="button"
  onclick={retry}
  class="mt-2 text-xs text-primary underline-offset-4 hover:underline"
>
  {$t('error.retry')}
</button>
