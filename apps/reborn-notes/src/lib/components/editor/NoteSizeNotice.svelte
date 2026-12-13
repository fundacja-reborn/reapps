<script lang="ts">
  /**
   * The open note against the size limit of one note (long notes,
   * 2026-12-13). It used to be a "406 KB / 488 KB" counter in the header from
   * 80 % of the limit on: it looked like a note still loading and said what it
   * was only in a tooltip. Now a line under the header:
   *  - over the limit (nothing is saved): in every view - a checkbox ticked in
   *    the preview is not saved either;
   *  - from 90 % of the limit: a quiet line while the note is edited (edit and
   *    split view), not in the preview, where nothing grows the note.
   * The save status icon in the header stays as it is.
   */
  import { AlertTriangle, Info } from '@lucide/svelte';
  import { isolateInDirection, textDirection } from '@reborn/i18n';
  import { locale, t } from '$lib/stores/i18n.store';
  import { noteDetailService } from '$lib/services/note-detail.service.svelte';
  import { formatByteSize } from '$lib/utils/byte-size';

  let {
    editing
  }: {
    /** The note is open in the editor (edit or split view). */
    editing: boolean;
  } = $props();

  const NEAR_LIMIT = 0.9;

  const limit = $derived(noteDetailService.contentLimitBytes);
  const size = $derived(noteDetailService.contentSize);
  const over = $derived(!noteDetailService.isLoading && noteDetailService.isOverLimit);
  const near = $derived(
    !over && editing && !noteDetailService.isLoading && limit > 0 && size >= limit * NEAR_LIMIT
  );

  // Sizes inside a translated sentence: kept in their own order in a
  // right-to-left UI (the digits and the unit read left to right).
  const bytes = (n: number) => isolateInDirection(formatByteSize(n, $locale), $textDirection);
</script>

{#if over}
  <div
    class="flex shrink-0 items-start gap-2 border-b bg-destructive/10 px-4 py-2 text-xs text-destructive"
    role="alert"
  >
    <AlertTriangle class="mt-px h-3.5 w-3.5 shrink-0" />
    <span class="min-w-0"
      >{$t('notes.errors.size_limit_exceeded', { values: { max: bytes(limit) } })}</span
    >
  </div>
{:else if near}
  <div
    class="flex shrink-0 items-start gap-2 border-b bg-muted/50 px-4 py-2 text-xs text-muted-foreground"
    role="note"
  >
    <Info class="mt-px h-3.5 w-3.5 shrink-0" />
    <span class="min-w-0"
      >{$t('notes.size_near_limit', { values: { size: bytes(size), max: bytes(limit) } })}</span
    >
  </div>
{/if}
