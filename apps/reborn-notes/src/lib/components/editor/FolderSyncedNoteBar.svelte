<script lang="ts">
  /**
   * Line above the title of a note that is a copy of a file in a synced
   * folder (live folder sync, guideline 67). Disk wins: when the file
   * changes, the note is replaced and its previous text goes into the version
   * history. The line says so before the user edits, on every device - the
   * linked one knows from its file-to-note manifest, the others from the
   * folder sync marker in the folder's encrypted metadata (see
   * utils/synced-note.ts). It says where the file is, "on this device" or
   * "on another device", so the folder is not taken for a folder made in the
   * app, and a phone does not suggest the file is on the phone.
   *
   * A quiet, permanent line rather than a dialog on edit: a dialog would stop
   * every edit of a synced note, and people click such dialogs away unread.
   */
  import { FolderSync } from '@lucide/svelte';
  import { t } from '$lib/stores/i18n.store';
  import { foldersStore } from '$lib/stores/folders.store';
  import { folderSyncStatus } from '$lib/services/folder-sync.service';
  import { findSyncedSourceFolder } from '$lib/utils/synced-note';

  let {
    noteId,
    folderId
  }: {
    noteId: string;
    /** The note's folder (null / undefined = no folder). */
    folderId: string | null | undefined;
  } = $props();

  const allFolders = foldersStore.all;

  const source = $derived(
    findSyncedSourceFolder(noteId, folderId, $allFolders, $folderSyncStatus)
  );

  // The folder name sits inside a translated sentence, where <bdi> cannot go:
  // first-strong isolates do the same job, so a right-to-left name keeps its
  // order in a left-to-right sentence and the other way round. Built from code
  // points: a literal isolate in the source trips Svelte's bidi-character check.
  const FIRST_STRONG_ISOLATE = String.fromCodePoint(0x2068);
  const POP_DIRECTIONAL_ISOLATE = String.fromCodePoint(0x2069);
  const folderName = $derived(
    source
      ? FIRST_STRONG_ISOLATE +
          (source.folder.decrypt_failed ? $t('folders.undecryptable') : source.folder.name) +
          POP_DIRECTIONAL_ISOLATE
      : ''
  );
</script>

{#if source}
  <div
    class="flex shrink-0 items-start gap-2 border-b bg-muted/50 px-4 py-2 text-xs text-muted-foreground"
    role="note"
  >
    <FolderSync class="mt-px h-3.5 w-3.5 shrink-0" />
    <span class="min-w-0"
      >{$t(
        source.onThisDevice
          ? 'folders.synced_note_notice_this_device'
          : 'folders.synced_note_notice_other_device',
        { values: { folder: folderName } }
      )}</span
    >
  </div>
{/if}
