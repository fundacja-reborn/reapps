<script lang="ts">
  import { Pin, Waypoints } from '@lucide/svelte';
  import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@reborn/ui';
  import { t } from '$lib/stores/i18n.store';
  import LinkedNotesList from './LinkedNotesList.svelte';

  let {
    noteId,
    open,
    onnavigate,
    onclose,
    showPin = false,
    onpin
  }: {
    noteId: string;
    open: boolean;
    /** Navigate to a linked note (parent decides whether to also close on mobile). */
    onnavigate: (noteId: string) => void;
    onclose: () => void;
    /** Show the "pin" affordance (desktop only) that docks the panel beside the editor. */
    showPin?: boolean;
    /** Dock the panel (sets the global docked-panel preference). */
    onpin?: () => void;
  } = $props();

  function handleOpenChange(isOpen: boolean) {
    if (!isOpen) onclose();
  }
</script>

<Sheet {open} onOpenChange={handleOpenChange}>
  <SheetContent
    side="right"
    overlayClass="bg-black/20"
    class="flex w-80 flex-col gap-0 p-0 pb-(--rn-safe-bottom) sm:max-w-sm"
  >
    <SheetHeader class="shrink-0 border-b px-4 py-3">
      <div class="flex items-center gap-2">
        <SheetTitle class="flex items-center gap-2 text-sm">
          <Waypoints class="h-4 w-4 text-muted-foreground" />
          {$t('linked_notes.title')}
        </SheetTitle>
        {#if showPin}
          <button
            type="button"
            onclick={onpin}
            title={$t('linked_notes.pin')}
            aria-label={$t('linked_notes.pin')}
            class="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground
                   transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            <Pin class="h-4 w-4" />
          </button>
        {/if}
      </div>
    </SheetHeader>

    <LinkedNotesList {noteId} enabled={open} {onnavigate} />
  </SheetContent>
</Sheet>
