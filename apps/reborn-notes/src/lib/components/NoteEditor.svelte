<script lang="ts">
  import { onMount, onDestroy, untrack } from 'svelte';
  import { EditorView, keymap, placeholder as placeholderExt } from '@codemirror/view';
  import { EditorState, Compartment, Prec } from '@codemirror/state';
  import { defaultKeymap, historyKeymap, indentWithTab } from '@codemirror/commands';
  import {
    syntaxHighlighting,
    defaultHighlightStyle,
    ensureSyntaxTree
  } from '@codemirror/language';
  import { oneDark } from '@codemirror/theme-one-dark';
  import { noteLinkAutocomplete, type NoteLinkItem } from '$lib/editor/note-link-autocomplete';
  import { noteLinkDecoration } from '$lib/editor/note-link-decoration';
  import { noteSearchExtension } from '$lib/editor/note-search';
  import { bidiLines } from '$lib/editor/bidi';
  import {
    clearHistory,
    createHistoryCompartment,
    externalContentChange,
    historyExtension
  } from '$lib/editor/external-content';
  import { ownSelection } from '$lib/editor/own-selection';
  import { stillClick } from '$lib/editor/still-click';
  import { desktopRepaintLayer } from '$lib/editor/desktop-repaint';
  import { focusKeepScroll } from '$lib/editor/focus-keep-scroll';
  import { directionMarkAtomicRanges, toggleLineDirection } from '$lib/editor/direction-mark';
  import { listIndent, listOutdent } from '$lib/editor/list-keymap';
  import {
    foldAllHeadings,
    headingFold,
    syncHeadingFolds,
    unfoldAllHeadings
  } from '$lib/editor/heading-fold';
  import { foldedSlugsFor, headingFolds } from '$lib/stores/heading-folds.store';
  import { extractHeadings } from '$lib/utils/heading-outline';
  import {
    BULLET_ANCHOR,
    shouldInsertBulletAnchor,
    stripBulletAnchorListener
  } from '$lib/editor/bullet-anchor';
  import {
    createLivePreviewExtension,
    getMarkdownExtension,
    rebuildLivePreview,
    registerCodeBlockView,
    wrapCellSelection
  } from '$lib/editor/live-preview';
  import { computeInlineWrap } from '$lib/editor/inline-wrap';
  import { effectiveEditorMode } from '$lib/stores/app-settings.store';
  import type { ImageLoadMode } from '@reborn/storage';
  import { isDataUri } from '$lib/utils/markdown-sanitizer';
  import { copyText } from '$lib/utils/clipboard';
  import { simplifySelfNoteLinks, buildHeadingLink } from '$lib/services/note-link-utils';
  import { toastStore } from '@reborn/ui';
  import {
    ArrowLeftRight,
    Bold,
    ChevronsDownUp,
    ChevronsUpDown,
    Italic,
    Strikethrough,
    Code,
    Link,
    List,
    ListChecks,
    ListOrdered,
    Quote,
    SquareCode,
    Undo2,
    Redo2,
    FileText,
    ImageIcon,
    Table2
  } from '@lucide/svelte';
  import * as Dialog from '@reborn/ui/components/dialog';
  import { undo, redo } from '@codemirror/commands';
  import { t } from '$lib/stores/i18n.store';
  import { containsRtlText, textDirection } from '@reborn/i18n';

  let {
    content = '',
    placeholder = 'Start writing...',
    readonly = false,
    locked = false,
    parentScroll = false,
    isMobile = false,
    splitView = false,
    onchange,
    onscrollerinit,
    onviewinit,
    onviewdestroy,
    onnotelinkrequest,
    onnotelinkclick,
    ontoolbarheight,
    availableNotes = [],
    currentNoteId = null,
    imageLoadMode = 'ask' as ImageLoadMode,
    onTocRefresh,
    onTocDelete
  }: {
    content?: string;
    placeholder?: string;
    readonly?: boolean;
    /**
     * The note is still being read: typing is refused until its text is in
     * (it would be replaced by it), and the toolbar stays where it is.
     */
    locked?: boolean;
    /** When true, the editor grows to content height (no own scroll) and toolbar becomes sticky + centered. */
    parentScroll?: boolean;
    /** When true, the editor renders the mobile toolbar (sticky on top of editor). */
    isMobile?: boolean;
    /** When true, indicates editor is in split view context (toolbar full-width, no max-w centering). */
    splitView?: boolean;
    onchange?: (content: string) => void;
    /** Called once after CM6 mounts - passes the scrollable .cm-scroller element */
    onscrollerinit?: (el: HTMLElement) => void;
    /**
     * Called once after CM6 mounts - passes the EditorView. Used by
     * scroll-sync to build a line-based adapter; safe to ignore.
     */
    onviewinit?: (view: EditorView) => void;
    /** Called once before the EditorView is destroyed (for adapter cleanup). */
    onviewdestroy?: () => void;
    /** Called when user requests to insert a note link (toolbar button or Ctrl+Shift+K) */
    onnotelinkrequest?: () => void;
    /**
     * Called when a rendered note-link widget is clicked (Live Preview mode).
     * `anchor` is the optional `#heading-slug` (without the `#`) when the link
     * targets a heading (`note:UUID#slug`).
     */
    onnotelinkclick?: (noteId: string, anchor?: string) => void;
    /**
     * Split view only - reports the formatting toolbar's measured height
     * (border-box, px) whenever it changes. The toolbar wraps to 1-2 rows by
     * pane width, so the preview pane uses this to match its header height and
     * keep the first line of both columns aligned. Measured, never hardcoded.
     */
    ontoolbarheight?: (height: number) => void;
    /** Notes available for [[ autocomplete */
    availableNotes?: NoteLinkItem[];
    /** Current note id (excluded from autocomplete suggestions) */
    currentNoteId?: string | null;
    /** User preference for external image loading - drives `ImageWidget` rendering. */
    imageLoadMode?: ImageLoadMode;
    /** Live Preview only - insert-or-refresh the in-note TOC (corner refresh button). */
    onTocRefresh?: () => void;
    /** Live Preview only - remove the in-note TOC (corner trash button). */
    onTocDelete?: () => void;
  } = $props();

  let editorRootEl: HTMLDivElement;
  let editorContainer: HTMLDivElement;
  /** Split-view formatting toolbar element - measured to align the preview header. */
  let toolbarEl = $state<HTMLDivElement | null>(null);

  // Only people who write right to left need the direction button, so it stays
  // out of the toolbar for everyone else.
  const showDirectionToggle = $derived($textDirection === 'rtl' || containsRtlText(content));
  let view: EditorView | undefined;
  /** True while a section of the note is folded - flips the toolbar button. */
  let hasFoldedSections = $state(false);
  let isExternalUpdate = false;
  const themeCompartment = new Compartment();
  const readonlyCompartment = new Compartment();
  const autocompleteCompartment = new Compartment();
  const livePreviewCompartment = new Compartment();
  const placeholderCompartment = new Compartment();
  const historyCompartment = createHistoryCompartment();
  /**
   * The note whose edits the undo history holds. The editor is reused for
   * every note, so a different `currentNoteId` empties the history
   * (`$lib/editor/external-content`). Plain variable: written by the content
   * sync effect, never a dependency of it.
   */
  let historyNoteId: string | null = null;

  function isDark(): boolean {
    return document.documentElement.classList.contains('dark');
  }

  /**
   * Builds the Live Preview options bag from an explicit mode argument + i18n.
   *
   * Mode is passed in (rather than read from the closure) so the `$effect`
   * below can read `imageLoadMode` directly into a `const` - that read is the
   * reactive dep, and an explicit assignment can't be silently DCE'd. The
   * helper itself stays a plain function; calling it from inside or outside
   * a reactive context is equally safe.
   */
  function livePreviewOptions(mode: ImageLoadMode) {
    return {
      imageLoadMode: mode,
      imageLabels: {
        load: $t('editor.image_load'),
        base64Blocked: $t('editor.image_base64_blocked')
      },
      codeLabels: {
        copy: $t('editor.code_copy'),
        copied: $t('editor.code_copied')
      },
      tocLabels: {
        refresh: $t('toc.refresh'),
        stale: $t('toc.stale'),
        remove: $t('toc.remove')
      },
      tableLabels: {
        alignLeft: $t('editor.table_align_left'),
        alignCenter: $t('editor.table_align_center'),
        alignRight: $t('editor.table_align_right'),
        insertColumnLeft: $t('editor.table_insert_column_left'),
        insertColumnRight: $t('editor.table_insert_column_right'),
        deleteColumn: $t('editor.table_delete_column'),
        insertRowAbove: $t('editor.table_insert_row_above'),
        insertRowBelow: $t('editor.table_insert_row_below'),
        deleteRow: $t('editor.table_delete_row')
      },
      headingLinkLabel: $t('editor.copy_heading_link'),
      // The widget DOM is inert; the corner buttons act through these. They mutate
      // `noteDetailService.content` upstream (same path as the kebab menu and the
      // rendered preview's toolbar), which flows back as the `content` prop and
      // rebuilds the widget.
      tocActions: {
        refresh: () => onTocRefresh?.(),
        remove: () => onTocDelete?.()
      }
    };
  }

  // ── Formatting helpers ──────────────────────────────────────────

  /** The focused Live Preview table cell, if the caret is currently inside one.
   *  Toolbar/shortcut formatting must target the cell's own contenteditable
   *  selection, not the (stale) CM6 document selection. */
  function focusedTableCell(): HTMLElement | null {
    const el = document.activeElement;
    if (
      el instanceof HTMLElement &&
      (el.tagName === 'TD' || el.tagName === 'TH') &&
      el.closest('.cm-lp-table-wrap')
    ) {
      return el;
    }
    return null;
  }

  /** Keep the editor/cell focused (and its selection alive) when a toolbar
   *  button is pressed: without this, mousedown moves focus to the button,
   *  blurring a table cell and losing its selection before the command runs.
   *  Harmless for normal editing (CM6 keeps its focus + selection). */
  function keepEditorFocus(node: HTMLElement) {
    const handler = (e: MouseEvent) => e.preventDefault();
    node.addEventListener('mousedown', handler);
    return {
      destroy() {
        node.removeEventListener('mousedown', handler);
      }
    };
  }

  /** Toolbar: open every folded section, or fold them all when none is folded. */
  function toggleAllSections() {
    if (!view) return;
    if (hasFoldedSections) unfoldAllHeadings(view);
    else foldAllHeadings(view);
  }

  // Folded sections are shared with the rendered preview and with the editor of
  // the next view mode (`heading-folds.store.ts`), named by heading slug. The
  // editor works in lines, so both directions go through the note's outline.
  // A fold the outline does not know (an underlined heading, a heading inside a
  // quote) has no slug: it stays in this editor only.

  /** Editor -> store: the folded lines changed. */
  function publishFoldedLines(lines: number[]) {
    if (!view || currentNoteId == null) return;
    const slugByLine = new Map(
      extractHeadings(view.state.doc.toString()).map((heading) => [heading.line, heading.slug])
    );
    const slugs: string[] = [];
    for (const line of lines) {
      const slug = slugByLine.get(line);
      if (slug) slugs.push(slug);
    }
    headingFolds.set(currentNoteId, slugs);
  }

  /** Store -> editor: fold what the store has folded, open what it has not. */
  function applyFoldedSlugs(slugs: readonly string[]) {
    if (!view) return;
    const folded = new Set(slugs);
    const wanted = new Map(
      extractHeadings(view.state.doc.toString()).map(
        (heading) => [heading.line, folded.has(heading.slug)] as const
      )
    );
    syncHeadingFolds(view, wanted);
  }

  function wrapSelection(marker: string): boolean {
    if (!view) return false;

    // Inside a Live Preview table cell the editable text lives in the cell's
    // contenteditable, not the CM6 doc - delegate so the wrap lands on the
    // cell's selection and round-trips through the table's edit pipeline.
    const cell = focusedTableCell();
    if (cell) return wrapCellSelection(cell, marker);

    const { state } = view;
    const sel = state.selection.main;
    const selected = state.sliceDoc(sel.from, sel.to);
    const { insert, anchor, head } = computeInlineWrap(selected, marker);

    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + anchor, head: sel.from + head }
    });
    view.focus();
    return true;
  }

  function toggleTextDirection(): boolean {
    if (!view) return false;
    // Inside a table cell the caret is not in the CM6 doc, and a mark would land
    // on the table's source. Cells keep their automatic direction.
    if (focusedTableCell()) return false;
    const spec = toggleLineDirection(view.state, $textDirection);
    if (spec) view.dispatch(spec);
    view.focus();
    return true;
  }

  function prefixLine(prefix: string, preserveIndent = true): boolean {
    if (!view) return false;
    const { state } = view;
    const line = state.doc.lineAt(state.selection.main.from);
    const text = line.text;
    // Default preserves leading whitespace so toolbar actions on a nested
    // list item (e.g. converting `   1. three` to bullet) yield `   * three`
    // rather than placing the new marker in column 0. Headings opt out -
    // a heading inside a list is a semantic anomaly, so we lift the line
    // back to top level.
    const leadingWs = (text.match(/^\s*/) ?? [''])[0];
    const afterWs = text.slice(leadingWs.length);
    const indent = preserveIndent ? leadingWs : '';

    // Treat any bullet marker (`- `/`* `/`+ `) - with or without a GFM task
    // marker `[ ]` / `[x]` after it - as the same type; any ordered marker
    // (`N. `/`N) `) as the same type. A single click toggles off regardless
    // of which char/number is in the source, and converting between
    // bullet/task/ordered replaces the existing marker rather than stacking.
    const activeMarker = afterWs.match(/^([-+*] (?:\[[ xX]\] )?|\d+[.)] )/);
    const isBulletPrefix = /^[-+*] $/.test(prefix);
    const isOrderedPrefix = /^\d+[.)] $/.test(prefix);
    const isTaskPrefix = /^[-+*] \[[ xX]\] $/.test(prefix);
    const activeIsTask =
      activeMarker !== null && /^[-+*] \[[ xX]\] /.test(activeMarker[0]);
    // Bullet button on an existing task line: don't treat as same-type - let
    // the rebuild branch run, which strips the task marker and inserts a
    // plain bullet (so `- [ ] foo` → `- foo`, not toggle off).
    const sameTypeActive =
      activeMarker !== null &&
      ((isBulletPrefix && !activeIsTask && /^[-+*] /.test(activeMarker[0])) ||
        (isTaskPrefix && activeIsTask) ||
        (isOrderedPrefix && /^\d+[.)] /.test(activeMarker[0])));

    if (afterWs.startsWith(prefix) || sameTypeActive) {
      const stripLen = activeMarker ? activeMarker[0].length : prefix.length;
      const from = line.from + leadingWs.length;
      view.dispatch({
        changes: { from: line.from, to: from + stripLen, insert: indent },
        selection: { anchor: line.from + indent.length }
      });
    } else {
      // Strip an existing block marker, then any GFM task marker that came
      // after it (so `- [ ] foo` → `foo`), so the rebuild adds the new
      // marker without doubling up.
      const stripped = afterWs
        .replace(/^(#{1,6} |> |[-+*] |\d+[.)] )/, '')
        .replace(/^\[[ xX]\] /, '');
      const trailing = shouldInsertBulletAnchor(prefix, indent, stripped)
        ? BULLET_ANCHOR
        : stripped;
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: `${indent}${prefix}${trailing}` },
        selection: { anchor: line.from + indent.length + prefix.length }
      });
    }
    view.focus();
    return true;
  }

  function insertHeading(level: number): boolean {
    return prefixLine('#'.repeat(level) + ' ', /* preserveIndent */ false);
  }

  function insertLink(): boolean {
    if (!view) return false;
    const { state } = view;
    const sel = state.selection.main;
    const selected = state.sliceDoc(sel.from, sel.to);
    const text = selected || $t('editor.link_text');
    const insert = `[${text}](url)`;
    const urlStart = sel.from + text.length + 3;

    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: urlStart, head: urlStart + 3 }
    });
    view.focus();
    return true;
  }

  export function insertNoteLink(noteId: string, title: string): void {
    if (!view) return;
    const { state } = view;
    const sel = state.selection.main;
    const insert = `[${title}](note:${noteId})`;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + insert.length }
    });
    view.focus();
  }

  /**
   * Copy an internal link to a heading in this note (Live Preview hover button).
   * The link is built by the shared {@link buildHeadingLink} so Live Preview and
   * the rendered Preview copy the exact same thing: the full cross-note
   * `[text](note:UUID#slug)`, which the paste handler collapses to the bare
   * `[text](#slug)` form when it lands back in this same note. Silent no-op if
   * the clipboard write fails (mirrors the code-block copy button).
   */
  async function copyHeadingLink(slug: string, text: string): Promise<void> {
    const link = buildHeadingLink(currentNoteId, slug, text);
    if (await copyText(link)) {
      toastStore.success($t('notes.heading_link_copied'));
    }
  }

  /**
   * Height (px) of the sticky formatting toolbar where it overlays the editor's
   * scroll container, fed to `EditorView.scrollMargins` so scroll-into-view keeps
   * headings / the caret BELOW the toolbar instead of behind it. Only the mobile
   * and desktop single-pane toolbars are `position: sticky` over the shared
   * scroller; the split-view / default toolbar sits above its own scroller (no
   * overlap → 0). Measured live because the toolbar wraps to 1-2 rows by width.
   */
  function stickyToolbarInset(): number {
    const el = toolbarEl;
    if (!el) return 0;
    if (!isMobile && !(parentScroll && !splitView)) return 0;
    return el.getBoundingClientRect().height;
  }

  /**
   * Scroll the editor to a 1-based source line (outline navigation in edit
   * mode). Places the cursor at the line start and scrolls it near the top.
   * No-op if the line is out of range (content changed since the outline built).
   */
  export function scrollToLine(line: number): void {
    if (!view) return;
    const { doc } = view.state;
    if (line < 1 || line > doc.lines) return;
    const pos = doc.line(line).from;
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 16 })
    });
    view.focus();
  }

  function insertCodeBlock(): boolean {
    if (!view) return false;
    const { state } = view;
    const sel = state.selection.main;
    const selected = state.sliceDoc(sel.from, sel.to);

    if (selected.includes('\n') || !selected) {
      const insert = selected ? `\`\`\`\n${selected}\n\`\`\`` : '```\n\n```';
      const anchor = selected ? sel.from + insert.length : sel.from + 4;
      view.dispatch({ changes: { from: sel.from, to: sel.to, insert }, selection: { anchor } });
    } else {
      wrapSelection('`');
    }
    view.focus();
    return true;
  }

  let showImageDialog = $state(false);
  let imageUrl = $state('');
  let imageAlt = $state('');
  let isBase64Url = $derived(isDataUri(imageUrl));

  function openImageDialog() {
    if (isMobile) view?.contentDOM.blur();
    imageUrl = '';
    imageAlt = '';
    showImageDialog = true;
  }

  function insertImage() {
    if (!view || !imageUrl.trim()) return;
    if (isDataUri(imageUrl.trim())) {
      toastStore.warning($t('editor.image_base64_blocked'));
      return;
    }
    const { state } = view;
    const sel = state.selection.main;
    const alt = imageAlt.trim() || 'image';
    const insert = `![${alt}](${imageUrl.trim()})`;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + insert.length }
    });
    view.focus();
    showImageDialog = false;
  }

  function handleImageDialogKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      insertImage();
    } else if (e.key === 'Escape') {
      showImageDialog = false;
    }
  }

  // ── Table insert ────────────────────────────────────────────────

  let showTableDialog = $state(false);
  let tableCols = $state(3);
  let tableRows = $state(2);

  function openTableDialog() {
    if (isMobile) view?.contentDOM.blur();
    tableCols = 3;
    tableRows = 2;
    showTableDialog = true;
  }

  function insertTable() {
    const cols = Number.isFinite(tableCols) ? Math.floor(tableCols) : 0;
    const rows = Number.isFinite(tableRows) ? Math.floor(tableRows) : 0;
    if (!view || cols < 1 || cols > 10 || rows < 0 || rows > 20) return;
    const { state } = view;
    const sel = state.selection.main;

    const header = '| ' + Array.from({ length: cols }, (_, i) => `Col ${i + 1}`).join(' | ') + ' |';
    const separator = '| ' + Array.from({ length: cols }, () => '---').join(' | ') + ' |';
    const emptyRow = '| ' + Array.from({ length: cols }, () => '   ').join(' | ') + ' |';
    const bodyRows = rows > 0 ? '\n' + Array.from({ length: rows }, () => emptyRow).join('\n') : '';

    const insert = header + '\n' + separator + bodyRows + '\n';

    // Place cursor at first header cell content ("Col 1")
    const cursorPos = sel.from + 2;

    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: cursorPos, head: cursorPos + `Col 1`.length }
    });
    view.focus();
    showTableDialog = false;
  }

  function handleTableDialogKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter') {
      e.preventDefault();
      insertTable();
    } else if (e.key === 'Escape') {
      showTableDialog = false;
    }
  }

  // ── Editor init ─────────────────────────────────────────────────

  onMount(() => {
    const customKeymap = keymap.of([
      { key: 'Mod-b', run: () => wrapSelection('**') },
      { key: 'Mod-i', run: () => wrapSelection('_') },
      { key: 'Mod-k', run: () => insertLink() },
      {
        key: 'Mod-Shift-k',
        run: () => {
          onnotelinkrequest?.();
          return true;
        }
      },
      // List-aware Tab / Shift-Tab - must precede `indentWithTab`. Returns
      // false outside list contexts so the default indent commands handle
      // plain text, continuation lines, and multi-line selections.
      { key: 'Tab', run: listIndent, shift: listOutdent },
      ...defaultKeymap,
      ...historyKeymap,
      indentWithTab
    ]);

    const state = EditorState.create({
      doc: content,
      extensions: [
        historyExtension(historyCompartment),
        getMarkdownExtension(),
        syntaxHighlighting(defaultHighlightStyle),
        EditorView.lineWrapping,
        // Per-line direction from the content (`dir="auto"`), independent of
        // the UI locale: Arabic/Hebrew lines render RTL in any UI language.
        bidiLines(),
        directionMarkAtomicRanges,
        // Cursor and selection drawn by the editor where the pointer is fine,
        // so the cursor shows on the right side of a number or Latin word in
        // an Arabic line (#539). Touch screens keep the native ones.
        ownSelection(),
        // A click whose caret reflows Live Preview stays a click when the
        // pointer wobbles while the button is down (no accidental selection).
        stillClick(),
        // Desktop shell: own layer for the content, or WKWebView leaves stale
        // paint behind after Live Preview reveals markers.
        __REBORN_DESKTOP__ ? desktopRepaintLayer : [],
        // App WKWebViews (Mac, iOS): the click that focuses the editor must not
        // throw the view to the top of the note. Empty in browsers.
        focusKeepScroll(),
        // Keep every scroll-into-view (heading-anchor clicks, outline jumps, the
        // caret while typing near the top) clear of the sticky formatting toolbar
        // that overlays the scroll container in the mobile + single-pane layouts.
        // CM6 grows the scroll target by this top margin; measured live so it
        // tracks the toolbar's wrapped height, and 0 where it doesn't overlap.
        EditorView.scrollMargins.of(() => {
          const top = stickyToolbarInset();
          return top ? { top } : null;
        }),
        customKeymap,
        themeCompartment.of(isDark() ? oneDark : []),
        readonlyCompartment.of(EditorState.readOnly.of(readonly || locked)),
        placeholderCompartment.of(placeholderExt(placeholder)),
        autocompleteCompartment.of(noteLinkAutocomplete(() => availableNotes, currentNoteId)),
        livePreviewCompartment.of(
          $effectiveEditorMode === 'live' && !splitView
            ? createLivePreviewExtension(livePreviewOptions(imageLoadMode))
            : []
        ),
        noteLinkDecoration,
        // Collapsible sections under headings (#582). Editor state only:
        // nothing is written to the note.
        headingFold({
          labels: () => ({
            fold: $t('editor.fold_section'),
            unfold: $t('editor.unfold_section')
          }),
          onFoldedChange: (anyFolded) => (hasFoldedSections = anyFolded),
          onFoldedLinesChange: publishFoldedLines
        }),
        // Highest precedence so the search mark becomes the INNERMOST span (CM6
        // nests higher-precedence decorations deeper) and its background paints
        // ON TOP of Live Preview's own inline marks - e.g. `cm-lp-code`, whose
        // grey background would otherwise occlude the highlight on a match that
        // lands inside inline code.
        Prec.highest(noteSearchExtension),
        stripBulletAnchorListener,
        EditorView.domEventHandlers({
          click(e) {
            const target = e.target as HTMLElement | null;

            // Copy-link-to-heading button (Live Preview heading hover affordance).
            // The widget DOM is inert; the link is built here where the note id,
            // clipboard helper and toast store are in scope.
            const headBtn = target?.closest('.cm-lp-head-anchor') as HTMLElement | null;
            if (headBtn) {
              e.preventDefault();
              const slug = headBtn.dataset.headingSlug ?? '';
              if (slug) void copyHeadingLink(slug, headBtn.dataset.headingText ?? '');
              return;
            }

            const noteEl = target?.closest('[data-note-link="true"]') as HTMLElement | null;
            if (noteEl) {
              const noteId = noteEl.dataset.noteId;
              if (noteId) {
                e.preventDefault();
                onnotelinkclick?.(noteId, noteEl.dataset.noteAnchor || undefined);
              }
            }
          },
          paste(e, cmView) {
            const files = e.clipboardData?.files;
            if (files && files.length > 0) {
              for (const file of Array.from(files)) {
                if (file.type.startsWith('image/')) {
                  e.preventDefault();
                  toastStore.warning($t('editor.image_paste_blocked'));
                  return;
                }
              }
            }
            const text = e.clipboardData?.getData('text/plain') ?? '';
            if (/!\[[^\]]*\]\(data:/i.test(text)) {
              e.preventDefault();
              toastStore.warning($t('editor.image_base64_blocked'));
              return;
            }

            // A heading link copied from THIS note pastes back as the bare in-note
            // `[label](#slug)` form (matches the TOC's intra-note links + is
            // portable to standalone markdown). Links to OTHER notes are left as
            // the full `note:UUID#slug`. Only rewrites when something changes, so
            // ordinary pastes fall through to CM6's default handling.
            const id = currentNoteId;
            if (id) {
              const simplified = simplifySelfNoteLinks(text, id);
              if (simplified !== text) {
                e.preventDefault();
                const sel = cmView.state.selection.main;
                cmView.dispatch({
                  changes: { from: sel.from, to: sel.to, insert: simplified },
                  selection: { anchor: sel.from + simplified.length },
                  userEvent: 'input.paste'
                });
              }
            }
          },
          drop(e) {
            const files = e.dataTransfer?.files;
            if (files && files.length > 0) {
              for (const file of Array.from(files)) {
                if (file.type.startsWith('image/')) {
                  e.preventDefault();
                  toastStore.warning($t('editor.image_drop_blocked'));
                  return;
                }
              }
            }
          }
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !isExternalUpdate) {
            const doc = update.state.doc.toString();
            onchange?.(doc);
          }
        })
      ]
    });

    view = new EditorView({ state, parent: editorContainer });
    historyNoteId = currentNoteId;
    onviewinit?.(view);

    // Force the markdown parser to fully parse the initial doc before the
    // view plugin reads `syntaxTree(state)`. Without this, on a freshly-
    // mounted editor with `editorMode === 'live'` and content that contains
    // fenced code, the first paint sees a partial tree → no FencedCode
    // nodes → no widget → user sees raw markdown until the next click. The
    // 50ms budget is generous; for normal notes the parser finishes in <1ms.
    ensureSyntaxTree(view.state, view.state.doc.length, 50);
    view.dispatch({ effects: rebuildLivePreview.of(null) });

    // Larger notes can hit the 50ms budget above with a partial parse tree,
    // leaving some FencedCode blocks as raw markdown until the next user
    // transaction. Schedule a follow-up rebuild during idle time with a
    // generous 500ms parse budget to finish the tree off-thread of paint.
    const runIdleRebuild = () => {
      if (!view) return;
      ensureSyntaxTree(view.state, view.state.doc.length, 500);
      view.dispatch({ effects: rebuildLivePreview.of(null) });
    };
    const hasIdleCallback = typeof requestIdleCallback === 'function';
    const idleId: number = hasIdleCallback
      ? requestIdleCallback(runIdleRebuild, { timeout: 1000 })
      : (setTimeout(runIdleRebuild, 250) as unknown as number);

    // Allow CodeBlockWidget to force a live-preview rebuild after a lazy
    // language chunk finishes loading (so plaintext placeholder is replaced
    // by the highlighted version on the next frame).
    const unregisterCodeBlock = registerCodeBlockView(view, (v) => {
      v.dispatch({ effects: rebuildLivePreview.of(null) });
    });

    // Expose the CM6 scroller element for parent scroll-sync
    const scroller = editorContainer.querySelector('.cm-scroller') as HTMLElement | null;
    if (scroller) onscrollerinit?.(scroller);

    // Sync dark mode with HTML class changes
    const observer = new MutationObserver(() => {
      view?.dispatch({
        effects: themeCompartment.reconfigure(isDark() ? oneDark : [])
      });
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });

    // When the soft keyboard opens (visualViewport shrinks significantly),
    // pull the caret into the visible area. Both layouts size their scroll
    // container to vv.height (mobile root in +page.svelte / SidebarProvider
    // on desktop), so this dispatch nudges the scroll so the line under the
    // caret lands comfortably above the keyboard. Threshold of 100px filters
    // out incidental resizes (browser chrome show/hide, address bar) - only
    // a soft keyboard moves vv.height by more than that. Only fires when the
    // editor has focus, so split view's unfocused pane doesn't scroll.
    let prevVvHeight = window.visualViewport?.height ?? 0;
    const handleVvResize = () => {
      if (!view) return;
      const vv = window.visualViewport;
      if (!vv) return;
      const next = vv.height;
      const shrankByKeyboard = prevVvHeight - next > 100;
      prevVvHeight = next;
      if (!shrankByKeyboard) return;
      if (!view.hasFocus) return;
      view.dispatch({
        effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'center' })
      });
    };
    window.visualViewport?.addEventListener('resize', handleVvResize);

    return () => {
      if (hasIdleCallback && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId);
      else clearTimeout(idleId);
      observer.disconnect();
      unregisterCodeBlock();
      window.visualViewport?.removeEventListener('resize', handleVvResize);
    };
  });

  // Sync content prop → editor when changed externally (without triggering
  // onchange, and outside the undo history). Opening another note also empties
  // the history, so Cmd+Z cannot bring the previous note's text into this one.
  $effect(() => {
    if (!view) return;
    const noteId = currentNoteId;
    const change = externalContentChange(view.state, content);
    if (change) {
      isExternalUpdate = true;
      view.dispatch(change);
      isExternalUpdate = false;
    }
    if (noteId !== historyNoteId) {
      historyNoteId = noteId;
      for (const spec of clearHistory(historyCompartment)) view.dispatch(spec);
    }
  });

  // Follow folds made outside this editor: a click in the preview pane of split
  // view, or what the previous view mode left folded (this also restores them
  // on mount - every view mode mounts its own editor). Depends on the store
  // only; a fold made here comes back as the list the editor already has, and
  // `syncHeadingFolds` then finds nothing to do.
  $effect(() => {
    const slugs = foldedSlugsFor($headingFolds, currentNoteId);
    untrack(() => applyFoldedSlugs(slugs));
  });

  // Sync readonly prop
  $effect(() => {
    view?.dispatch({
      effects: readonlyCompartment.reconfigure(EditorState.readOnly.of(readonly || locked))
    });
  });

  // Sync placeholder prop - periodic notes set placeholder kind-aware after the
  // async loadNote() resolves their folderId, so the prop changes after mount.
  $effect(() => {
    const next = placeholder;
    view?.dispatch({
      effects: placeholderCompartment.reconfigure(placeholderExt(next))
    });
  });

  // Sync autocomplete notes list
  $effect(() => {
    // Access reactive props to track them
    const notes = availableNotes;
    const noteId = currentNoteId;
    view?.dispatch({
      effects: autocompleteCompartment.reconfigure(noteLinkAutocomplete(() => notes, noteId))
    });
  });

  // Sync editor mode (markdown ↔ live preview) AND image-loading preference.
  // Both `$effectiveEditorMode` and `imageLoadMode` are read into local consts
  // before the dispatch - explicit reads with side-effecting bindings can't be
  // optimised out, guaranteeing Svelte tracks them as deps. Toggling either
  // setting (or the per-note mode override) reconfigures the compartment and
  // `ImageWidget` re-renders without a remount. In split view the right pane
  // already renders the preview, so the editor pane always shows raw Markdown
  // regardless of editor mode.
  $effect(() => {
    const mode = $effectiveEditorMode;
    const currentImageMode = imageLoadMode;
    const live = mode === 'live' && !splitView;
    view?.dispatch({
      effects: livePreviewCompartment.reconfigure(
        live ? createLivePreviewExtension(livePreviewOptions(currentImageMode)) : []
      )
    });
  });

  // Split view: the formatting toolbar wraps to 1 or 2 rows depending on pane
  // width, so its height is variable. Measure it (ResizeObserver - never a
  // hardcoded constant) and report upward so the preview pane can match its
  // header height; that keeps the first line of both columns aligned. Inert
  // outside split view and when readonly (no toolbar element rendered). No
  // feedback loop: the reported height drives the *preview* header in the other
  // column, which can't change this column's width, so the toolbar never rewraps.
  $effect(() => {
    const el = toolbarEl;
    if (!splitView || !el) return;
    const report = () => ontoolbarheight?.(el.getBoundingClientRect().height);
    const ro = new ResizeObserver(report);
    ro.observe(el);
    report();
    return () => ro.disconnect();
  });

  onDestroy(() => {
    onviewdestroy?.();
    view?.destroy();
  });
</script>

<div bind:this={editorRootEl} class="flex flex-col" class:h-full={!parentScroll}>
  <!-- Toolbar -->
  {#if !readonly}
    {#snippet toolbarButtons()}
      <!-- History -->
      <button
        type="button"
        onclick={() => view && undo(view)}
        title={$t('editor.undo_shortcut')}
        class="toolbar-btn"
        aria-label={$t('editor.undo')}
      >
        <Undo2 class="h-4 w-4" />
      </button>
      <button
        type="button"
        onclick={() => view && redo(view)}
        title={$t('editor.redo_shortcut')}
        class="toolbar-btn"
        aria-label={$t('editor.redo')}
      >
        <Redo2 class="h-4 w-4" />
      </button>

      <div class="mx-1 h-5 w-px bg-border" role="separator"></div>

      <!-- Headings -->
      <button
        type="button"
        onclick={() => insertHeading(1)}
        title={$t('editor.formatting.heading1')}
        class="toolbar-btn font-bold"
        aria-label={$t('editor.formatting.heading1')}>H1</button
      >
      <button
        type="button"
        onclick={() => insertHeading(2)}
        title={$t('editor.formatting.heading2')}
        class="toolbar-btn font-bold"
        aria-label={$t('editor.formatting.heading2')}>H2</button
      >
      <button
        type="button"
        onclick={() => insertHeading(3)}
        title={$t('editor.formatting.heading3')}
        class="toolbar-btn font-bold"
        aria-label={$t('editor.formatting.heading3')}>H3</button
      >

      <div class="mx-1 h-5 w-px bg-border" role="separator"></div>

      <!-- Inline formatting -->
      <button
        type="button"
        use:keepEditorFocus
        onclick={() => wrapSelection('**')}
        title={$t('editor.formatting.bold') + ' (Ctrl+B)'}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.bold')}
      >
        <Bold class="h-4 w-4" />
      </button>
      <button
        type="button"
        use:keepEditorFocus
        onclick={() => wrapSelection('_')}
        title={$t('editor.formatting.italic') + ' (Ctrl+I)'}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.italic')}
      >
        <Italic class="h-4 w-4" />
      </button>
      <button
        type="button"
        use:keepEditorFocus
        onclick={() => wrapSelection('~~')}
        title={$t('editor.formatting.strikethrough')}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.strikethrough')}
      >
        <Strikethrough class="h-4 w-4" />
      </button>
      <button
        type="button"
        use:keepEditorFocus
        onclick={() => wrapSelection('`')}
        title={$t('editor.formatting.code')}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.code')}
      >
        <Code class="h-4 w-4" />
      </button>

      <div class="mx-1 h-5 w-px bg-border" role="separator"></div>

      <!-- Block elements -->
      <button
        type="button"
        onclick={() => prefixLine('* ')}
        title={$t('editor.formatting.bullet_list')}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.bullet_list')}
      >
        <List class="h-4 w-4" />
      </button>
      <button
        type="button"
        onclick={() => prefixLine('1. ')}
        title={$t('editor.formatting.numbered_list')}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.numbered_list')}
      >
        <ListOrdered class="h-4 w-4" />
      </button>
      <button
        type="button"
        onclick={() => prefixLine('- [ ] ')}
        title={$t('editor.formatting.task_list')}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.task_list')}
      >
        <ListChecks class="h-4 w-4" />
      </button>
      <button
        type="button"
        onclick={() => prefixLine('> ')}
        title={$t('editor.formatting.quote')}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.quote')}
      >
        <Quote class="h-4 w-4" />
      </button>
      <button
        type="button"
        onclick={insertCodeBlock}
        title={$t('editor.formatting.code_block')}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.code_block')}
      >
        <SquareCode class="h-4 w-4" />
      </button>
      <button
        type="button"
        onclick={openTableDialog}
        title={$t('editor.formatting.insert_table')}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.insert_table')}
      >
        <Table2 class="h-4 w-4" />
      </button>

      <div class="mx-1 h-5 w-px bg-border" role="separator"></div>

      <!-- Link -->
      <button
        type="button"
        onclick={insertLink}
        title={$t('editor.formatting.link') + ' (Ctrl+K)'}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.link')}
      >
        <Link class="h-4 w-4" />
      </button>

      <!-- Note Link -->
      <button
        type="button"
        onclick={() => onnotelinkrequest?.()}
        title={$t('editor.formatting.note_link') + ' (Ctrl+Shift+K)'}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.note_link')}
      >
        <FileText class="h-4 w-4" />
      </button>

      <div class="mx-1 h-5 w-px bg-border" role="separator"></div>

      <!-- Insert Image -->
      <button
        type="button"
        onclick={openImageDialog}
        title={$t('editor.formatting.insert_image')}
        class="toolbar-btn"
        aria-label={$t('editor.formatting.insert_image')}
      >
        <ImageIcon class="h-4 w-4" />
      </button>

      <div class="mx-1 h-5 w-px bg-border" role="separator"></div>

      <!-- Collapse / expand every section under a heading -->
      <button
        type="button"
        use:keepEditorFocus
        onclick={toggleAllSections}
        title={$t(hasFoldedSections ? 'editor.unfold_all' : 'editor.fold_all')}
        class="toolbar-btn"
        aria-label={$t(hasFoldedSections ? 'editor.unfold_all' : 'editor.fold_all')}
      >
        {#if hasFoldedSections}
          <ChevronsUpDown class="h-4 w-4" />
        {:else}
          <ChevronsDownUp class="h-4 w-4" />
        {/if}
      </button>

      {#if showDirectionToggle}
        <div class="mx-1 h-5 w-px bg-border" role="separator"></div>

        <!-- Text direction of the selected lines -->
        <button
          type="button"
          use:keepEditorFocus
          onclick={toggleTextDirection}
          title={$t('editor.formatting.text_direction')}
          class="toolbar-btn"
          aria-label={$t('editor.formatting.text_direction')}
        >
          <ArrowLeftRight class="h-4 w-4" />
        </button>
      {/if}
    {/snippet}

    {#if isMobile}
      <!-- Mobile: sticky toolbar at top of editor.
           Position is deterministic - independent of virtual keyboard state
           and Stage Manager edge-cases on iPad. -->
      <div bind:this={toolbarEl} class="mobile-toolbar sticky top-0 z-20 bg-background/95 backdrop-blur-sm border-b">
        <div class="flex flex-nowrap items-center gap-0.5 overflow-x-auto px-2 py-1.5">
          {@render toolbarButtons()}
        </div>
      </div>
    {:else if parentScroll && !splitView}
      <div bind:this={toolbarEl} class="sticky top-0 z-10 bg-background/95 backdrop-blur-sm px-5">
        <div class="mx-auto max-w-3xl">
          <div class="flex flex-wrap items-center gap-0.5 py-1.5">
            {@render toolbarButtons()}
          </div>
        </div>
      </div>
    {:else if parentScroll && splitView}
      <!-- Split: sticky toolbar, full-width (no max-w centering) -->
      <div class="sticky -top-px z-10 bg-background/95 backdrop-blur-sm border-t border-b">
        <div class="flex flex-nowrap items-center gap-0.5 overflow-x-auto px-2 py-1.5">
          {@render toolbarButtons()}
        </div>
      </div>
    {:else}
      <div bind:this={toolbarEl} class="flex flex-wrap items-center gap-0.5 border-b bg-background px-2 py-1.5">
        {@render toolbarButtons()}
      </div>
    {/if}
  {/if}

  <!-- Image insert dialog (portaled via shadcn Dialog) -->
  <Dialog.Root bind:open={showImageDialog}>
    <Dialog.Content class="max-w-sm gap-0 p-0" onkeydown={handleImageDialogKeydown}>
      <Dialog.Header class="border-b px-4 py-3">
        <Dialog.Title class="text-sm font-medium">{$t('editor.formatting.insert_image')}</Dialog.Title>
      </Dialog.Header>
      <div class="space-y-3 px-4 py-4">
        <div>
          <label class="block text-[0.8125rem] font-medium text-foreground mb-1" for="image-url-input">{$t('editor.image_url')}</label>
          <input
            id="image-url-input"
            type="url"
            bind:value={imageUrl}
            placeholder="https://example.com/photo.jpg"
            class="w-full rounded-md border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
            class:border-destructive={isBase64Url}
          />
          {#if isBase64Url}
            <p class="mt-1 text-xs text-destructive">{$t('editor.image_base64_blocked')}</p>
          {/if}
        </div>
        <div>
          <label class="block text-[0.8125rem] font-medium text-foreground mb-1" for="image-alt-input">{$t('editor.image_alt')}</label>
          <input
            id="image-alt-input"
            type="text"
            bind:value={imageAlt}
            placeholder={$t('editor.image_alt')}
            class="w-full rounded-md border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
          />
        </div>
        <div class="flex justify-end gap-2 pt-1">
          <button
            type="button"
            class="rounded-md bg-muted px-3 py-1.5 text-[0.8125rem] text-muted-foreground"
            onclick={() => (showImageDialog = false)}
          >
            {$t('editor.image_cancel')}
          </button>
          <button
            type="button"
            class="rounded-md bg-primary px-3 py-1.5 text-[0.8125rem] text-primary-foreground disabled:opacity-50 disabled:cursor-not-allowed"
            onclick={insertImage}
            disabled={!imageUrl.trim() || isBase64Url}
          >
            {$t('editor.image_insert')}
          </button>
        </div>
      </div>
    </Dialog.Content>
  </Dialog.Root>

  <!-- Table insert dialog (portaled via shadcn Dialog) -->
  <Dialog.Root bind:open={showTableDialog}>
    <Dialog.Content class="max-w-sm gap-0 p-0" onkeydown={handleTableDialogKeydown}>
      <Dialog.Header class="border-b px-4 py-3">
        <Dialog.Title class="text-sm font-medium">{$t('editor.formatting.insert_table')}</Dialog.Title>
      </Dialog.Header>
      <div class="space-y-3 px-4 py-4">
        <div>
          <label class="block text-[0.8125rem] font-medium text-foreground mb-1" for="table-cols-input">{$t('editor.table_columns')}</label>
          <input
            id="table-cols-input"
            type="number"
            min="1"
            max="10"
            bind:value={tableCols}
            class="w-full rounded-md border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
          />
        </div>
        <div>
          <label class="block text-[0.8125rem] font-medium text-foreground mb-1" for="table-rows-input">{$t('editor.table_rows')}</label>
          <input
            id="table-rows-input"
            type="number"
            min="0"
            max="20"
            bind:value={tableRows}
            class="w-full rounded-md border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary focus:ring-2 focus:ring-primary/25"
          />
        </div>
        <div class="flex justify-end gap-2 pt-1">
          <button
            type="button"
            class="rounded-md bg-muted px-3 py-1.5 text-[0.8125rem] text-muted-foreground"
            onclick={() => (showTableDialog = false)}
          >
            {$t('editor.table_cancel')}
          </button>
          <button
            type="button"
            class="rounded-md bg-primary px-3 py-1.5 text-[0.8125rem] text-primary-foreground disabled:opacity-50 disabled:cursor-not-allowed"
            onclick={insertTable}
            disabled={!tableCols || tableCols < 1 || tableCols > 10}
          >
            {$t('editor.table_insert')}
          </button>
        </div>
      </div>
    </Dialog.Content>
  </Dialog.Root>

  <!-- CodeMirror mount point -->
  <div
    bind:this={editorContainer}
    class="cm-host {parentScroll ? '' : 'min-h-0 flex-1 overflow-auto'}"
    class:cm-parent-scroll={parentScroll}
    aria-label={$t('editor.note_editor')}
  ></div>
</div>

<style>
  :global(.cm-host .cm-editor) {
    height: 100%;
    font-size: inherit;
    line-height: inherit;
  }

  :global(.cm-host.cm-parent-scroll .cm-editor) {
    height: auto;
  }

  :global(.cm-host.cm-parent-scroll .cm-scroller) {
    overflow: visible !important;
  }

  :global(.cm-host .cm-scroller) {
    padding: 1.25rem 1rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }

  :global(.cm-host .cm-content) {
    width: 100%;
    max-width: 48rem; /* max-w-3xl */
    margin: 0 auto;
    /* 16px - prevents iOS auto-zoom on focus. --rn-note-scale (note text size,
       this device) only ever enlarges it, so the 16px floor holds. */
    font-size: calc(1rem * var(--rn-note-scale, 1));
    /* --rn-note-leading: line spacing of this device times what the note font
       asks for (issue #546), 1 by default. Both editor modes use it, so the
       text keeps its place when the mode is switched. */
    line-height: calc(1.7 * var(--rn-note-leading, 1));
    box-sizing: border-box;
    /* Belt-and-braces: even if some descendant widget tries to push intrinsic
       min-content (a wide <pre>/<table>), this lets `.cm-content` shrink to
       its parent rather than overflow the viewport. The widgets themselves
       carry their own scroll containers (`.cm-lp-codeblock-wrap`,
       `.cm-lp-table-wrap`). */
    min-width: 0;
  }

  @media (min-width: 768px) {
    :global(.cm-host .cm-scroller) {
      padding: 1.5rem 1.25rem;
    }
    :global(.cm-host .cm-content) {
      font-size: calc(0.875rem * var(--rn-note-scale, 1)); /* 14px on desktop */
    }
  }

  :global(.cm-host .cm-editor.cm-focused) {
    outline: none;
  }

  /* Force app background in dark mode (oneDark uses its own #282c34) */
  :global(.dark .cm-host .cm-editor) {
    background-color: var(--background);
  }
  :global(.dark .cm-host .cm-editor .cm-gutters) {
    background-color: var(--background);
    border-inline-end: none;
  }

  /* Light mode */
  :global(.cm-host .cm-editor:not(.cm-dark-theme) .cm-content) {
    caret-color: currentColor;
  }

  /* Collapsible sections (editor/heading-fold.ts, #582): the chevron at the end
     of a heading line and the "…" mark that stands for the hidden text. Sizes
     in rem, so a large heading does not blow the button up. */
  :global(.cm-host .cm-hfold-toggle) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    vertical-align: middle;
    width: 1.5rem;
    height: 1.5rem;
    margin-inline-start: 0.25rem;
    padding: 0;
    border: 0;
    border-radius: 0.375rem;
    background: transparent;
    color: var(--muted-foreground);
    cursor: pointer;
    /* Touch screens have no hover: the chevron is always there, faint. */
    opacity: 0.55;
    transition: opacity 0.15s ease;
  }
  :global(.cm-host .cm-hfold-toggle svg) {
    transition: transform 0.15s ease;
  }
  :global(.cm-host .cm-hfold-toggle.cm-hfold-folded svg) {
    transform: rotate(-90deg);
  }
  :global(.cm-host .cm-hfold-toggle.cm-hfold-folded.cm-hfold-rtl svg) {
    transform: rotate(90deg);
  }
  @media (hover: hover) and (pointer: fine) {
    /* With a mouse: shown on the hovered heading, on the one the caret is in
       and on every folded one, so the page stays calm while reading. */
    :global(.cm-host .cm-hfold-toggle) {
      opacity: 0;
    }
    :global(.cm-host .cm-hfold-line:hover .cm-hfold-toggle),
    :global(.cm-host .cm-hfold-active .cm-hfold-toggle),
    :global(.cm-host .cm-hfold-toggle.cm-hfold-folded) {
      opacity: 0.55;
    }
  }
  :global(.cm-host .cm-hfold-toggle.cm-hfold-folded) {
    opacity: 0.8;
  }
  :global(.cm-host .cm-hfold-toggle:hover),
  :global(.cm-host .cm-hfold-toggle:focus-visible) {
    opacity: 1;
    color: var(--foreground);
    background: var(--accent);
  }
  :global(.cm-host .cm-hfold-placeholder) {
    display: inline-block;
    vertical-align: middle;
    margin-inline-start: 0.25rem;
    padding: 0 0.4rem;
    border-radius: 0.375rem;
    background: var(--muted);
    color: var(--muted-foreground);
    font-size: 0.875rem;
    font-weight: 400;
    line-height: 1.25rem;
    cursor: pointer;
    user-select: none;
  }
  :global(.cm-host .cm-hfold-placeholder:hover) {
    color: var(--foreground);
  }

  /* The controls at the end of a heading line (the copy-link button of Live
     Preview, the fold chevron, the "…" mark of a folded section) must not wrap
     to a line of their own: with a mouse they are hidden until hover, so that
     left an empty line under a heading that filled its line, and a lone
     chevron on touch.

     They cannot be glued to the last word as in the rendered preview
     (`.md-head-tail` in MarkdownPreview.svelte): CodeMirror puts a zero-width
     `img.cm-widgetBuffer` in front of the first widget, the browser may break
     the line before it, and a mark on the last word does not wrap the widgets.
     So each control takes no room in the line (a negative end margin as wide
     as the control and its start margin), which means it never needs a line
     of its own, and the line keeps that room free at its end. The heading
     text wraps a little earlier instead: its last word goes down where the
     buttons used to go down alone.

     Widths: copy link 0.5rem + 1.5rem = 2rem, chevron 0.25rem + 1.5rem =
     1.75rem, "…" mark 0.25rem + 1.75rem = 2rem. A control that follows
     another one starts after it (the start margins below). All in rem: an
     `em` would mean something else on the mark, which has its own font
     size. `~` and not `+`: CodeMirror puts another buffer between the
     chevron and the mark. Either order of copy link and chevron works.

     Measured on the CodeMirror playground with line wrapping and
     `drawSelection`, over widths 200-620 px and headings in Latin and Arabic
     script: no control on a line of its own, none outside the line, none on
     top of another, and the caret at the end of the heading where it was.

     Without `:has()` the line cannot tell what it holds, so nothing here
     applies and the controls wrap as before. */
  @supports selector(:has(*)) {
    :global(.cm-host .cm-line .cm-lp-head-anchor) {
      margin-inline-end: -2rem;
    }
    :global(.cm-host .cm-line .cm-hfold-toggle) {
      margin-inline-end: -1.75rem;
    }
    :global(.cm-host .cm-line .cm-lp-head-anchor ~ .cm-hfold-toggle),
    :global(.cm-host .cm-line .cm-hfold-toggle ~ .cm-lp-head-anchor) {
      margin-inline-start: 2.25rem;
      margin-inline-end: -3.75rem;
    }
    /* A fixed box, so the line knows how much room the mark needs. */
    :global(.cm-host .cm-line .cm-hfold-placeholder) {
      box-sizing: border-box;
      width: 1.75rem;
      padding: 0;
      text-align: center;
      margin-inline-start: 2rem;
      margin-inline-end: -3.75rem;
    }
    :global(.cm-host .cm-line .cm-lp-head-anchor ~ .cm-hfold-placeholder) {
      margin-inline-start: 4rem;
      margin-inline-end: -5.75rem;
    }

    /* Room at the end of the line for what it holds. 2px is the end padding
       CodeMirror gives every line. */
    :global(.cm-host .cm-line.cm-hfold-line) {
      padding-inline-end: calc(2px + 1.75rem);
    }
    :global(.cm-host .cm-line:has(.cm-lp-head-anchor)) {
      padding-inline-end: calc(2px + 2rem);
    }
    :global(.cm-host .cm-line.cm-hfold-line:has(.cm-lp-head-anchor)),
    :global(.cm-host .cm-line.cm-hfold-line:has(.cm-hfold-folded)) {
      padding-inline-end: calc(2px + 3.75rem);
    }
    :global(.cm-host .cm-line.cm-hfold-line:has(.cm-hfold-folded):has(.cm-lp-head-anchor)) {
      padding-inline-end: calc(2px + 5.75rem);
    }
  }

  /* Live Preview - code block token colors in dark mode.
     Light-mode palette ships in editor/live-preview/theme.ts; CM6 themes
     can't reach .dark on <html>, so dark overrides go here. */
  :global(.dark .cm-host .cm-lp-codeblock .tok-keyword),
  :global(.dark .cm-host .cm-lp-codeblock .tok-controlKeyword),
  :global(.dark .cm-host .cm-lp-codeblock .tok-moduleKeyword),
  :global(.dark .cm-host .cm-lp-codeblock .tok-operatorKeyword),
  :global(.dark .cm-host .cm-lp-codeblock .tok-definitionKeyword) {
    color: #c792ea;
  }
  :global(.dark .cm-host .cm-lp-codeblock .tok-atom),
  :global(.dark .cm-host .cm-lp-codeblock .tok-bool),
  :global(.dark .cm-host .cm-lp-codeblock .tok-number) {
    color: #f78c6c;
  }
  :global(.dark .cm-host .cm-lp-codeblock .tok-string),
  :global(.dark .cm-host .cm-lp-codeblock .tok-special.tok-string),
  :global(.dark .cm-host .cm-lp-codeblock .tok-regexp),
  :global(.dark .cm-host .cm-lp-codeblock .tok-escape) {
    color: #c3e88d;
  }
  :global(.dark .cm-host .cm-lp-codeblock .tok-comment),
  :global(.dark .cm-host .cm-lp-codeblock .tok-lineComment),
  :global(.dark .cm-host .cm-lp-codeblock .tok-blockComment) {
    color: #7c8a99;
  }
  :global(.dark .cm-host .cm-lp-codeblock .tok-variableName),
  :global(.dark .cm-host .cm-lp-codeblock .tok-propertyName),
  :global(.dark .cm-host .cm-lp-codeblock .tok-attributeName) {
    color: #82aaff;
  }
  :global(.dark .cm-host .cm-lp-codeblock .tok-typeName),
  :global(.dark .cm-host .cm-lp-codeblock .tok-className),
  :global(.dark .cm-host .cm-lp-codeblock .tok-namespace),
  :global(.dark .cm-host .cm-lp-codeblock .tok-macroName) {
    color: #7fdbca;
  }
  :global(.dark .cm-host .cm-lp-codeblock .tok-tagName),
  :global(.dark .cm-host .cm-lp-codeblock .tok-labelName) {
    color: #f07178;
  }

  /* Note link decoration */
  :global(.cm-host .cm-note-link) {
    color: var(--primary);
    text-decoration: underline dashed;
    text-underline-offset: 3px;
    border-radius: 2px;
  }

  /* In-note search (find) highlights - driven by editor/note-search.ts. Colors
     share the --rn-find-* vars defined globally on the note page so the editor
     and the rendered preview's ::highlight() styles stay in sync. */
  :global(.cm-host .cm-note-search-match) {
    background-color: var(--rn-find-bg, rgba(250, 204, 21, 0.4));
    border-radius: 2px;
  }
  :global(.cm-host .cm-note-search-match-active) {
    background-color: var(--rn-find-active-bg, #f59e0b);
    color: var(--rn-find-active-fg, #1c1917);
  }

  .toolbar-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.75rem;
    height: 1.75rem;
    padding: 0 0.25rem;
    border-radius: 0.25rem;
    font-size: 0.75rem;
    color: var(--muted-foreground);
    transition:
      background-color 0.15s,
      color 0.15s;
  }

  .toolbar-btn:hover {
    background-color: var(--accent);
    color: var(--accent-foreground);
  }

  /* ── Mobile toolbar (sticky at top of editor) ────────────── */
  .mobile-toolbar .toolbar-btn {
    flex-shrink: 0;
    min-width: 2.5rem;
    height: 2.5rem;
    padding: 0 0.375rem;
  }

  /* Enlarge icons inside mobile toolbar for better touch targets */
  .mobile-toolbar .toolbar-btn :global(svg) {
    width: 1.25rem;
    height: 1.25rem;
  }

  /* Hide separators inside the mobile toolbar to save horizontal space */
  .mobile-toolbar [role='separator'] {
    display: none;
  }
</style>
