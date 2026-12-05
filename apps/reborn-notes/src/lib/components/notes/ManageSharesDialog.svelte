<script lang="ts">
  import {
    RefreshCw,
    Link2Off,
    Copy,
    Share2,
    Lock,
    FileText,
    Eye,
    ChevronDown,
    ChevronUp,
    AlertTriangle,
    Plus
  } from '@lucide/svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { t, locale } from '$lib/stores/i18n.store';
  import { textDirection } from '@reborn/i18n';
  import { dateFormat, timeFormat } from '$lib/stores/app-settings.store';
  import { formatSettingsDateTime } from '$lib/utils/date-format';
  import { hasNativeShare, shareLink } from '$lib/utils/native-share';
  import { copyText } from '$lib/utils/clipboard';
  import { formatExpiryRelative } from '$lib/utils/expiry-format';
  import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    Button,
    Card,
    CardContent,
    toastStore
  } from '@reborn/ui';
  import {
    sharesStore,
    isShareInactive,
    isShareExhausted
  } from '$lib/stores/shares.store';
  import type { OwnShareListItem, SharedSnapshotNotePayload } from '@reborn/types';
  import NoteSnapshotView from './NoteSnapshotView.svelte';
  import ConfirmDialog from '../shared/ConfirmDialog.svelte';
  import SnapshotStaleBadge from '../shares/SnapshotStaleBadge.svelte';

  let {
    open = $bindable(false),
    sourceId = null,
    title,
    onCreateNew
  }: {
    open: boolean;
    /** When set, only shares with payload.source_id === sourceId are shown. */
    sourceId?: string | null;
    /** Custom dialog title. Defaults to a generic "Manage shares" copy. */
    title?: string;
    /** Optional: shows a "Create new share" CTA. Wired by caller. */
    onCreateNew?: () => void;
  } = $props();

  let urlsVisible = new SvelteSet<string>();
  let previewing = $state<SharedSnapshotNotePayload | null>(null);
  let previewOpen = $state(false);
  let previewScrollEl = $state<HTMLDivElement | null>(null);
  let revoking = $state<string | null>(null);
  let confirmRevokeShare = $state<OwnShareListItem | null>(null);
  let confirmRevokeOpen = $state(false);

  const storeState = $derived($sharesStore);
  const decoded = $derived(storeState.decoded);
  const decryptErrors = $derived(storeState.decryptErrors);
  const isLoading = $derived(storeState.loading);
  const loadError = $derived(storeState.error !== null);
  const everLoaded = $derived(storeState.lastFetchedAt !== null);

  const visibleShares = $derived(
    storeState.shares.filter((s) => {
      // Server-side already filters per app; defense-in-depth on payload type.
      const isNote = s.snapshot_type === 'note'
        || (s.snapshot_type === 'unknown'
          && (decoded[s.id]?.payload.type === 'note' || decryptErrors.has(s.id)));
      if (!isNote) return false;
      if (sourceId === null) return true;
      // Per-source filter only matches shares we decrypted successfully (legacy
      // shares without a payload source_id never match).
      return decoded[s.id]?.payload.source_id === sourceId;
    })
  );

  const showErrorEmpty = $derived(loadError && !everLoaded && visibleShares.length === 0);
  const showStaleBanner = $derived(loadError && everLoaded && !isLoading);

  function formatDate(iso: string | null) {
    if (!iso) return '-';
    try {
      return formatSettingsDateTime(iso, $dateFormat, $timeFormat, $locale);
    } catch {
      return iso;
    }
  }

  function formatOpens(s: OwnShareListItem): string {
    return s.max_access_count !== null
      ? `${s.access_count} / ${s.max_access_count}`
      : `${s.access_count} (${$t('share.list.opens_unlimited')})`;
  }

  async function copyUrl(id: string) {
    const url = decoded[id]?.url;
    if (!url) return;
    if (await copyText(url)) {
      toastStore.success($t('share.create.copied'));
    } else {
      toastStore.error($t('share.create.copy_failed'));
    }
  }

  // Native build only: open the OS share sheet for a stored share link
  // (desktop: only where WebKit has one). Web keeps copy-only (the button and
  // `shareLink` are DCE'd on web).
  const isNative = __REBORN_NATIVE__ && hasNativeShare();

  async function shareUrl(id: string) {
    const entry = decoded[id];
    if (!entry?.url) return;
    const ok = await shareLink({
      url: entry.url,
      title: entry.payload.title || $t('share.list.untitled'),
      dialogTitle: $t('share.create.share_sheet_title')
    });
    if (!ok) await copyUrl(id); // plugin unavailable -> fall back to clipboard
  }

  function toggleUrl(id: string) {
    if (urlsVisible.has(id)) urlsVisible.delete(id);
    else urlsVisible.add(id);
  }

  function openPreview(id: string) {
    const item = decoded[id];
    if (!item) return;
    previewing = item.payload;
    previewOpen = true;
  }

  function askRevoke(share: OwnShareListItem) {
    confirmRevokeShare = share;
    confirmRevokeOpen = true;
  }

  // Revoke kills the public link permanently (not a recoverable trash), so it
  // goes through a confirm step - matching the share detail panel.
  async function doRevoke() {
    const share = confirmRevokeShare;
    if (!share) return;
    revoking = share.id;
    const ok = await sharesStore.revoke(share.slug);
    if (ok) toastStore.success($t('share.list.revoked_toast'));
    else toastStore.error($t('share.list.revoke_error'));
    revoking = null;
    confirmRevokeShare = null;
  }

  $effect(() => {
    if (open) void sharesStore.refresh();
  });

  $effect(() => {
    if (previewOpen && previewScrollEl) previewScrollEl.scrollTop = 0;
  });
</script>

<Dialog bind:open>
  <DialogContent class="flex max-h-[85vh] max-w-2xl flex-col gap-0 overflow-hidden p-0">
    <DialogHeader class="flex-shrink-0 border-b px-6 py-4 pe-12">
      <DialogTitle>
        {title ?? (sourceId ? $t('share.manage.for_note_title') : $t('share.manage.dialog_title'))}
      </DialogTitle>
      {#if sourceId}
        <DialogDescription>
          {$t('share.manage.for_note_description')}
        </DialogDescription>
      {/if}
    </DialogHeader>

    <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4">
      {#if onCreateNew && sourceId}
        <Button variant="outline" class="w-fit" onclick={onCreateNew}>
          <Plus class="me-2 h-4 w-4" />
          {$t('share.manage.create_new_cta')}
        </Button>
      {/if}

      {#if showStaleBanner}
        <div
          class="flex items-start justify-between gap-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
          role="status"
        >
          <span class="flex items-start gap-2">
            <AlertTriangle class="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{$t('share.list.error_load_stale_banner')}</span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            class="h-6 px-2 text-xs"
            disabled={isLoading}
            onclick={() => sharesStore.refresh()}
          >
            <RefreshCw class="me-1 h-3 w-3 {isLoading ? 'animate-spin' : ''}" />
            {$t('share.list.retry_action')}
          </Button>
        </div>
      {/if}

      {#if isLoading && visibleShares.length === 0}
        <div class="flex justify-center py-8">
          <RefreshCw class="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      {:else if showErrorEmpty}
        <Card>
          <CardContent class="flex flex-col items-center gap-3 px-4 py-8 text-center text-sm text-muted-foreground">
            <AlertTriangle class="h-5 w-5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <div class="space-y-1">
              <p>{$t('share.list.error_load')}</p>
              <p class="text-xs">{$t('share.list.error_load_offline_hint')}</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              disabled={isLoading}
              onclick={() => sharesStore.refresh()}
            >
              <RefreshCw class="me-1.5 h-3.5 w-3.5 {isLoading ? 'animate-spin' : ''}" />
              {$t('share.list.retry_action')}
            </Button>
          </CardContent>
        </Card>
      {:else if visibleShares.length === 0}
        <Card>
          <CardContent class="px-4 py-8 text-center text-sm text-muted-foreground">
            {sourceId ? $t('share.manage.empty_for_note') : $t('share.list.empty')}
          </CardContent>
        </Card>
      {:else}
        {#each visibleShares as share (share.id)}
          {@const entry = decoded[share.id]}
          {@const hasDecryptError = decryptErrors.has(share.id)}
          {@const exhausted = isShareExhausted(share)}
          {@const inactive = isShareInactive(share)}
          {@const urlShown = urlsVisible.has(share.id)}
          <Card class={inactive ? 'opacity-60' : ''}>
            <CardContent class="flex flex-col gap-3 px-4 py-3">
              <div class="flex items-start justify-between gap-2">
                <div class="flex min-w-0 flex-1 items-start gap-2">
                  <FileText class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="text-[0.625rem] uppercase tracking-wider text-muted-foreground">
                        {$t('share.list.snapshot_eyebrow')}
                      </span>
                      {#if share.has_password}
                        <span class="inline-flex items-center gap-1 text-[0.625rem] uppercase tracking-wider text-muted-foreground">
                          <Lock class="h-3 w-3" />
                          {$t('share.list.password_protected')}
                        </span>
                      {/if}
                      {#if exhausted}
                        <span class="text-[0.625rem] uppercase tracking-wider text-destructive">{$t('share.list.exhausted_label')}</span>
                      {:else if inactive}
                        <span class="text-[0.625rem] uppercase tracking-wider text-destructive">{$t('share.list.revoked_label')}</span>
                      {/if}
                      {#if entry && !inactive}
                        <SnapshotStaleBadge
                          sourceId={entry.payload.source_id}
                          sharedAt={entry.payload.shared_at}
                        />
                      {/if}
                    </div>
                    {#if entry}
                      <p class="truncate text-sm font-medium">
                        {entry.payload.display_name?.trim() || entry.payload.title || $t('share.list.untitled')}
                      </p>
                    {:else if hasDecryptError}
                      <p class="inline-flex items-center gap-1 text-sm text-muted-foreground">
                        <AlertTriangle class="h-3.5 w-3.5" />
                        {$t('share.list.decrypt_failed')}
                      </p>
                    {:else}
                      <p class="text-sm italic text-muted-foreground">{$t('share.list.decrypting')}</p>
                    {/if}
                  </div>
                </div>
                <div class="flex shrink-0 gap-1">
                  {#if entry && !inactive}
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={$t('share.list.preview_action')}
                      onclick={() => openPreview(share.id)}
                    >
                      <Eye class="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={$t('share.create.copy_link')}
                      onclick={() => copyUrl(share.id)}
                    >
                      <Copy class="h-4 w-4" />
                    </Button>
                    {#if isNative}
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={$t('share.create.share_cta')}
                        onclick={() => shareUrl(share.id)}
                      >
                        <Share2 class="h-4 w-4" />
                      </Button>
                    {/if}
                  {/if}
                  {#if !share.revoked_at}
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={$t('share.list.revoke_action')}
                      disabled={revoking === share.id}
                      onclick={() => askRevoke(share)}
                    >
                      <Link2Off class="h-4 w-4 text-destructive" />
                    </Button>
                  {/if}
                </div>
              </div>

              {#if entry && !inactive}
                <div class="flex flex-col gap-1">
                  <button
                    type="button"
                    class="inline-flex w-fit cursor-pointer items-center gap-1 text-[0.6875rem] uppercase tracking-wider text-muted-foreground hover:text-foreground"
                    onclick={() => toggleUrl(share.id)}
                  >
                    {#if urlShown}
                      <ChevronUp class="h-3 w-3" />
                      {$t('share.list.hide_link')}
                    {:else}
                      <ChevronDown class="h-3 w-3" />
                      {$t('share.list.show_link')}
                    {/if}
                  </button>
                  {#if urlShown}
                    <p class="break-all font-mono text-xs text-muted-foreground">{entry.url}</p>
                    <p class="mt-1 flex items-start gap-1 text-[0.6875rem] leading-snug text-muted-foreground">
                      <Lock class="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>{$t('share.list.link_key_warning')}</span>
                    </p>
                  {/if}
                </div>
              {/if}

              <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span>{$t('share.list.column.created')}: <bdi dir={$textDirection}>{formatDate(share.created_at)}</bdi></span>
                <span>
                  {$t('share.list.column.expires')}:
                  {#if share.expires_at}
                    {@const rel = formatExpiryRelative(share.expires_at, $locale ?? 'en')}
                    <bdi dir={$textDirection}>{formatDate(share.expires_at)}</bdi>
                    {#if rel?.expired}
                      <span class="text-destructive">({$t('share.list.expired')})</span>
                    {:else if rel}
                      <span>({rel.text})</span>
                    {/if}
                  {:else}
                    {$t('share.create.expires.never')}
                  {/if}
                </span>
                <span>{$t('share.list.column.access_count')}: {formatOpens(share)}</span>
                {#if share.last_accessed_at}
                  <span>
                    {$t('share.list.column.last_accessed')}: <bdi dir={$textDirection}>{formatDate(share.last_accessed_at)}</bdi>
                  </span>
                {/if}
              </div>
            </CardContent>
          </Card>
        {/each}
      {/if}
    </div>
  </DialogContent>
</Dialog>

<Dialog bind:open={previewOpen}>
  <DialogContent
    class="flex max-h-[85vh] max-w-2xl flex-col gap-0 overflow-hidden p-0"
    onOpenAutoFocus={(e) => e.preventDefault()}
  >
    <DialogHeader class="flex-shrink-0 border-b px-6 py-4 pe-12">
      <DialogTitle>{$t('share.list.preview_dialog_title')}</DialogTitle>
    </DialogHeader>
    {#if previewing}
      <div
        bind:this={previewScrollEl}
        class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4"
      >
        <NoteSnapshotView payload={previewing} />
        <p class="text-xs italic text-muted-foreground">{$t('share.list.preview_hint')}</p>
      </div>
    {/if}
  </DialogContent>
</Dialog>

<ConfirmDialog
  bind:open={confirmRevokeOpen}
  title={$t('share.list.confirm_revoke_title')}
  description={$t('share.list.confirm_revoke_desc')}
  confirmText={$t('share.list.revoke_action')}
  destructive
  onConfirm={doRevoke}
/>
