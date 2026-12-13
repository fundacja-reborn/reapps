<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { Marked, type Tokens, type RendererObject } from 'marked';

  import { locale, t } from '$lib/stores/i18n.store';
  import type { ImageLoadMode } from '@reborn/storage';
  import {
    highlightCodeToHtml,
    isCodeLanguageLoaded,
    triggerLanguageLoad,
    CODE_COPY_ICON,
    copyCodeFromButton,
    HEADING_LINK_ICON
  } from '$lib/editor/live-preview';
  import { annotateTopLevelLines } from '$lib/utils/source-line';
  import {
    createMarkdownListRenderers,
    createMarkdownImageRenderer
  } from '$lib/utils/markdown-to-html';
  import { NOTE_LINK_RE, sanitizePreviewFragment } from '$lib/utils/preview-sanitize';
  import { newTabLinkUrl } from '$lib/utils/preview-link';
  import { scrollToHeading } from '$lib/utils/heading-scroll';
  import { hasToc, tocInnerMarkdown, toEditableTocBlock } from '$lib/utils/toc';
  import { markExtraBlankLines } from '$lib/utils/blank-lines';
  import {
    addHeadingFoldControls,
    appendHeadingFolds,
    applyHeadingFolds,
    foldsHiding,
    FOLD_CONTROL_SELECTOR,
    FOLD_REVEAL_EVENT,
    headingTail
  } from '$lib/utils/preview-heading-fold';
  import {
    mayHaveExternalImages,
    PREVIEW_RENDER_REQUEST_EVENT,
    yieldToMain,
    type PreviewRenderRequest,
    type PreviewUnit
  } from '$lib/utils/preview-blocks';
  import { PreviewRenderer, type PreviewSlice } from '$lib/utils/preview-renderer';
  import { lexNote } from '$lib/utils/window-lexer';
  import { selectAllScope } from '$lib/utils/select-all-scope';

  /** Stable "nothing folded" default, so the fold effect does not re-run on it. */
  const NO_FOLDS: readonly string[] = [];

  /**
   * With `deferUpdates`, an edit of a note longer than this is shown after a
   * pause in typing ({@link DEFER_MS}) instead of at every key: the preview
   * reads the whole note again for each update.
   */
  const DEFER_MIN_LENGTH = 20_000;
  const DEFER_MS = 250;
  /** Rendering for longer than this says so under the note. */
  const SLOW_RENDER_MS = 300;
  /**
   * Another note at least this long says "Opening the note…" where its text
   * will be, and the browser paints that before the note is read and its
   * first blocks are rendered. That work is one piece nothing can interrupt:
   * about 100 ms for 400 KB on a Mac and 340 ms on an iPad Pro 2018 (7.3 s
   * there before the lexer went through windows, window-lexer.ts), and until
   * 2026-12-13 the place of the text stayed empty for all of it. The price is
   * one frame (16 ms) before the first blocks of such a note.
   */
  const OPENING_STATUS_MIN_LENGTH = 100_000;

  // Toolbar icons for the owner's in-note table of contents (refresh + remove).
  // Static, self-contained Lucide-style SVGs (16px, `stroke="currentColor"` so
  // they follow the button colour) - same approach as CODE_COPY_ICON, never user
  // input, so DOMPurify's svg profile passes them through unchanged.
  const TOC_REFRESH_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>';
  const TOC_REMOVE_ICON =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>';

  let {
    content = '',
    class: className = '',
    // eslint-disable-next-line no-useless-assignment -- $bindable prop default (set by parent via bind:), not dead
    scrollEl = $bindable<HTMLElement | null>(null),
    // eslint-disable-next-line no-useless-assignment -- $bindable prop default (set by parent via bind:), not dead
    contentEl = $bindable<HTMLElement | null>(null),
    imageLoadMode = 'ask' as ImageLoadMode,
    sharedContent = false,
    preserveBlankLines = true,
    loadAllImagesHint,
    settingsLinkLabel,
    settingsLinkHref,
    onNoteLink,
    onTaskToggle,
    onTocRefresh,
    onTocDelete,
    tocStale = false,
    onrender,
    onHeadingLinkCopy,
    headingLinkLabel,
    foldedHeadings = NO_FOLDS,
    onHeadingFoldsChange,
    selectAllTarget = false,
    deferUpdates = false
  }: {
    content: string;
    class?: string;
    scrollEl?: HTMLElement | null;
    /**
     * The element that holds the rendered note and the `data-source-line`
     * markers - the note only, without the "Load all images" bar or the
     * rendering note under it (search, headings and scroll-sync read it). It
     * sits inside `scrollEl` when this component owns its scroll (split
     * view); the parent scrolls otherwise (single-pane).
     */
    contentEl?: HTMLElement | null;
    imageLoadMode?: ImageLoadMode;
    /**
     * The content is someone else's - the shared note view. Its `style`
     * attributes are dropped too; the owner's own notes keep them (coloured
     * text). Style elements never render anywhere (preview-sanitize.ts).
     */
    sharedContent?: boolean;
    /**
     * Keep extra blank lines between blocks as empty lines (issue #549) instead
     * of collapsing them the way plain Markdown does. On by default - which is
     * also what a shared note's reader and the share previews get, since they
     * leave it unset; the owner's preview passes the synced setting.
     */
    preserveBlankLines?: boolean;
    /**
     * Optional plain-text caption rendered next to the "Load all images"
     * button. Used by the shared-snapshot viewer to explain to non-technical
     * recipients why external images don't load automatically, and by the
     * owner-side preview to point at the appearance setting that controls
     * the default behaviour.
     */
    loadAllImagesHint?: string;
    /**
     * Optional CTA appended to `loadAllImagesHint` as an inline anchor.
     * Used by the owner-side preview to deep-link into the image-loading
     * preference in /settings/appearance. Both label and href must be set
     * for the link to render. Snapshot viewer leaves these unset.
     */
    settingsLinkLabel?: string;
    settingsLinkHref?: string;
    /**
     * Called when the user clicks a `note:UUID` link. `anchor` is the optional
     * `#heading-slug` (without the `#`) when the link targets a heading
     * (`note:UUID#slug`); the owner navigates to the note and scrolls to it.
     */
    onNoteLink?: (noteId: string, anchor?: string) => void;
    /**
     * Called when the user clicks a checkbox in a GFM task list. The owner
     * is responsible for toggling the matching `[ ]` / `[x]` in the
     * markdown source - this component only emits the click, since the
     * source string lives upstream (note store / editor doc).
     *
     * `taskIndex` is the zero-based ordinal of the task in render order
     * (mirrored on the editor side by counting `[ ]`/`[x]` markers in the
     * doc), `checked` is the new desired state.
     */
    onTaskToggle?: (taskIndex: number, checked: boolean) => void;
    /**
     * Owner-only table-of-contents toolbar. When `onTocRefresh` is provided AND
     * the note holds a managed TOC block, the block is rendered as a single
     * `<nav class="note-toc">` carrying a refresh + remove toolbar (mirrors the
     * code-block copy button). Both callbacks mutate the markdown source upstream
     * (like {@link onTaskToggle}). Read-only viewers (shared snapshot, history)
     * leave these unset, so the markers there are just stripped to a plain
     * bold-title + list with no controls.
     */
    onTocRefresh?: () => void;
    onTocDelete?: () => void;
    /** Drives the "out of date" styling on the refresh button (headings drifted). */
    tocStale?: boolean;
    /**
     * Fired after the rendered HTML is committed to the DOM (and
     * `data-source-line` attrs are stamped). The parent uses this to
     * rebuild line-anchor caches in the scroll-sync.
     */
    onrender?: () => void;
    /**
     * Owner-editable preview only. When provided, each rendered heading gets a
     * hover-revealed "copy link to heading" button; the click reports the
     * heading's slug + text so the owner builds + copies the internal link (it
     * holds the note id, clipboard helper and toast). Read-only viewers (shared
     * snapshot, history) leave it unset, so no button is injected there.
     */
    onHeadingLinkCopy?: (slug: string, text: string) => void;
    /** aria-label / tooltip for the per-heading copy-link button. */
    headingLinkLabel?: string;
    /**
     * Collapsible sections (#582): slugs (heading ids) of the folded ones. The
     * owner holds the list, so the editor and the preview fold together.
     */
    foldedHeadings?: readonly string[];
    /**
     * Owner's note view only. When provided, every heading with something under
     * it gets a chevron that folds its section, and this is called with the new
     * list after a click or when a jump into a folded section opens it. Other
     * viewers (shared snapshot, history) leave it unset: no chevrons there.
     */
    onHeadingFoldsChange?: (slugs: string[]) => void;
    /**
     * "Select all" stays inside every preview the user has pressed in (issue
     * #603). Set this on the preview the screen is about (the open note), and
     * Ctrl/Cmd+A outside a text field selects it without that press first.
     */
    selectAllTarget?: boolean;
    /**
     * The note is being typed next to the preview (split view): updates of a
     * long note wait for a pause in typing (see {@link DEFER_MIN_LENGTH}).
     */
    deferUpdates?: boolean;
  } = $props();

  let containerEl: HTMLElement;
  // The rendered note. Its blocks are added and replaced by the renderer
  // (preview-renderer.ts), never by Svelte: a long note is rendered in pieces
  // and the blocks that did not change stay as they are.
  let bodyEl: HTMLElement;
  let previewRenderer: PreviewRenderer | null = null;

  /** Blocks of the note are still waiting to be rendered. */
  let rendering = $state(false);
  /** Rendering has taken long enough to say so under the note. */
  let slowRender = $state(false);
  /** A long note is about to be read: its status line is up, its blocks are not ({@link OPENING_STATUS_MIN_LENGTH}). */
  let opening = $state(false);
  /**
   * The update of a long note that waits for its status line to be painted.
   * A newer update drops it; whoever needs the note's blocks now runs it at
   * once ({@link handleRenderRequest}).
   */
  let waitingUpdate: (() => void) | null = null;
  /** When the running update started (performance.now), for the status row. */
  let renderStartedAt = 0;
  /** Load-button placeholders in the rendered blocks (for "Load all images"). */
  let askPlaceholders = $state(0);
  /**
   * The note has images behind a Load button in blocks not rendered yet: the
   * "Load all images" bar shows from the start instead of pushing the note
   * down when they come.
   */
  let mayHaveImages = $state(false);

  onMount(() => {
    scrollEl = containerEl;
    contentEl = bodyEl;
    // Collapsible sections: `revealFolded` asks through this event to open the
    // section that hides an element it is about to scroll to.
    const el = containerEl;
    el.addEventListener(FOLD_REVEAL_EVENT, handleFoldReveal);
    // A jump to a heading, a search, "Select all": blocks not rendered yet are
    // needed now (preview-blocks.ts).
    el.addEventListener(PREVIEW_RENDER_REQUEST_EVENT, handleRenderRequest);
    // Clear bindings on unmount so the parent's preview adapter detaches -
    // otherwise a toggle to edit-only would leave a stale (detached)
    // adapter live, eating editor scroll events via `syncing`.
    return () => {
      el.removeEventListener(FOLD_REVEAL_EVENT, handleFoldReveal);
      el.removeEventListener(PREVIEW_RENDER_REQUEST_EVENT, handleRenderRequest);
      clearTimeout(updateTimer);
      waitingUpdate = null;
      previewRenderer?.destroy();
      previewRenderer = null;
      scrollEl = null;
      contentEl = null;
    };
  });

  // Per-instance marked: avoids the global `marked.use` singleton being
  // stomped when multiple MarkdownPreview components are mounted (e.g. mobile
  // + desktop layouts, or version-history previews).
  const md = new Marked({ gfm: true, breaks: true });

  // Separate, vanilla Marked for rendering the TOC block's inner title + list to
  // HTML before it is spliced into the atomic `<nav>` (see toEditableTocBlock).
  // Kept distinct from `md` so it never touches `md`'s per-render list/task
  // counters, and so the TOC list renders with default markup we style under
  // `.note-toc` rather than the data-d list ramp used for body lists.
  const tocMd = new Marked({ gfm: true, breaks: true });

  // The owner-only refresh + remove toolbar, injected just inside the TOC `<nav>`.
  // Labels are attribute-escaped; the refresh button doubles as the "out of date"
  // indicator via `is-stale`. Built with `previewSource` so it tracks locale
  // and `tocStale`.
  function buildTocToolbar(): string {
    const esc = (s: string) => s.replace(/"/g, '&quot;');
    const refreshLabel = esc(tocStale ? $t('toc.stale') : $t('toc.refresh'));
    const removeLabel = esc($t('toc.remove'));
    const staleCls = tocStale ? ' is-stale' : '';
    return (
      '<span class="note-toc-actions">' +
      `<button type="button" class="note-toc-btn note-toc-refresh${staleCls}" aria-label="${refreshLabel}" title="${refreshLabel}">${TOC_REFRESH_ICON}</button>` +
      `<button type="button" class="note-toc-btn note-toc-remove" aria-label="${removeLabel}" title="${removeLabel}">${TOC_REMOVE_ICON}</button>` +
      '</span>'
    );
  }

  // List / task-list renderers are shared with `exportNoteAsPdf` so the PDF
  // pipeline emits the same `task-list-item` markup (no double bullet, scoped
  // strikethrough). Image / code below stay Preview-specific.
  const { renderer: listRenderers, reset: resetListCounters } =
    createMarkdownListRenderers();
  const renderer: RendererObject = { ...listRenderers };

  // Image renderer lives in markdown-to-html.ts so its mode/placeholder logic is
  // unit-tested without mounting this component (markdown-to-html.spec.ts). It
  // owns `askPlaceholderCount` - the structural count of ask-mode Load buttons
  // emitted, which gates the "Load all images" banner. Two reasons the mode is
  // pushed in via setImageMode() rather than the renderer closing over the
  // reactive `imageLoadMode` prop directly:
  //   1. A Svelte 5 prop read at script init captures only the initial value,
  //      not the reactive binding (svelte-check warns about this); the renderer
  //      is built once at init, so a direct closure would freeze to 'ask'.
  //   2. marked calls renderImage from a third-party call stack with no reactive
  //      context, so there's nothing for Svelte to attach a lazy read to anyway.
  // `(key) => $t(key)` resolves labels at render time so they follow locale -
  // same call-time `$t` resolution the previous inline closure used.
  const {
    renderImage,
    setMode: setImageMode,
    reset: resetImageRenderer,
    getAskPlaceholderCount
  } = createMarkdownImageRenderer((key) => $t(key));
  renderer.image = renderImage;

  // A code language finished loading: the blocks rendered as plain text
  // before it are rendered again, where they stand (one call for all the
  // blocks that asked for it).
  let languageRefreshQueued = false;
  function languageLoaded() {
    if (languageRefreshQueued) return;
    languageRefreshQueued = true;
    queueMicrotask(() => {
      languageRefreshQueued = false;
      previewRenderer?.refresh();
    });
  }

  // Fenced code blocks - share the highlight pipeline with Live Preview's
  // CodeBlockWidget (`highlightCodeToHtml`). Output is escaped text + safe
  // `<span class="tok-...">` wrappers - DOMPurify passes these through
  // (`USE_PROFILES.html` allows `class` on `<span>`).
  // If the language chunk hasn't loaded yet, the helper renders plaintext
  // and we kick off the async load - once it resolves, the blocks with that
  // language render again highlighted (`languageLoaded`).
  renderer.code = ({ text, lang }: Tokens.Code) => {
    const info = (lang ?? '').trim();
    if (info) {
      void triggerLanguageLoad(info).then((loaded) => {
        if (loaded) languageLoaded();
      });
    }
    // Wrap the <pre> in a positioned container holding a top-right copy
    // button. `.code-block` (not the scrollable <pre>) is the positioning
    // context so the button stays pinned while wide code scrolls under it.
    // The button lives in the sanitized blocks; clicks are handled by
    // delegation in `handleClick`. The label is escaped for the attribute.
    const copyLabel = $t('editor.code_copy').replace(/"/g, '&quot;');
    const pre = highlightCodeToHtml(text, info);
    // dir="ltr": code reads left-to-right in any UI or note language, and the
    // copy button stays top-right (same as Live Preview's CodeBlockWidget).
    return `<div class="code-block" dir="ltr"><button class="code-copy-btn" type="button" aria-label="${copyLabel}" title="${copyLabel}">${CODE_COPY_ICON}</button>${pre}</div>`;
  };

  md.use({ renderer });

  // The Markdown the preview renders. Owner-editable preview: a managed TOC
  // block becomes one atomic <nav> (one token -> one DOM node) carrying the
  // refresh/remove toolbar, on the same lines, so the source lines and
  // split-view scroll-sync stay aligned. Read-only viewers (no onTocRefresh)
  // skip this; their markers are stripped to a plain list.
  const previewSource = $derived.by(() => {
    if (!content) return '';
    if (onTocRefresh && hasToc(content)) {
      const innerMd = tocInnerMarkdown(content);
      const innerHtml = innerMd != null ? (tocMd.parse(innerMd) as string) : '';
      return toEditableTocBlock(content, innerHtml, buildTocToolbar());
    }
    return content;
  });

  // Everything a block's HTML depends on besides its Markdown: a change
  // renders every block again (where it stands, no gap in the page).
  const renderContext = $derived(
    [
      imageLoadMode,
      sharedContent ? 'shared' : 'own',
      preserveBlankLines ? 'blank' : 'collapse',
      $locale ?? '',
      onHeadingLinkCopy ? (headingLinkLabel ?? '') : '\u0000'
    ].join('\u0001')
  );

  /** Whether each code language of a unit is loaded: it renders again when one is. */
  function unitKey(unit: PreviewUnit): string {
    if (unit.codeInfos.length === 0) return '';
    let key = '';
    for (const info of unit.codeInfos) key += isCodeLanguageLoaded(info) ? '1' : '0';
    return key;
  }

  function lexPreview(source: string) {
    // marked's tokens; a long note is read through windows, which keeps the
    // lexer linear in every engine (window-lexer.ts).
    const tokens = lexNote(md, source);
    annotateTopLevelLines(tokens);
    if (preserveBlankLines) markExtraBlankLines(tokens);
    return tokens;
  }

  // One unit (preview-blocks.ts) to sanitized nodes. Note links render with
  // their authored label, exactly as written - same as Live Preview, the
  // shared snapshot and exported Markdown; the authored label is the source
  // of truth. The image gate for the note's own HTML, the table scroll wrapper
  // and per-block direction (dir="auto") are applied on the sanitized nodes
  // inside sanitizePreviewFragment - never by rewriting the sanitized string
  // (preview-sanitize.ts explains why).
  function renderUnit(unit: PreviewUnit) {
    // The renderer runs from marked's call stack: the mode is pushed in.
    setImageMode(imageLoadMode);
    // Counts the unit's own Load buttons.
    resetImageRenderer();
    // Task and list counters start at 0 for every unit; the renderer numbers
    // the task items of the whole note afterwards (`data-task-index`).
    resetListCounters();
    const html = md.parser(unit.tokens) as string;
    const sanitized = sanitizePreviewFragment(html, {
      imageLoadMode,
      sharedContent,
      translate: (key) => $t(key)
    });
    return {
      fragment: sanitized.fragment,
      askPlaceholders: sanitized.askPlaceholders + getAskPlaceholderCount()
    };
  }

  // Owner-editable preview: the hover-revealed "copy link to heading" button
  // at the end of each heading. Its text is read before the button goes in,
  // so the label is the heading content, not the button glyph. The click is
  // handled by delegation in `handleClick`; the icon is a trusted constant
  // (never user input), like CODE_COPY_ICON.
  function decorateHeading(heading: HTMLElement, id: string) {
    if (!onHeadingLinkCopy) return;
    let button = heading.querySelector<HTMLElement>(':scope > .md-head-tail > .md-head-anchor');
    if (!button) {
      const label = headingLinkLabel ?? '';
      const text = heading.textContent ?? '';
      button = document.createElement('button');
      button.setAttribute('type', 'button');
      button.className = 'md-head-anchor';
      button.title = label;
      button.setAttribute('aria-label', label);
      button.dataset.headingText = text;
      button.innerHTML = HEADING_LINK_ICON;
      headingTail(heading).appendChild(button);
    }
    if (button.dataset.headingSlug !== id) button.dataset.headingSlug = id;
  }

  function afterSlice(slice: PreviewSlice) {
    if (!previewRenderer) return;
    askPlaceholders = previewRenderer.askPlaceholders;
    updateFoldsAfterSlice(slice);
    watchImages(slice.added);
    if (slice.complete) {
      rendering = false;
      slowRender = false;
      mayHaveImages = false;
    } else if (!slowRender && performance.now() - renderStartedAt >= SLOW_RENDER_MS) {
      // Checked after each slice, not by a timer: Chromium runs the
      // renderer's scheduler.yield() continuations before timers.
      slowRender = true;
    }
    // The parent measures the preview (scroll-sync anchors, the outline
    // scroll-spy, a pending scroll or heading jump): when the top of the note
    // is in and when all of it is.
    if (slice.first || slice.complete) notifyRender();
  }

  // Collapsible sections (#582) for the blocks a slice added: only those
  // blocks while the note is rendered top to bottom, the whole note when
  // blocks were inserted between others.
  function updateFoldsAfterSlice(slice: PreviewSlice) {
    if (!onHeadingFoldsChange || !bodyEl) return;
    if (slice.added.length === 0 && !slice.removed && !slice.complete) return;
    const folded = new Set(foldedHeadings);
    if (slice.mode === 'append' && !slice.removed) {
      appendHeadingFolds(slice.added, folded, foldLabels);
      // Blank lines at the very end of a folded section (headingSection).
      if (slice.complete && folded.size > 0) applyHeadingFolds(bodyEl, folded, foldLabels);
    } else if (slice.mode === 'replace' && folded.size === 0) {
      addHeadingFoldControls(slice.added, foldLabels);
    } else {
      applyHeadingFolds(bodyEl, folded, foldLabels);
    }
  }

  // Image heights only show up once loaded: the parent's anchor cache would
  // otherwise be off by tens of pixels for the rest of the note.
  function watchImages(added: readonly HTMLElement[]) {
    for (const el of added) {
      const images = el.tagName === 'IMG' ? [el as HTMLImageElement] : el.querySelectorAll('img');
      for (const img of images) {
        if (!img.complete) img.addEventListener('load', notifyRender, { once: true });
      }
    }
  }

  // `onrender` is a post-render notification, not a reactive read. The owner's
  // callback may read-modify-write its own state (the Outline scroll-spy bumps
  // a render tick: `previewRenderTick++`) and may scroll - or ask for blocks
  // (a pending heading jump), which renders them right away. A microtask:
  // never inside a render step, once per burst, before the next paint.
  let renderNoticeQueued = false;
  function notifyRender() {
    if (renderNoticeQueued) return;
    renderNoticeQueued = true;
    queueMicrotask(() => {
      renderNoticeQueued = false;
      if (containerEl) untrack(() => onrender?.());
    });
  }

  let updateTimer: ReturnType<typeof setTimeout> | undefined;
  let renderedSource: string | null = null;
  let renderedContext: string | null = null;

  /** An edit of the same note rather than another note: its start or its end stays. */
  function looksLikeEdit(before: string, after: string): boolean {
    const n = 64;
    return before.slice(0, n) === after.slice(0, n) || before.slice(-n) === after.slice(-n);
  }

  function runUpdate(source: string, headingSource: string, context: string) {
    clearTimeout(updateTimer);
    waitingUpdate = null;
    if (!bodyEl) return;
    opening = false;
    bodyEl.hidden = false;
    renderedSource = source;
    renderedContext = context;
    previewRenderer ??= new PreviewRenderer(bodyEl, {
      lex: lexPreview,
      render: renderUnit,
      unitKey,
      onHeading: decorateHeading,
      afterSlice
    });
    rendering = true;
    renderStartedAt = performance.now();
    previewRenderer.update(source, headingSource, context);
    if (!previewRenderer.complete) {
      mayHaveImages =
        imageLoadMode === 'ask' && mayHaveExternalImages(previewRenderer.units.flatMap((u) => u.tokens));
    }
  }

  $effect(() => {
    const source = previewSource;
    const headingSource = content;
    const context = renderContext;
    if (!bodyEl) return;
    untrack(() => {
      const defer =
        deferUpdates &&
        source.length > DEFER_MIN_LENGTH &&
        renderedSource !== null &&
        context === renderedContext &&
        looksLikeEdit(renderedSource, source);
      clearTimeout(updateTimer);
      waitingUpdate = null;
      if (defer) {
        updateTimer = setTimeout(() => runUpdate(source, headingSource, context), DEFER_MS);
        return;
      }
      const anotherNote = renderedSource === null || !looksLikeEdit(renderedSource, source);
      if (anotherNote && source.length >= OPENING_STATUS_MIN_LENGTH) {
        // The status line first, in a painted frame, then the work. What is
        // left of the note shown before (when the new one came without an
        // empty one in between) goes out of sight with it: the status line
        // stands where the new text will be, not above the old one.
        opening = true;
        bodyEl.hidden = true;
        const start = () => runUpdate(source, headingSource, context);
        waitingUpdate = start;
        void yieldToMain(true).then(() => {
          if (waitingUpdate === start) start();
        });
        return;
      }
      runUpdate(source, headingSource, context);
    });
  });

  // Blocks not rendered yet are needed now: a jump to a heading renders up to
  // it, anything else (search, "Select all", "Load all images") the rest.
  function handleRenderRequest(e: Event) {
    // The note itself is still waiting behind its status line: the asker
    // (Back to a saved place in a long note, a jump to a heading) reads the
    // page right after this call, so the note starts now.
    waitingUpdate?.();
    if (!previewRenderer || previewRenderer.complete) return;
    const slug = (e as CustomEvent<PreviewRenderRequest>).detail?.slug;
    const line = slug ? previewRenderer.headingLine(slug) : undefined;
    previewRenderer.flush(line);
  }

  // Collapsible sections (#582): the folded list or the labels changed. The
  // blocks the renderer adds get theirs in `afterSlice`; the function only
  // touches what differs.
  const foldLabels = $derived({
    fold: $t('editor.fold_section'),
    unfold: $t('editor.unfold_section')
  });

  $effect(() => {
    const folded = foldedHeadings;
    const labels = foldLabels;
    if (!bodyEl || !onHeadingFoldsChange) return;
    // A section got hidden or shown: whoever measured the preview (scroll-sync
    // anchors, the outline scroll-spy) has to measure again.
    if (applyHeadingFolds(bodyEl, new Set(folded), labels)) notifyRender();
  });

  /** Chevron or "…" mark clicked: fold or open the section of its heading. */
  function toggleHeadingFold(slug: string) {
    if (!slug || !onHeadingFoldsChange) return;
    onHeadingFoldsChange(
      foldedHeadings.includes(slug)
        ? foldedHeadings.filter((s) => s !== slug)
        : [...foldedHeadings, slug]
    );
  }

  // Something is about to scroll to an element inside a folded section (an
  // outline or table-of-contents jump, a search match - see `revealFolded`).
  // Open the sections that hide it right now, in the DOM, so the caller can
  // scroll on the next line; the owner gets the new list and the effect above
  // then finds nothing left to do.
  function handleFoldReveal(e: Event) {
    const target = e.target;
    if (!(target instanceof Element) || !onHeadingFoldsChange) return;
    const hiding = new Set(foldsHiding(containerEl, target, new Set(foldedHeadings)));
    if (hiding.size === 0) return;
    const next = foldedHeadings.filter((slug) => !hiding.has(slug));
    applyHeadingFolds(bodyEl, new Set(next), foldLabels);
    onHeadingFoldsChange(next);
    // Not in the middle of the caller's scroll: the render callback may itself
    // scroll (pending anchor) and would re-enter it.
    notifyRender();
  }

  function loadImage(placeholder: HTMLElement) {
    const src = placeholder.dataset.src;
    if (!src) return;
    const alt = placeholder.dataset.alt || '';
    const title = placeholder.dataset.title || '';
    // Video and audio written as HTML in the note (preview-sanitize.ts).
    const kind = placeholder.dataset.kind;
    if (kind === 'video' || kind === 'audio') {
      const media = document.createElement(kind);
      media.src = src;
      media.controls = true;
      if (title) media.title = title;
      media.style.maxWidth = '100%';
      placeholder.replaceWith(media);
      return;
    }
    const img = document.createElement('img');
    img.src = src;
    img.alt = alt;
    if (title) img.title = title;
    img.loading = 'lazy';
    img.style.maxWidth = '100%';
    img.style.borderRadius = '0.375em';
    placeholder.replaceWith(img);
  }

  function handleClick(e: MouseEvent) {
    const target = e.target as HTMLElement;

    // Copy-code button (top-right of each fenced block). `closest` resolves
    // clicks that land on the inner <svg>/<path>. We read the rendered code
    // back from the <code> textContent and strip the single synthetic trailing
    // newline added for last-line selection, so the clipboard gets the
    // original source.
    const copyBtn = target.closest('.code-copy-btn');
    if (copyBtn) {
      e.preventDefault();
      const codeEl = copyBtn.closest('.code-block')?.querySelector('pre code');
      const code = (codeEl?.textContent ?? '').replace(/\n$/, '');
      void copyCodeFromButton(copyBtn as HTMLElement, code, {
        copy: $t('editor.code_copy'),
        copied: $t('editor.code_copied')
      });
      return;
    }

    // Copy-link-to-heading button (owner preview). Inert DOM carrying the
    // heading's slug + text; the owner builds + copies the internal link and
    // shows the toast (it holds the note id). `closest` resolves clicks on the
    // inner <svg>/<path>.
    const headBtn = target.closest('.md-head-anchor');
    if (headBtn) {
      e.preventDefault();
      const slug = (headBtn as HTMLElement).dataset.headingSlug ?? '';
      if (slug) onHeadingLinkCopy?.(slug, (headBtn as HTMLElement).dataset.headingText ?? '');
      return;
    }

    // Collapsible sections: the chevron at the end of a heading, or the "…"
    // mark of a folded one. The heading's id is the slug the owner keeps.
    const foldBtn = target.closest(FOLD_CONTROL_SELECTOR);
    if (foldBtn) {
      e.preventDefault();
      toggleHeadingFold(foldBtn.closest('h1, h2, h3, h4, h5, h6')?.id ?? '');
      return;
    }

    // Task list checkbox toggle. The browser flips `checked` before the
    // click handler runs; we read the flipped value as the desired state and
    // ask the owner to persist it in the markdown source. The next render
    // outputs a fresh checkbox with the correct `checked` attribute, so the
    // visual stays in sync. `data-task-index` counts the task items of the
    // whole note, so a click while the note is still rendering is right too. If no callback is wired (read-only context), we
    // `preventDefault` to revert the flip so the DOM doesn't drift from the
    // source.
    if (target.tagName === 'INPUT' && target.classList.contains('task-list-item-checkbox')) {
      const li = target.closest('li.task-list-item') as HTMLElement | null;
      const idxAttr = li?.dataset.taskIndex;
      const idx = idxAttr != null ? parseInt(idxAttr, 10) : NaN;
      if (!Number.isFinite(idx) || !onTaskToggle) {
        e.preventDefault();
        return;
      }
      const desired = (target as HTMLInputElement).checked;
      onTaskToggle(idx, desired);
      return;
    }

    // Handle "Load image" button
    const loadBtn = target.closest('.image-placeholder-load');
    if (loadBtn) {
      e.preventDefault();
      const placeholder = loadBtn.closest('.image-placeholder') as HTMLElement;
      if (placeholder) loadImage(placeholder);
      return;
    }

    // Handle "Load all images" button - remove the whole row (button + optional
    // privacy hint) so the hint doesn't linger after images are loaded.
    if (target.closest('.load-all-images-btn')) {
      e.preventDefault();
      // All of them: blocks not rendered yet too.
      previewRenderer?.flush();
      const placeholders = containerEl.querySelectorAll('.image-placeholder[data-src]');
      placeholders.forEach((p) => loadImage(p as HTMLElement));
      target.closest('.load-all-images-row')?.remove();
      return;
    }

    // In-note TOC toolbar (owner-editable preview only): refresh / remove the
    // managed block. Handlers mutate the markdown source upstream.
    const tocBtn = target.closest('.note-toc-refresh, .note-toc-remove');
    if (tocBtn) {
      e.preventDefault();
      if (tocBtn.classList.contains('note-toc-refresh')) onTocRefresh?.();
      else onTocDelete?.();
      return;
    }

    const anchor = target.closest('a');
    if (!anchor) return;

    const href = anchor.getAttribute('href') || '';
    const noteMatch = href.match(NOTE_LINK_RE);

    if (noteMatch) {
      e.preventDefault();
      // noteMatch[2] is the optional #heading anchor (without the `#`), or
      // undefined. The owner navigates to the note and scrolls to the heading.
      onNoteLink?.(noteMatch[1], noteMatch[2]);
      return;
    }

    // In-note heading anchor (`[Section](#slug)`, e.g. a table of contents):
    // scroll within this preview rather than let the browser navigate the URL
    // hash (which would clash with share deep-links and SPA routing).
    if (href.startsWith('#')) {
      e.preventDefault();
      let id = href.slice(1);
      try {
        id = decodeURIComponent(id);
      } catch {
        /* malformed %-escape - fall back to the raw fragment */
      }
      scrollToHeading(containerEl, id);
      return;
    }

    // Any link to another origin (`//host` included) opens in a new tab.
    const newTabUrl = newTabLinkUrl(href, window.location.href);
    if (newTabUrl) {
      e.preventDefault();
      window.open(newTabUrl, '_blank', 'noopener,noreferrer');
    }
  }

  // Show the "Load all images" button only when the render actually emitted
  // per-image Load buttons. `renderImage` increments its placeholder counter
  // exactly once per ask-mode external image, and marked never calls it for
  // image syntax inside inline code or fenced blocks; the image gate counts
  // the placeholders it put in for the note's own HTML - so the count mirrors
  // what is shown beneath the banner. We deliberately do NOT scan the rendered
  // HTML for the placeholder class: a note can put that literal string into
  // its own text (e.g. a note documenting this very class), which a substring
  // check false-positives on; a counter driven by the renderer cannot be
  // spoofed by content. While a long note renders, the token scan
  // (`mayHaveImages`) keeps the bar in place for blocks still to come.
  const hasImagePlaceholders = $derived(askPlaceholders > 0 || (rendering && mayHaveImages));
</script>

<!-- `data-sveltekit-preload-*="off"` stops SvelteKit's hover/touch preload
     for any <a> emitted by the rendered markdown. Preview links are user
     content (relative paths, external URLs, `note:UUID`) - none of them are
     real SvelteKit routes, so the preload chunks are always wasted. Without
     this, every re-render (e.g. checkbox toggle, autosave reflow) repreloads
     `/notes/_app/immutable/...` and the browser logs "preloaded but not
     used" warnings. -->
<div
  bind:this={containerEl}
  use:selectAllScope={{ primary: selectAllTarget }}
  class="preview overflow-auto bg-background pt-4 pb-5 text-foreground {className}"
  aria-label={$t('editor.markdown_preview')}
  onclick={handleClick}
  role="presentation"
  data-sveltekit-preload-data="off"
  data-sveltekit-preload-code="off"
>
  {#if hasImagePlaceholders}
    <div class="load-all-images-row">
      <button type="button" class="load-all-images-btn">
        {$t('editor.image_load_all')}
      </button>
      {#if loadAllImagesHint}
        <span class="load-all-images-hint">
          {loadAllImagesHint}
          {#if settingsLinkLabel && settingsLinkHref}
            <!-- eslint-disable svelte/no-navigation-without-resolve (settingsLinkHref is pre-resolved by the caller) -->
            <a
              href={settingsLinkHref}
              class="load-all-images-settings-link"
              data-sveltekit-preload-data="off"
              data-sveltekit-preload-code="off"
            >
            <!-- eslint-enable svelte/no-navigation-without-resolve -->
              {settingsLinkLabel}
            </a>
          {/if}
        </span>
      {/if}
    </div>
  {/if}
  <!-- The note's blocks, put in by the renderer (sanitized with DOMPurify). -->
  <div bind:this={bodyEl} class="preview-body"></div>
  {#if opening}
    <!-- A long note is being read: said where its text will be, before the
         work that cannot be interrupted (OPENING_STATUS_MIN_LENGTH). -->
    <div class="preview-rendering preview-opening" role="status" aria-live="polite" data-preview-status>
      {$t('notes.opening_note')}
    </div>
  {/if}
  {#if slowRender}
    <!-- The rest of a long note is on its way: said under the part already
         shown, where a reader scrolling down gets to. Not part of the note:
         search, "Select all" and copy leave it out. -->
    <div class="preview-rendering" role="status" aria-live="polite" data-preview-status>
      {$t('editor.preview_rendering_rest')}
    </div>
  {/if}
</div>

<style>
  /* Base note text: 16px on mobile, 14px from md, times the note text size of
     this device (--rn-note-scale on <html>, 1 by default). Note-content sizes
     below use the same multiplier and must stay in step with the editor
     (NoteEditor.svelte `.cm-content`, editor/live-preview/theme.ts). UI bits
     inside the preview (the load-images row) stay in plain rem. */
  .preview {
    font-size: calc(1rem * var(--rn-note-scale, 1));
    /* Note font of this device (issue #546); unset = the app font. Code keeps
       its monospace stack (own font-family below). */
    font-family: var(--rn-note-font, inherit);
    /* Was the `leading-relaxed` class (1.625). --rn-note-leading: line spacing
       of this device times what the note font asks for (issue #546), 1 by
       default. Code blocks keep their own line height. */
    line-height: calc(1.625 * var(--rn-note-leading, 1));
    /* A word longer than the line (a file path in inline code, a URL) breaks
       where the line ends. Without it one such word made the whole note wider
       than a phone screen, and the note then also scrolled sideways
       (2026-12-13). `break-word`, not `anywhere`: the narrowest width of a
       table cell still counts whole words, so a wide table keeps its own
       scrollbar (`.table-wrap`). Code blocks do not wrap (`white-space: pre`). */
    overflow-wrap: break-word;
  }
  @media (min-width: 768px) {
    .preview {
      font-size: calc(0.875rem * var(--rn-note-scale, 1));
    }
  }

  /* Markdown typography - no external plugin needed */
  .preview :global(h1),
  .preview :global(h2),
  .preview :global(h3),
  .preview :global(h4),
  .preview :global(h5),
  .preview :global(h6) {
    font-weight: 600;
    line-height: calc(1.3 * var(--rn-note-leading, 1));
    margin-top: 1.5em;
    margin-bottom: 0.5em;
    /* Breathing room when an in-note/cross-note anchor scrolls a heading to the
       top of the preview, so it doesn't sit flush against the container edge. */
    scroll-margin-top: 0.75rem;
  }
  .preview :global(:first-child) {
    margin-top: 0;
  }
  .preview :global(h1 + h2),
  .preview :global(h1 + h3),
  .preview :global(h2 + h3) {
    margin-top: 0.75em;
  }
  .preview :global(h1) {
    font-size: calc(2rem * var(--rn-note-scale, 1));
  }
  .preview :global(h2) {
    font-size: calc(1.625rem * var(--rn-note-scale, 1));
  }
  .preview :global(h3) {
    font-size: calc(1.375rem * var(--rn-note-scale, 1));
  }
  .preview :global(h4) {
    font-size: calc(1.125rem * var(--rn-note-scale, 1));
  }
  .preview :global(h5) {
    font-size: calc(1rem * var(--rn-note-scale, 1));
  }
  .preview :global(h6) {
    font-size: calc(0.9375rem * var(--rn-note-scale, 1));
    color: var(--muted-foreground);
  }

  @media (min-width: 768px) {
    .preview :global(h1) {
      font-size: calc(1.875rem * var(--rn-note-scale, 1));
    }
    .preview :global(h2) {
      font-size: calc(1.5rem * var(--rn-note-scale, 1));
    }
    .preview :global(h3) {
      font-size: calc(1.25rem * var(--rn-note-scale, 1));
    }
    .preview :global(h4) {
      font-size: calc(1.0625rem * var(--rn-note-scale, 1));
    }
    .preview :global(h5) {
      font-size: calc(0.9375rem * var(--rn-note-scale, 1));
    }
    .preview :global(h6) {
      font-size: calc(0.875rem * var(--rn-note-scale, 1));
    }
  }

  .preview :global(p) {
    margin-top: 0;
    margin-bottom: 1em;
    line-height: calc(1.75 * var(--rn-note-leading, 1));
  }

  /* Kept blank lines (blank-lines.ts): one <br> per extra empty line, each as
     tall as a line of paragraph text. */
  .preview :global(.md-blank-lines) {
    line-height: calc(1.75 * var(--rn-note-leading, 1));
  }

  .preview :global(a) {
    color: var(--primary);
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .preview :global(a:hover) {
    opacity: 0.8;
  }

  /* Internal note links - visually distinct from external links */
  .preview :global(a[data-note-link]) {
    color: var(--primary);
    text-decoration: underline;
    text-decoration-style: dashed;
    text-underline-offset: 3px;
    cursor: pointer;
  }
  .preview :global(a[data-note-link])::before {
    content: '📝 ';
    font-size: 0.8em;
  }
  .preview :global(a[data-note-link]:hover) {
    opacity: 1;
    text-decoration-style: solid;
  }

  .preview :global(ul),
  .preview :global(ol) {
    margin: 0 0 1em 1.5em;
    padding: 0;
    line-height: calc(1.75 * var(--rn-note-leading, 1));
  }
  .preview :global(ul) {
    list-style-type: disc;
  }
  .preview :global(ol) {
    list-style-type: decimal;
  }
  .preview :global(li + li) {
    margin-top: 0.25em;
  }

  /* Tapered indent ramp - mirrors the bullet/ordered depth rules in
     editor/live-preview/theme.ts so Preview and Live Preview render nested
     lists with the same geometry. The renderer in this component stamps
     data-d="N" on every ul/ol (1..12, clamped). margin-inline-start here is the
     delta from the parent list's content edge - d2..d12 stack on top of the
     d1 base (1.5em), giving cumulative offsets that match Live Preview's
     absolute paddings. d2 has the larger 2.5em step so a nested item sits
     visibly past the parent's content; d3..d6 keep the 1.5em rhythm; d7..d12
     taper to 0.75em so deep trees stay usable on a 360px viewport. */
  .preview :global(ul[data-d='1']),
  .preview :global(ol[data-d='1']) {
    margin-inline-start: 1.5em;
  }
  /* First-level ol gets extra room: outside markers hang LEFT of the li
     content edge, and `.preview` is a scroll container (overflow-auto), so
     anything past its padding box is clipped. 1.5em fits a 2-digit marker
     ("10.") with ~1px slack in Blink/Gecko, but WebKit lays the marker out
     with a wider marker-to-content gap and clips the leading digit (#262,
     Safari macOS/iOS). 2em covers 2 digits in all engines (GitHub uses the
     same value); 100+ item lists escalate to 2.75em for the third digit.
     Only d1 is at risk - nested lists hang markers over ancestor indents,
     which sit safely inside the clip box. Live Preview is unaffected (the
     number there is source text, not a ::marker), so this is a deliberate
     0.5em divergence from .cm-lp-ordered-d1. */
  .preview :global(ol[data-d='1']) {
    margin-inline-start: 2em;
  }
  .preview :global(ol[data-d='1']:has(> li:nth-child(100))) {
    margin-inline-start: 2.75em;
  }
  .preview :global(ul[data-d='2']),
  .preview :global(ol[data-d='2']) {
    margin-inline-start: 2.5em;
  }
  .preview :global(ul[data-d='3']),
  .preview :global(ol[data-d='3']),
  .preview :global(ul[data-d='4']),
  .preview :global(ol[data-d='4']),
  .preview :global(ul[data-d='5']),
  .preview :global(ol[data-d='5']),
  .preview :global(ul[data-d='6']),
  .preview :global(ol[data-d='6']) {
    margin-inline-start: 1.5em;
  }
  .preview :global(ul[data-d='7']),
  .preview :global(ol[data-d='7']),
  .preview :global(ul[data-d='8']),
  .preview :global(ol[data-d='8']),
  .preview :global(ul[data-d='9']),
  .preview :global(ol[data-d='9']),
  .preview :global(ul[data-d='10']),
  .preview :global(ol[data-d='10']),
  .preview :global(ul[data-d='11']),
  .preview :global(ol[data-d='11']),
  .preview :global(ul[data-d='12']),
  .preview :global(ol[data-d='12']) {
    margin-inline-start: 0.75em;
  }

  .preview :global(blockquote) {
    margin: 0 0 1em;
    padding: 0.5em 1em;
    border-inline-start: 3px solid var(--border);
    color: var(--muted-foreground);
    font-style: italic;
  }

  .preview :global(code) {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.875em;
    padding: 0.15em 0.4em;
    border-radius: 0.375em;
    background: var(--muted);
    color: var(--foreground);
  }

  .preview :global(pre),
  .preview :global(pre.cm-lp-codeblock) {
    margin: 0 0 1em;
    padding: 1em;
    border-radius: 0.5em;
    background: var(--muted);
    overflow-x: auto;
    line-height: 1.6;
    /* Match the <code> font-size so the <pre>'s line-box strut tracks the
       glyphs. A larger strut (inherited 1rem on mobile vs 0.875rem code) puts
       extra space inside each line box and skews where a click maps to a line.
       Explicit `white-space`/`user-select` keep code reliably selectable. */
    font-size: calc(0.875rem * var(--rn-note-scale, 1));
    white-space: pre;
    -webkit-user-select: text;
    user-select: text;
  }
  .preview :global(pre code) {
    padding: 0;
    background: transparent;
    font-size: inherit;
  }

  /* Fenced code block + copy button. `.code-block` is the positioning context
     (overflow visible) so the absolutely-placed button stays pinned to the
     top-right while the <pre> (the scroll container) scrolls under it. */
  .preview :global(.code-block) {
    position: relative;
  }
  .preview :global(.code-copy-btn) {
    position: absolute;
    top: 0.4em;
    inset-inline-end: 0.4em;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.9em;
    height: 1.9em;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 0.375em;
    background: var(--background);
    color: var(--muted-foreground);
    cursor: pointer;
    opacity: 0.55;
    -webkit-user-select: none;
    user-select: none;
    transition:
      opacity 0.12s ease,
      color 0.12s ease,
      border-color 0.12s ease;
  }
  .preview :global(.code-block:hover .code-copy-btn),
  .preview :global(.code-copy-btn:hover),
  .preview :global(.code-copy-btn:focus-visible) {
    opacity: 1;
    color: var(--foreground);
  }
  .preview :global(.code-copy-btn.is-copied) {
    opacity: 1;
    color: #16a34a;
    border-color: #16a34a;
  }

  /* The buttons at the end of a heading (copy link, fold) sit in one holder
     (`headingTail` in utils/preview-heading-fold.ts). The holder never wraps
     inside, and the word joiner in front of it (U+2060, no width, no break on
     either side) glues it to the last word of the heading. A heading that
     fills its line then moves that word down with the buttons. Without this
     the buttons dropped to a line of their own: an empty line under the
     heading with a mouse (they are hidden until hover), a lone chevron on
     touch. Generated content, so the heading's text is unchanged. */
  .preview :global(.md-head-tail) {
    white-space: nowrap;
  }
  .preview :global(.md-head-tail::before) {
    content: '\2060';
  }

  /* Per-heading "copy link" button (owner-editable preview). `assignHeadingIds`
     appends it at the end of each heading, so it sits right after the
     text - mirrors the Live Preview `.cm-lp-head-anchor` affordance. Hidden
     until the heading is hovered / the button focused (desktop); on coarse
     pointers (touch, no hover) it stays faintly visible so it is discoverable. */
  .preview :global(.md-head-anchor) {
    display: inline-flex;
    vertical-align: middle;
    align-items: center;
    justify-content: center;
    width: 1.5rem;
    height: 1.5rem;
    margin-inline-start: 0.5rem;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 0.375em;
    background: var(--background);
    color: var(--muted-foreground);
    cursor: pointer;
    opacity: 0;
    -webkit-user-select: none;
    user-select: none;
    transition:
      opacity 0.12s ease,
      color 0.12s ease,
      border-color 0.12s ease;
  }
  .preview :global(:is(h1, h2, h3, h4, h5, h6):hover .md-head-anchor),
  .preview :global(.md-head-anchor:focus-visible) {
    opacity: 1;
  }
  .preview :global(.md-head-anchor:hover) {
    opacity: 1;
    color: var(--foreground);
  }
  @media (hover: none) {
    .preview :global(.md-head-anchor) {
      opacity: 0.55;
    }
  }

  /* Collapsible sections (#582, utils/preview-heading-fold.ts): what a folded
     section hides, the chevron at the end of a heading and the "…" mark of a
     folded one. Same look as the editor's `.cm-hfold-*` (NoteEditor.svelte);
     change the two together. `!important`: several blocks set their own
     `display` (code blocks, tables, the table of contents). */
  .preview :global([data-fold-hidden]) {
    display: none !important;
  }
  .preview :global(.md-head-fold) {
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
    -webkit-user-select: none;
    user-select: none;
    /* Touch screens have no hover: the chevron is always there, faint. */
    opacity: 0.55;
    transition: opacity 0.15s ease;
  }
  .preview :global(.md-head-fold svg) {
    transition: transform 0.15s ease;
  }
  .preview :global(.md-head-fold.is-folded svg) {
    transform: rotate(-90deg);
  }
  .preview :global(.md-head-fold.is-folded.is-rtl svg) {
    transform: rotate(90deg);
  }
  @media (hover: hover) and (pointer: fine) {
    /* With a mouse: shown on the hovered heading and on every folded one. */
    .preview :global(.md-head-fold) {
      opacity: 0;
    }
    .preview :global(:is(h1, h2, h3, h4, h5, h6):hover .md-head-fold) {
      opacity: 0.55;
    }
  }
  .preview :global(.md-head-fold.is-folded) {
    opacity: 0.8;
  }
  .preview :global(.md-head-fold:hover),
  .preview :global(.md-head-fold:focus-visible) {
    opacity: 1;
    color: var(--foreground);
    background: var(--accent);
  }
  .preview :global(.md-head-fold-mark) {
    display: inline-block;
    vertical-align: middle;
    margin-inline-start: 0.25rem;
    padding: 0 0.4rem;
    border: 0;
    border-radius: 0.375rem;
    background: var(--muted);
    color: var(--muted-foreground);
    font-family: inherit;
    font-size: 0.875rem;
    font-weight: 400;
    line-height: 1.25rem;
    cursor: pointer;
    -webkit-user-select: none;
    user-select: none;
  }
  /* Drawn here, not as text in the heading: search in the note reads text nodes. */
  .preview :global(.md-head-fold-mark::before) {
    content: '…';
  }
  .preview :global(.md-head-fold-mark:hover),
  .preview :global(.md-head-fold-mark:focus-visible) {
    color: var(--foreground);
  }

  /* In-note table of contents (owner-editable preview only). `.note-toc` is the
     positioning context for its corner toolbar - mirrors `.code-block`. Read-only
     viewers (shared snapshot, history) never get this wrapper; they render a
     plain bold title + list. */
  .preview :global(.note-toc) {
    position: relative;
    margin: 0 0 1em;
    padding: 0.75em 1em;
    border: 1px solid var(--border);
    border-radius: 0.5em;
    background: color-mix(in srgb, var(--muted) 40%, transparent);
  }
  .preview :global(.note-toc p) {
    margin: 0 0 0.5em;
    font-size: calc(0.9375rem * var(--rn-note-scale, 1));
  }
  .preview :global(.note-toc ul) {
    margin: 0 0 0 1.1em;
    list-style: none;
  }
  .preview :global(.note-toc ul ul) {
    margin-bottom: 0;
  }
  .preview :global(.note-toc li + li) {
    margin-top: 0.15em;
  }
  /* Hover/focus-revealed corner toolbar. When the TOC is out of date the whole
     group is force-shown via :has() - a child can't out-opaque its parent, so the
     reveal has to live on `.note-toc-actions`. */
  .preview :global(.note-toc-actions) {
    position: absolute;
    top: 0.4em;
    inset-inline-end: 0.4em;
    display: inline-flex;
    gap: 0.25em;
    opacity: 0;
    transition: opacity 0.12s ease;
  }
  .preview :global(.note-toc:hover .note-toc-actions),
  .preview :global(.note-toc:focus-within .note-toc-actions),
  .preview :global(.note-toc:has(.note-toc-refresh.is-stale) .note-toc-actions) {
    opacity: 1;
  }
  .preview :global(.note-toc-btn) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.9em;
    height: 1.9em;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 0.375em;
    background: var(--background);
    color: var(--muted-foreground);
    cursor: pointer;
    -webkit-user-select: none;
    user-select: none;
    transition:
      color 0.12s ease,
      border-color 0.12s ease,
      background 0.12s ease;
  }
  .preview :global(.note-toc-btn:hover),
  .preview :global(.note-toc-btn:focus-visible) {
    color: var(--foreground);
    background: var(--accent);
  }
  .preview :global(.note-toc-remove:hover) {
    color: var(--destructive);
    border-color: var(--destructive);
  }
  /* Out of date: refresh button stays visible + amber so the drift is noticed. */
  .preview :global(.note-toc-refresh.is-stale) {
    color: #d97706;
    border-color: #d97706;
  }

  /* Syntax highlight tokens - palette mirrors editor/live-preview/theme.ts.
     Kept here (not in a global stylesheet) so Preview and Live Preview share
     the visual output without coupling MarkdownPreview to CM6 internals. */
  .preview :global(pre code .tok-keyword),
  .preview :global(pre code .tok-controlKeyword),
  .preview :global(pre code .tok-moduleKeyword),
  .preview :global(pre code .tok-operatorKeyword),
  .preview :global(pre code .tok-definitionKeyword) {
    color: #708;
  }
  .preview :global(pre code .tok-atom),
  .preview :global(pre code .tok-bool) {
    color: #219;
  }
  .preview :global(pre code .tok-number) {
    color: #164;
  }
  .preview :global(pre code .tok-string) {
    color: #a11;
  }
  .preview :global(pre code .tok-special.tok-string),
  .preview :global(pre code .tok-regexp),
  .preview :global(pre code .tok-escape) {
    color: #e40;
  }
  .preview :global(pre code .tok-comment),
  .preview :global(pre code .tok-lineComment),
  .preview :global(pre code .tok-blockComment) {
    color: #940;
    font-style: italic;
  }
  .preview :global(pre code .tok-meta) {
    color: #555;
  }
  .preview :global(pre code .tok-variableName) {
    color: #00f;
  }
  .preview :global(pre code .tok-typeName),
  .preview :global(pre code .tok-macroName) {
    color: #085;
  }
  .preview :global(pre code .tok-className),
  .preview :global(pre code .tok-namespace) {
    color: #167;
  }
  .preview :global(pre code .tok-propertyName),
  .preview :global(pre code .tok-attributeName) {
    color: #00c;
  }
  .preview :global(pre code .tok-tagName),
  .preview :global(pre code .tok-labelName) {
    color: #170;
  }
  .preview :global(pre code .tok-link) {
    color: #219;
    text-decoration: underline;
  }
  .preview :global(pre code .tok-heading),
  .preview :global(pre code .tok-strong) {
    font-weight: 700;
  }
  .preview :global(pre code .tok-emphasis) {
    font-style: italic;
  }
  .preview :global(pre code .tok-deleted) {
    color: #a11;
    text-decoration: line-through;
  }
  .preview :global(pre code .tok-inserted) {
    color: #164;
  }
  .preview :global(pre code .tok-invalid) {
    color: #f00;
  }

  /* Dark-mode token palette - mirrors NoteEditor.svelte's `.dark .cm-lp-codeblock .tok-*`. */
  :global(.dark) .preview :global(pre code .tok-keyword),
  :global(.dark) .preview :global(pre code .tok-controlKeyword),
  :global(.dark) .preview :global(pre code .tok-moduleKeyword),
  :global(.dark) .preview :global(pre code .tok-operatorKeyword),
  :global(.dark) .preview :global(pre code .tok-definitionKeyword) {
    color: #c792ea;
  }
  :global(.dark) .preview :global(pre code .tok-atom),
  :global(.dark) .preview :global(pre code .tok-bool),
  :global(.dark) .preview :global(pre code .tok-number) {
    color: #f78c6c;
  }
  :global(.dark) .preview :global(pre code .tok-string),
  :global(.dark) .preview :global(pre code .tok-special.tok-string),
  :global(.dark) .preview :global(pre code .tok-regexp),
  :global(.dark) .preview :global(pre code .tok-escape) {
    color: #c3e88d;
  }
  :global(.dark) .preview :global(pre code .tok-comment),
  :global(.dark) .preview :global(pre code .tok-lineComment),
  :global(.dark) .preview :global(pre code .tok-blockComment) {
    color: #7c8a99;
  }
  :global(.dark) .preview :global(pre code .tok-variableName),
  :global(.dark) .preview :global(pre code .tok-propertyName),
  :global(.dark) .preview :global(pre code .tok-attributeName) {
    color: #82aaff;
  }
  :global(.dark) .preview :global(pre code .tok-typeName),
  :global(.dark) .preview :global(pre code .tok-className),
  :global(.dark) .preview :global(pre code .tok-namespace),
  :global(.dark) .preview :global(pre code .tok-macroName) {
    color: #7fdbca;
  }
  :global(.dark) .preview :global(pre code .tok-tagName),
  :global(.dark) .preview :global(pre code .tok-labelName) {
    color: #f07178;
  }

  .preview :global(hr) {
    margin: 1.5em 0;
    border: none;
    border-top: 1px solid var(--border);
  }

  /* Tables sit inside `.table-wrap` (sanitizePreviewHtml). The wrapper owns the
     horizontal scroll so a row of long unbreakable tokens (file paths,
     SCREAMING_SNAKE constants) gets its own scrollbar attached to the table,
     not stranded at the bottom of the whole preview. */
  .preview :global(.table-wrap) {
    overflow-x: auto;
    margin-bottom: 1em;
    max-width: 100%;
  }
  .preview :global(table) {
    width: 100%;
    border-collapse: collapse;
    font-size: calc(0.9375rem * var(--rn-note-scale, 1));
  }
  .preview :global(th),
  .preview :global(td) {
    padding: 0.5em 0.75em;
    border: 1px solid var(--border);
    text-align: start;
  }
  .preview :global(th) {
    background: var(--muted);
    font-weight: 600;
  }

  .preview :global(img) {
    max-width: 100%;
    height: auto;
    border-radius: 0.375em;
  }

  /* Checklist items (GFM task lists). `task-list-item` drops the default
     bullet; the checkbox itself is pulled back into the bullet space below.
     Mirrors GitHub's CSS. `task-list-item-checked` adds strikethrough + muted
     color, matching Live Preview's `cm-lp-task-checked`. */
  .preview :global(li.task-list-item) {
    list-style-type: none;
  }
  /* Strikethrough + muted colour scoped to the parent's own inline-content
     wrapper. Each GFM task is independent state, so a checked parent must
     not visually mark its children as done. Putting the decoration on the
     `<li>` itself made it propagate (text-decoration is "drawn through"
     inline descendants of the line box, and `text-decoration: none` on a
     descendant block does not cancel the parent's drawn line). The renderer
     wraps the parent's inline content in `<span class="task-list-item-content">`
     so any nested `<ul>`/`<ol>` is a *sibling* of this wrapper, not a
     descendant - the line ends at the wrapper boundary. */
  .preview :global(li.task-list-item-checked) > :global(.task-list-item-content) {
    text-decoration: line-through;
    color: var(--muted-foreground);
  }
  .preview :global(input[type='checkbox']) {
    margin-inline-end: 0.4em;
    accent-color: var(--primary);
  }
  /* Pull the checkbox into the bullet zone (GitHub-style). Putting the
     negative margin on the checkbox - not on the <li> - leaves the list-
     item's box untouched, so each nested level still gets its full indent
     from the parent ul's `[data-d='N']` margin ramp. The previous approach
     (`li.task-list-item { margin-left: -1.5em }`) cancelled the d3+ ramp
     exactly, collapsing every deeper level into the same column as d2. */
  .preview :global(.task-list-item-checkbox) {
    cursor: pointer;
    transform: translateY(-1px);
    margin-inline-start: -1.4em;
  }

  /* ── Image placeholders ─────────────────────────────────────
     Inline-flex layout shared with Live Preview (theme.ts) for visual
     parity. URL wraps on long paths so the user can audit the full
     destination before deciding to load. */
  .preview :global(.image-placeholder) {
    display: inline-flex;
    align-items: center;
    gap: 0.5em;
    padding: 0.4em 0.75em;
    margin: 0.25em 0;
    border: 2px dashed var(--border);
    border-radius: 0.5em;
    background: var(--muted);
    font-size: calc(0.875rem * var(--rn-note-scale, 1));
    max-width: 100%;
    vertical-align: middle;
  }

  .preview :global(.image-placeholder--blocked) {
    border-color: var(--destructive);
    background: color-mix(in srgb, var(--destructive) 8%, var(--muted));
  }

  .preview :global(.image-placeholder-icon) {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
    color: var(--muted-foreground);
  }

  .preview :global(.image-placeholder-url) {
    color: var(--muted-foreground);
    word-break: break-all;
    flex: 1 1 auto;
    min-width: 0;
  }

  .preview :global(.image-placeholder-load) {
    padding: 0.25em 0.75em;
    border-radius: 0.375em;
    background: var(--primary);
    color: var(--primary-foreground);
    border: none;
    cursor: pointer;
    font-size: calc(0.8125rem * var(--rn-note-scale, 1));
    flex: 0 0 auto;
    white-space: nowrap;
  }

  .preview :global(.image-placeholder-load:hover) {
    opacity: 0.9;
  }

  /* ── Load all images button + optional hint ──────────────────
     Row owns the bottom margin so adding/removing the hint never
     shifts the button's spacing. `flex-wrap` lets the hint drop
     below the button on narrow viewports instead of squeezing it.

     When `loadAllImagesHint` is set (share viewer context, see
     NoteSnapshotView), `:has()` upgrades the row into a notice
     banner with bg + border to anchor the privacy hint visually.
     Owner-side previews (no hint) keep the bare-row layout. */
  /* "Loading the rest of the note..." under the part of a long note already
     shown. Interface, not note content: app font, left out of a selection. */
  .preview-rendering {
    font-family: 'Roboto', ui-sans-serif, system-ui, sans-serif;
    font-size: 0.8125rem;
    line-height: 1.4;
    color: var(--muted-foreground);
    margin-top: 1.5em;
    padding: 0.5em 0;
    text-align: center;
    user-select: none;
  }
  /* Before the first block of a long note: at the top, where the text will be. */
  .preview-opening {
    margin-top: 0;
  }

  .load-all-images-row {
    /* Interface, not note content: keeps the app font when a note font is set
       (mirrors --font-sans in app.css). */
    font-family: 'Roboto', ui-sans-serif, system-ui, sans-serif;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5em 0.75em;
    margin: 0 0 1em;
  }

  .load-all-images-row:has(.load-all-images-hint) {
    padding: 0.625em 0.875em;
    border: 1px solid var(--border);
    border-radius: 0.5em;
    background: var(--muted);
    margin-bottom: 1.25em;
  }

  .load-all-images-btn {
    padding: 0.4em 1em;
    border-radius: 0.375em;
    background: var(--background);
    color: var(--foreground);
    border: 1px solid var(--border);
    cursor: pointer;
    font-size: 0.8rem;
    flex: 0 0 auto;
  }

  .load-all-images-btn:hover {
    background: var(--accent);
    color: var(--accent-foreground);
  }

  .load-all-images-hint {
    color: var(--muted-foreground);
    font-size: 0.75rem;
    line-height: 1.4;
    flex: 1 1 200px;
    min-width: 0;
  }

  .load-all-images-settings-link {
    color: var(--primary);
    text-decoration: underline;
    text-underline-offset: 2px;
    margin-inline-start: 0.25em;
  }

  .load-all-images-settings-link:hover {
    opacity: 0.85;
  }
</style>
