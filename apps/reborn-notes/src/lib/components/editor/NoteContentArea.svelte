<script lang="ts">
  import { resolve } from '$app/paths';
  import NoteEditor from '$lib/components/NoteEditor.svelte';
  import MarkdownPreview from '$lib/components/MarkdownPreview.svelte';
  import MarkdownDiffView from '$lib/components/MarkdownDiffView.svelte';
  import { noteDetailService } from '$lib/services/note-detail.service.svelte';
  import { t } from '$lib/stores/i18n.store';
  import { preserveBlankLines } from '$lib/stores/app-settings.store';
  import { foldedSlugsFor, headingFolds } from '$lib/stores/heading-folds.store';
  import { applyToc, removeToc, isTocStale } from '$lib/utils/toc';
  import { copyText } from '$lib/utils/clipboard';
  import { buildHeadingLink } from '$lib/services/note-link-utils';
  import { toastStore } from '@reborn/ui';
  import type { ImageLoadMode, PeriodicKind } from '@reborn/storage';

  type ViewMode = 'edit' | 'split' | 'preview';

  let {
    noteId,
    effectiveViewMode,
    historyMode,
    historyViewMode,
    selectedVersion,
    previousVersion,
    editorRef = $bindable(null),
    previewScrollEl = $bindable(null),
    previewContentEl = $bindable(null),
    autocompleteNotes,
    imageLoadMode = 'ask' as ImageLoadMode,
    noteKind = null,
    parentScroll = false,
    isMobile = false,
    oncontentchange,
    onviewinit,
    onviewdestroy,
    onpreviewrender,
    onnotelinkrequest,
    onnotelink
  }: {
    noteId: string;
    effectiveViewMode: ViewMode;
    historyMode: 'closed' | 'list' | 'diff';
    historyViewMode: 'preview' | 'diff';
    selectedVersion: import('@reborn/types').NoteHistoryDecrypted | null;
    previousVersion: import('@reborn/types').NoteHistoryDecrypted | null;
    editorRef: NoteEditor | null;
    previewScrollEl: HTMLElement | null;
    previewContentEl?: HTMLElement | null;
    autocompleteNotes: { id: string; title: string }[];
    imageLoadMode?: ImageLoadMode;
    /** Periodic kind of the open note (daily/weekly/monthly), or null for a regular
     *  note. Drives kind-aware editor placeholder copy. */
    noteKind?: PeriodicKind | null;
    /** When true (desktop edit mode), the parent scrolls and editor grows to content.
     *  Effective only in single-pane edit mode — split view always uses independent
     *  scrolls per pane. */
    parentScroll?: boolean;
    /** When true, the editor renders the mobile toolbar (sticky on top of editor). */
    isMobile?: boolean;
    oncontentchange: (content: string) => void;
    /** Forwarded from NoteEditor — fires when CM6 EditorView is created. */
    onviewinit?: (view: import('@codemirror/view').EditorView) => void;
    /** Forwarded from NoteEditor — fires before the EditorView is destroyed. */
    onviewdestroy?: () => void;
    /** Forwarded from MarkdownPreview — fires after each render commit. */
    onpreviewrender?: () => void;
    onnotelinkrequest: () => void;
    onnotelink: (noteId: string, anchor?: string) => void;
  } = $props();

  // Split view always uses independent scrolls per pane — sticky+100dvh inside a
  // flex container caused reflow loops on iOS Safari. Edit and preview both let
  // the parent scroll (parent grows with content, sticky toolbar/header work).
  const isParentScrollActive = $derived(parentScroll && effectiveViewMode !== 'split');

  // Split view: the editor's formatting toolbar wraps to 1-2 rows by pane width
  // (variable height). NoteEditor measures it and reports here; we mirror it onto
  // the preview header's min-height so both panes' first line stays aligned
  // regardless of how the toolbar wraps. Measured upstream, never hardcoded.
  let splitToolbarHeight = $state(0);

  const placeholderText = $derived(
    noteKind ? $t(`notes.periodic.${noteKind}.placeholder`) : $t('editor.placeholder')
  );

  // Matches a GFM task marker `- [ ]` / `- [x]` / `* [X]` / `+ [ ]` exactly
  // where the parser would recognise one: at the start of a line (allowing
  // any leading indent), bullet char + space, square-bracketed marker, then
  // a single trailing space. The same pattern is used by the Live Preview
  // toggle in `decorations.ts` — keep them in sync.
  const TASK_MARKER_RE = /^([ \t]*[-+*] )(\[[ xX]\])( )/gm;

  /**
   * Toggle the Nth GFM task marker (zero-based) in `source` to `desired` and
   * return the new string. Used to map a checkbox click in MarkdownPreview
   * back to a markdown source edit. If the index doesn't resolve (parser/
   * renderer disagreement, source out of sync), returns the source unchanged.
   */
  function toggleTaskAt(source: string, index: number, desired: boolean): string {
    let i = 0;
    let result: string | null = null;
    source.replace(TASK_MARKER_RE, (match, prefix: string, marker: string, suffix: string, offset: number) => {
      if (i === index && result === null) {
        const newMarker = desired ? '[x]' : '[ ]';
        if (marker !== newMarker) {
          result =
            source.slice(0, offset + prefix.length) +
            newMarker +
            source.slice(offset + prefix.length + marker.length);
        } else {
          result = source;
        }
      }
      i++;
      return match;
    });
    return result ?? source;
  }

  function handleTaskToggle(taskIndex: number, desired: boolean): void {
    const next = toggleTaskAt(noteDetailService.content, taskIndex, desired);
    if (next === noteDetailService.content) return;
    oncontentchange(next);
  }

  // In-note table of contents - the preview's corner toolbar (refresh / remove)
  // mutates the markdown source the same way the task-checkbox toggle does.
  // `tocStale` flips the refresh button to its "out of date" state when the
  // headings have drifted from the listed entries.
  function handleTocRefresh(): void {
    const next = applyToc(noteDetailService.content, { title: $t('toc.title') });
    if (next !== null) oncontentchange(next);
  }
  function handleTocDelete(): void {
    const next = removeToc(noteDetailService.content);
    if (next !== null) oncontentchange(next);
  }
  const tocStale = $derived(isTocStale(noteDetailService.content, { title: $t('toc.title') }));

  // Collapsible sections (#582): the folded sections of this note, shared with
  // the editor through the store. The preview reports a click (or a jump that
  // had to open a section) as the new list.
  const foldedHeadings = $derived(foldedSlugsFor($headingFolds, noteId));
  function handleHeadingFoldsChange(slugs: string[]): void {
    headingFolds.set(noteId, slugs);
  }

  /**
   * Copy an internal link to a heading from the rendered Preview's hover button.
   * Built by the shared {@link buildHeadingLink} so it is byte-identical to the
   * Live Preview editor's copy; pasted back into this note it self-cleans to the
   * bare `#slug` via the editor's paste handler. Silent no-op if the clipboard
   * write fails (mirrors the code-block copy button).
   */
  async function handleHeadingLinkCopy(slug: string, text: string): Promise<void> {
    if (await copyText(buildHeadingLink(noteId, slug, text))) {
      toastStore.success($t('notes.heading_link_copied'));
    }
  }

  // Privacy hint + deep-link to the image-loading preference, surfaced next to
  // the "Load all images" button so the owner understands why their own images
  // don't auto-load and can flip the default in one click. MarkdownPreview only
  // renders the row when imageLoadMode === 'ask' AND the note contains external
  // images, so passing these props unconditionally is safe — they stay hidden
  // when they wouldn't apply.
  const loadAllImagesHint = $derived($t('editor.image_load_all_hint'));

  // The note is still being read (note-detail.service: no text yet, typing
  // refused). Quick on a desktop; when it takes a moment (a long note, a
  // slower phone), a line says so instead of an empty note that looks final.
  const OPENING_HINT_MS = 150;
  let openingHint = $state(false);
  $effect(() => {
    if (!noteDetailService.isLoading) {
      openingHint = false;
      return;
    }
    const timer = setTimeout(() => (openingHint = true), OPENING_HINT_MS);
    return () => clearTimeout(timer);
  });
  const settingsLinkLabel = $derived($t('editor.image_load_all_settings_link'));
  const settingsLinkHref = resolve('/settings/appearance');
</script>

<div class="relative {isParentScrollActive ? '' : 'flex min-h-0 flex-1 overflow-hidden'}">
  {#if openingHint && historyMode !== 'diff'}
    <div class="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-center pt-6">
      <p class="rounded-md bg-background/90 px-3 py-1.5 text-sm text-muted-foreground" role="status">
        {$t('notes.opening_note')}
      </p>
    </div>
  {/if}
  {#if historyMode === 'diff' && selectedVersion}
    <!-- History content -->
    {#if historyViewMode === 'diff' && previousVersion}
      <MarkdownDiffView
        oldText={previousVersion.content}
        newText={selectedVersion.content}
        oldTitle={previousVersion.title}
        newTitle={selectedVersion.title}
      />
    {:else}
      <MarkdownPreview
        content={selectedVersion.content}
        class="flex-1 px-5"
        {imageLoadMode}
        preserveBlankLines={$preserveBlankLines}
        selectAllTarget
      />
    {/if}
  {:else}
    <!-- Normal editor content -->
    <main class={isParentScrollActive ? '' : 'min-h-0 flex-1 overflow-hidden'}>
      {#if effectiveViewMode === 'edit'}
        <NoteEditor
          bind:this={editorRef}
          content={noteDetailService.content}
          locked={noteDetailService.isLoading}
          placeholder={placeholderText}
          onchange={oncontentchange}
          {onviewinit}
          {onviewdestroy}
          {onnotelinkrequest}
          onnotelinkclick={onnotelink}
          availableNotes={autocompleteNotes}
          currentNoteId={noteId}
          parentScroll={parentScroll}
          {isMobile}
          {imageLoadMode}
          onTocRefresh={handleTocRefresh}
          onTocDelete={handleTocDelete}
        />
      {:else if effectiveViewMode === 'split'}
        <!-- Split: each pane owns its scroll; sync handled by scroll-sync.ts.
             Avoids sticky+100dvh reflow loop that caused auto-scroll-to-top on iOS. -->
        <div class="flex divide-x rtl:divide-x-reverse divide-border h-full min-h-0">
          <div class="min-w-0 flex-1 overflow-hidden">
            <NoteEditor
              bind:this={editorRef}
              content={noteDetailService.content}
              locked={noteDetailService.isLoading}
              placeholder={placeholderText}
              onchange={oncontentchange}
              {onviewinit}
              {onviewdestroy}
              {onnotelinkrequest}
              availableNotes={autocompleteNotes}
              currentNoteId={noteId}
              parentScroll={false}
              splitView
              ontoolbarheight={(h) => (splitToolbarHeight = h)}
              {isMobile}
              {imageLoadMode}
              onTocRefresh={handleTocRefresh}
              onTocDelete={handleTocDelete}
            />
          </div>
          <div class="flex min-w-0 flex-1 flex-col overflow-hidden">
            <div
              class="flex shrink-0 items-center border-b bg-background/95 backdrop-blur-sm px-4 py-1.5"
              style:min-height={splitToolbarHeight ? `${splitToolbarHeight}px` : null}
            >
              <span class="flex h-7 items-center text-xs font-medium text-muted-foreground">{$t('editor.preview')}</span>
            </div>
            <MarkdownPreview
              content={noteDetailService.content}
              class="flex-1 overflow-y-auto px-5"
              bind:scrollEl={previewScrollEl}
              bind:contentEl={previewContentEl}
              onrender={onpreviewrender}
              onNoteLink={onnotelink}
              onTaskToggle={handleTaskToggle}
              onTocRefresh={handleTocRefresh}
              onTocDelete={handleTocDelete}
              onHeadingLinkCopy={handleHeadingLinkCopy}
              headingLinkLabel={$t('editor.copy_heading_link')}
              {foldedHeadings}
              onHeadingFoldsChange={handleHeadingFoldsChange}
              {tocStale}
              {imageLoadMode}
              preserveBlankLines={$preserveBlankLines}
              {loadAllImagesHint}
              {settingsLinkLabel}
              {settingsLinkHref}
              selectAllTarget
              deferUpdates
            />
          </div>
        </div>
      {:else}
        <div class="w-full px-5 pt-4 pb-6">
          <div class="mx-auto max-w-3xl">
          <MarkdownPreview
            content={noteDetailService.content}
            bind:scrollEl={previewScrollEl}
            bind:contentEl={previewContentEl}
            onrender={onpreviewrender}
            onNoteLink={onnotelink}
            onTaskToggle={handleTaskToggle}
            onTocRefresh={handleTocRefresh}
            onTocDelete={handleTocDelete}
            onHeadingLinkCopy={handleHeadingLinkCopy}
            headingLinkLabel={$t('editor.copy_heading_link')}
            {foldedHeadings}
            onHeadingFoldsChange={handleHeadingFoldsChange}
            {tocStale}
            {imageLoadMode}
            preserveBlankLines={$preserveBlankLines}
            {loadAllImagesHint}
            {settingsLinkLabel}
            {settingsLinkHref}
            selectAllTarget
          />
          </div>
        </div>
      {/if}
    </main>
  {/if}
</div>
