<script lang="ts" module>
  /** What the user reached for: a share action, or another account-only feature. */
  export type AccountRequiredReason = 'sharing' | 'feature';
</script>

<script lang="ts">
  import ConfirmDialog from './ConfirmDialog.svelte';
  import { goto } from '$lib/utils/navigation';
  import { t } from '$lib/stores/i18n.store';

  // Shown when an account-only action is attempted in local-only mode. Confirm
  // routes to registration - which adopts the local master key and keeps
  // existing notes (see register/+page.svelte upgrade path); cancel just
  // dismisses. Reuses the create-account copy so the wording stays in one place.
  //
  // `reason` picks the title. The default names no feature, so a caller that
  // passes nothing is never wrong; share actions pass 'sharing' and get the
  // title about sharing. A locked settings row that is not about sharing
  // (two-factor authentication, App Lock) keeps the default.
  let {
    open = $bindable(false),
    reason = 'feature'
  }: { open?: boolean; reason?: AccountRequiredReason } = $props();
</script>

<ConfirmDialog
  bind:open
  title={$t(reason === 'sharing' ? 'local_mode.share_title' : 'local_mode.feature_title')}
  description={$t('settings_page.account.create_desc')}
  confirmText={$t('settings_page.account.create')}
  cancelText={$t('common.cancel')}
  onConfirm={() => goto('/auth/register')}
/>
