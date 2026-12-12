<!--
  @component
  Notes on the server that this account's key cannot read (guideline 36,
  "Unreadable notes"): the reason, every such note with what is known about it,
  and the fix, right above the sync status (guideline 02: the reason is visible,
  not behind a hover). Nothing while every note is readable, so the footer stays
  as quiet as before.

  Such a note is in no list - no device can store it - so this is the only place
  it shows. What is known comes from the server row: creation and change dates,
  folder (its name when the folder is readable here), trash state, body size,
  and the title when the key still reads it (damage limited to the metadata).
  Each note has its own "Delete" with a confirm; "Delete all" joins in from two
  notes on. A failed delete says so here and the note stays listed.

  The closing line reassures that the other notes are fine and points to where
  a backup is made, as menu paths built from the menu's own labels: Settings ->
  Automatic backup (native apps only) and Settings -> Export & Import.

  The list comes from the notes pull (`$lib/services/unreadable-notes`).
-->
<script lang="ts">
  import { AlertTriangle, Trash2, DatabaseBackup, FileDown } from '@lucide/svelte';
  import { resolve } from '$app/paths';
  import { cryptoManager } from '@reborn/crypto';
  import { isolateInDirection, textDirection } from '@reborn/i18n';
  import { t, locale } from '$lib/stores/i18n.store';
  import { dateFormat, timeFormat } from '$lib/stores/app-settings.store';
  import { foldersStore } from '$lib/stores/folders.store';
  import { flattenFolderTree } from '$lib/utils/folder-helpers';
  import { formatSettingsDateTime } from '$lib/utils/date-format';
  import { formatByteSize } from '$lib/utils/byte-size';
  import {
    unreadableNotes,
    readableTitle,
    type UnreadableNote
  } from '$lib/services/unreadable-notes';
  import { deleteUnreadableNotes } from '$lib/services/notes-sync.service';
  import ConfirmDialog from '$lib/components/shared/ConfirmDialog.svelte';

  const allFolders = foldersStore.all;

  const count = $derived($unreadableNotes.length);
  const folderById = $derived(new Map(flattenFolderTree($allFolders).map((f) => [f.id, f])));

  // Automatic backup exists in the native builds only (guideline 71); export
  // works everywhere.
  const showAutoBackup = __REBORN_NATIVE__;

  // "Settings -> Export & Import" from the menu's own labels; the arrow turns
  // in right-to-left text (guideline 12, Arabic).
  function menuPath(section: string): string {
    const arrow = $textDirection === 'rtl' ? ' ← ' : ' → ';
    return $t('settings_page.title') + arrow + section;
  }

  // Titles the loaded key still reads, tried once per row version: a failed
  // attempt is logged by CryptoManager, and the list is republished on every pull.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a cache read inside the effect, never rendered; `titles` is the reactive state
  const titleAttempts = new Map<string, string | null>();
  let titles = $state<Record<string, string>>({});

  $effect(() => {
    const list = $unreadableNotes;
    let cancelled = false;
    void (async () => {
      if (!cryptoManager.isInitialized()) return;
      const next: Record<string, string> = {};
      for (const note of list) {
        const key = `${note.id}@${note.updated_at}`;
        if (!titleAttempts.has(key)) {
          titleAttempts.set(
            key,
            await readableTitle(note, (ciphertext) => cryptoManager.decryptText(ciphertext))
          );
        }
        const title = titleAttempts.get(key);
        if (title) next[note.id] = title;
      }
      if (!cancelled) titles = next;
    })();
    return () => {
      cancelled = true;
    };
  });

  function when(iso: string): string {
    return formatSettingsDateTime(iso, $dateFormat, $timeFormat, $locale);
  }

  function folderLabel(note: UnreadableNote): string | null {
    if (!note.folder_id) return $t('sync_status.unreadable.no_folder');
    const folder = folderById.get(note.folder_id);
    if (!folder) return null;
    return folder.decrypt_failed ? $t('folders.undecryptable') : folder.name;
  }

  // Ids the open confirm is about (one note or all of them). Kept after the
  // dialog closes so its text does not change while it fades out.
  let pendingIds = $state<string[]>([]);
  let confirmOpen = $state(false);
  let deleteFailed = $state(false);

  function askDelete(ids: string[]) {
    pendingIds = ids;
    confirmOpen = true;
  }

  async function confirmDelete() {
    deleteFailed = false;
    try {
      await deleteUnreadableNotes(pendingIds);
    } catch {
      deleteFailed = true;
    }
  }
</script>

{#if count > 0}
  <div
    role="status"
    class="mb-2 space-y-1.5 rounded-md border border-amber-400/50 bg-amber-500/10 px-2.5 py-2 text-xs"
  >
    <p class="flex items-start gap-1.5 font-medium text-amber-700 dark:text-amber-400">
      <AlertTriangle class="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{$t('sync_status.unreadable.title', { values: { count } })}</span>
    </p>
    <p class="ps-5 break-words text-muted-foreground">
      {$t('sync_status.unreadable.reason', { values: { count } })}
    </p>

    <ul
      aria-label={$t('sync_status.unreadable.list_label')}
      class="ms-5 max-h-48 space-y-1 overflow-y-auto"
    >
      {#each $unreadableNotes as note (note.id)}
        {@const created = when(note.created_at)}
        {@const changed = when(note.updated_at)}
        {@const folder = folderLabel(note)}
        <li
          class="flex items-start gap-2 rounded-md border border-amber-400/30 bg-background/70 px-2 py-1.5"
        >
          <div class="min-w-0 flex-1 space-y-0.5">
            <p class="truncate font-medium">
              {#if titles[note.id]}
                <bdi>{titles[note.id]}</bdi>
              {:else}
                <span class="italic text-muted-foreground">
                  {$t('sync_status.unreadable.untitled')}
                </span>
              {/if}
            </p>
            <p class="text-muted-foreground">
              {$t('sync_status.unreadable.created')}
              <bdi dir={$textDirection}>{created}</bdi>
            </p>
            {#if changed !== created}
              <p class="text-muted-foreground">
                {$t('sync_status.unreadable.changed')}
                <bdi dir={$textDirection}>{changed}</bdi>
              </p>
            {/if}
            <p class="break-words text-muted-foreground">
              {#if folder}<bdi>{folder}</bdi>{/if}
              {#if note.content_bytes !== null}
                {#if folder}<span aria-hidden="true" class="px-0.5">·</span>{/if}
                {$t('sync_status.unreadable.content')}:
                {#if note.content_bytes === 0}
                  {$t('sync_status.unreadable.empty')}
                {:else}
                  <bdi dir={$textDirection}>{formatByteSize(note.content_bytes, $locale)}</bdi>
                {/if}
              {/if}
              {#if note.in_trash}
                <span aria-hidden="true" class="px-0.5">·</span>
                {$t('sync_status.unreadable.in_trash')}
              {/if}
            </p>
          </div>
          <button
            type="button"
            onclick={() => askDelete([note.id])}
            aria-label={$t('sync_status.unreadable.delete_one_aria', {
              values: { date: isolateInDirection(created, $textDirection) }
            })}
            class="flex shrink-0 items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs transition-colors hover:bg-accent"
          >
            <Trash2 class="h-3.5 w-3.5" aria-hidden="true" />
            {$t('sync_status.unreadable.delete_one_btn')}
          </button>
        </li>
      {/each}
    </ul>

    {#if deleteFailed}
      <p role="alert" class="ps-5 break-words text-destructive">
        {$t('sync_status.unreadable.delete_failed')}
      </p>
    {/if}
    {#if count > 1}
      <div class="ps-5">
        <button
          type="button"
          onclick={() => askDelete($unreadableNotes.map((n) => n.id))}
          class="flex items-center gap-1.5 rounded-md border bg-background px-2.5 py-1 text-xs transition-colors hover:bg-accent"
        >
          <Trash2 class="h-3.5 w-3.5" aria-hidden="true" />
          {$t('sync_status.unreadable.delete_all_btn')}
        </button>
      </div>
    {/if}

    <p class="ps-5 break-words text-muted-foreground">
      {$t('sync_status.unreadable.others_ok')}
    </p>
    <ul class="space-y-1 ps-5">
      {#if showAutoBackup}
        <li>
          <a
            href={resolve('/settings/backup')}
            class="inline-flex items-start gap-1.5 font-medium text-foreground underline decoration-foreground/40 underline-offset-2 hover:decoration-foreground"
          >
            <DatabaseBackup class="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{menuPath($t('settings_page.backup.hub_title'))}</span>
          </a>
        </li>
      {/if}
      <li>
        <a
          href={resolve('/settings/import-export')}
          class="inline-flex items-start gap-1.5 font-medium text-foreground underline decoration-foreground/40 underline-offset-2 hover:decoration-foreground"
        >
          <FileDown class="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{menuPath($t('settings_page.export_import.title'))}</span>
        </a>
      </li>
    </ul>
  </div>
{/if}

<ConfirmDialog
  bind:open={confirmOpen}
  title={$t('sync_status.unreadable.confirm_title', { values: { count: pendingIds.length } })}
  description={$t('sync_status.unreadable.confirm_desc', {
    values: { count: pendingIds.length }
  })}
  confirmText={$t('notes.perm_delete_confirm')}
  destructive
  onConfirm={confirmDelete}
/>
