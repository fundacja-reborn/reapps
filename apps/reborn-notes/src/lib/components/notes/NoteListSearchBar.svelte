<script lang="ts">
  import { tick } from 'svelte';
  import { Search, X, Bookmark, ListFilter } from '@lucide/svelte';
  import { replaceCaretToken, tokenAtCaret } from '@reborn/utils';
  import { t } from '$lib/stores/i18n.store';
  import { tagsStore } from '$lib/stores/tags.store';
  import { foldersStore } from '$lib/stores/folders.store';
  import {
    buildSearchSuggestions,
    type SearchSuggestion,
    type SuggestionMenu
  } from '$lib/utils/search-suggestions';
  import SearchSuggestionList from './SearchSuggestionList.svelte';

  let {
    searchInput = $bindable(''),
    searchInContent = $bindable(false),
    searchInputEl = $bindable<HTMLInputElement | null>(null),
    onsavesearch,
    scopeFolderId = null,
    archive = false,
    optionsInPanel = false
  }: {
    searchInput: string;
    searchInContent: boolean;
    searchInputEl?: HTMLInputElement | null;
    /** Optional "save this search" affordance (shown when a query is typed). */
    onsavesearch?: () => void;
    /** Folder whose view the box searches in: `folder:` offers its subfolders only. */
    scopeFolderId?: string | null;
    /** Archive view: `folder:` offers archived folders too. */
    archive?: boolean;
    /**
     * The search view lists the operators in the panel while the query is
     * empty, next to the saved searches. Opening the menu over them on focus
     * (the box is focused the moment the view opens) would hide both, so there
     * the menu waits until it is asked for.
     */
    optionsInPanel?: boolean;
  } = $props();

  // ── Suggestions under the box ─────────────────────────────────────
  // What they offer: `$lib/utils/search-suggestions.ts`. This component keeps
  // the caret, decides when the menu is open and writes the chosen row back.
  const listboxId = 'note-search-suggestions';

  let rootEl = $state<HTMLDivElement | null>(null);
  let focused = $state(false);
  let caret = $state(0);
  // Asked for by the options button or Arrow Down; cleared when a row is taken,
  // the menu is dismissed or the box loses focus.
  let explicit = $state(false);
  // Escape closes the menu until the text or the request changes.
  let dismissed = $state(false);
  // A press that started inside the menu: the blur it may cause must not close
  // the menu before the click arrives.
  let pressingMenu = false;

  // The everyday tree, or the full one (archived folders included) in the Archive.
  const allFolders = foldersStore.all;

  const token = $derived(tokenAtCaret(searchInput, caret));
  const queryEmpty = $derived(searchInput.trim() === '');

  const menu: SuggestionMenu | null = $derived.by(() => {
    if (!focused || dismissed) return null;
    const built = buildSearchSuggestions({
      token,
      // In the search view an empty query shows the operators in the panel.
      queryEmpty: queryEmpty && !optionsInPanel,
      explicit,
      tags: $tagsStore,
      folders: archive ? $allFolders : $foldersStore,
      scopeFolderId,
      now: new Date(),
      t: $t
    });
    if (!built) return null;
    // A row that would put back exactly what is already typed has nothing to
    // offer (a date format just inserted, still unedited). Left in, Enter and
    // Tab would keep "taking" it and Tab could never leave the box.
    const typedToken = searchInput.slice(token.start, token.end);
    const items = built.items.filter((item) => item.complete || item.insert !== typedToken);
    if (items.length === 0 && built.emptyText === undefined) return null;
    return { ...built, items };
  });

  // Like the tag picker: as soon as something is typed for the part under the
  // caret, the first row is the one Enter takes; before that nothing is, so
  // Enter in a freshly opened menu never inserts a row nobody chose. Writable
  // derived: the arrow keys reassign it until the menu changes again.
  let activeIndex = $derived(menu !== null && menu.items.length > 0 && token.typed !== '' ? 0 : -1);

  const activeId = $derived(
    menu !== null && activeIndex >= 0 && activeIndex < menu.items.length
      ? `${listboxId}-${activeIndex}`
      : undefined
  );

  // The operators menu carries the syntax tip; a list of names or dates is
  // short work and gets none.
  const showGuide = $derived(menu?.kind === 'operators' && token.key === null);

  function syncCaret() {
    if (!searchInputEl) return;
    caret = searchInputEl.selectionStart ?? searchInputEl.value.length;
  }

  function handleSearchInput(e: Event) {
    const el = e.target as HTMLInputElement;
    searchInput = el.value;
    caret = el.selectionStart ?? el.value.length;
    dismissed = false;
  }

  async function placeCaret(position: number) {
    caret = position;
    await tick();
    if (!searchInputEl) return;
    searchInputEl.focus();
    searchInputEl.setSelectionRange(position, position);
    // focus() reports the caret where the browser put it; this is where it is now.
    caret = position;
  }

  function pick(item: SearchSuggestion) {
    const next = replaceCaretToken(searchInput, token, item.insert, { complete: item.complete });
    searchInput = next.value;
    explicit = false;
    dismissed = false;
    void placeCaret(next.caret);
  }

  /**
   * Put an operator into the box from outside (the "Search options" list of
   * the empty search view) and leave the caret behind it, so `tag:` goes
   * straight on to the tag names.
   */
  export function insertSuggestion(item: SearchSuggestion) {
    const end = { start: searchInput.length, end: searchInput.length };
    const lead = searchInput && !/\s$/.test(searchInput) ? ' ' : '';
    const next = replaceCaretToken(searchInput, end, lead + item.insert, {
      complete: item.complete
    });
    searchInput = next.value;
    explicit = false;
    dismissed = false;
    focused = true;
    void placeCaret(next.caret);
  }

  /** The options button: start a new term at the end and offer the operators. */
  function toggleOptions() {
    if (menu?.kind === 'operators' && explicit) {
      explicit = false;
      dismissed = true;
      return;
    }
    if (searchInput && !/\s$/.test(searchInput)) searchInput += ' ';
    explicit = true;
    dismissed = false;
    focused = true;
    void placeCaret(searchInput.length);
  }

  function moveActive(delta: number) {
    if (!menu || menu.items.length === 0) return;
    const count = menu.items.length;
    activeIndex = activeIndex < 0 ? (delta > 0 ? 0 : count - 1) : (activeIndex + delta + count) % count;
    void tick().then(() => {
      rootEl
        ?.querySelector(`[data-suggestion-index="${activeIndex}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    });
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!menu) {
        if (e.key === 'ArrowUp') return;
        // Ask for the operators at the caret; if the word under it cannot
        // start one, the key keeps its usual meaning.
        syncCaret();
        explicit = true;
        dismissed = false;
        if (!menu) {
          explicit = false;
          return;
        }
        e.preventDefault();
        return;
      }
      e.preventDefault();
      moveActive(e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (!menu) return;
    if (e.key === 'Escape') {
      // Only the menu closes: the query stays, and so does whatever else
      // listens for Escape (the list's selection mode).
      e.preventDefault();
      e.stopPropagation();
      dismissed = true;
      explicit = false;
      return;
    }
    if ((e.key === 'Enter' || e.key === 'Tab') && activeIndex >= 0) {
      const item = menu.items[activeIndex];
      if (!item) return;
      e.preventDefault();
      pick(item);
    }
  }

  function closeMenu() {
    focused = false;
    explicit = false;
    dismissed = false;
  }

  function handleFocusOut(e: FocusEvent) {
    if (pressingMenu) return;
    const next = e.relatedTarget as Node | null;
    if (next && rootEl?.contains(next)) return;
    closeMenu();
  }

  // A touch inside the menu can blur the input without a focusout that closes
  // it (see `pressingMenu`); a press anywhere else then has to.
  function handleWindowPointerDown(e: PointerEvent) {
    if (!focused || rootEl?.contains(e.target as Node)) return;
    if (document.activeElement !== searchInputEl) closeMenu();
  }

  function clearSearch() {
    searchInput = '';
    searchInContent = false;
    caret = 0;
  }

  function toggleSearchInContent() {
    searchInContent = !searchInContent;
  }
</script>

<svelte:window onpointerdown={handleWindowPointerDown} />

<!-- Mobile: px-4 + mt-2 places search in the unified app-bar/meta spacing rhythm;
     desktop keeps the previous compact px-3 with no top margin via md:. The
     count/sort toolbar always sits above this box, so the rhythm is identical
     across every list view (including the dedicated search view). -->
<div class="shrink-0 px-4 pb-2 md:px-3 mt-2 md:mt-0">
  <div class="relative" bind:this={rootEl} onfocusout={handleFocusOut}>
    <Search class="absolute inset-s-2.5 top-1/2 h-4 w-4 md:h-3.5 md:w-3.5 -translate-y-1/2 text-muted-foreground" />
    <input
      bind:this={searchInputEl}
      type="text"
      placeholder={$t('notes.search_placeholder')}
      value={searchInput}
      oninput={handleSearchInput}
      onkeydown={handleKeydown}
      onkeyup={syncCaret}
      onclick={syncCaret}
      onselect={syncCaret}
      onfocus={() => {
        focused = true;
        syncCaret();
      }}
      autocomplete="off"
      autocapitalize="off"
      autocorrect="off"
      spellcheck="false"
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={menu !== null}
      aria-controls={menu !== null ? listboxId : undefined}
      aria-activedescendant={activeId}
      class="w-full rounded-md border bg-background py-2.5 md:py-2 ps-8 md:ps-7 text-sm md:text-xs focus:outline-none focus:ring-1 focus:ring-primary
        {searchInput ? 'pe-[4.75rem] md:pe-[3.75rem]' : 'pe-10 md:pe-8'}"
      aria-label={$t('notes.search_placeholder')}
    />
    <div class="absolute inset-e-1 top-1/2 flex -translate-y-1/2 items-center">
      <button
        type="button"
        onmousedown={(e) => e.preventDefault()}
        onclick={toggleOptions}
        class="flex items-center justify-center h-9 w-9 md:h-7 md:w-7 rounded-md transition-colors hover:text-foreground
          {menu?.kind === 'operators' && explicit ? 'text-primary' : 'text-muted-foreground'}"
        aria-label={$t('search_suggest.options_title')}
        title={$t('search_suggest.options_title')}
        aria-haspopup="listbox"
        aria-expanded={menu?.kind === 'operators'}
      >
        <ListFilter class="h-4 w-4 md:h-3.5 md:w-3.5" />
      </button>
      {#if searchInput}
        <button
          type="button"
          onclick={clearSearch}
          class="flex items-center justify-center h-9 w-9 md:h-7 md:w-7 text-muted-foreground hover:text-foreground"
          aria-label={$t('notes.clear_search')}
        >
          <X class="h-4 w-4 md:h-3.5 md:w-3.5" />
        </button>
      {/if}
    </div>

    {#if menu}
      <!-- Suggestions. The input keeps the focus: a press inside the menu must
           not blur it (mousedown), and where it does anyway (touch) the blur
           is ignored until the click has been handled. -->
      <div
        role="presentation"
        class="absolute inset-x-0 top-full z-40 mt-1 max-h-[45dvh] md:max-h-[min(24rem,60dvh)] overflow-y-auto overscroll-contain rounded-md border bg-popover p-1.5 pt-2 text-popover-foreground shadow-md"
        onmousedown={(e) => e.preventDefault()}
        onpointerdown={() => (pressingMenu = true)}
        onpointerup={() => (pressingMenu = false)}
        onpointercancel={() => (pressingMenu = false)}
        onpointerleave={() => (pressingMenu = false)}
      >
        <SearchSuggestionList
          title={menu.title}
          items={menu.items}
          emptyText={menu.emptyText}
          {activeIndex}
          {listboxId}
          {showGuide}
          onpick={pick}
        />
      </div>
    {/if}
  </div>
  {#if searchInput}
    <!-- Mobile: 44px-tall tap targets (HIG minimum) with breathing room from the
         input; desktop keeps the previous compact text-row look via md:. -->
    <div class="mt-0.5 md:mt-1 flex items-center justify-between gap-2">
      <button
        type="button"
        onclick={toggleSearchInContent}
        class="flex min-h-[44px] md:min-h-0 items-center gap-2 md:gap-1 px-1 -mx-1 md:px-0 md:mx-0 text-start text-sm md:text-[0.6875rem] transition-colors
          {searchInContent
          ? 'font-medium text-primary'
          : 'text-muted-foreground hover:text-foreground'}"
      >
        <span
          class="inline-flex h-5 w-5 md:h-3 md:w-3 items-center justify-center rounded border
          {searchInContent
            ? 'border-primary bg-primary text-primary-foreground'
            : 'border-muted-foreground'}"
        >
          {#if searchInContent}✓{/if}
        </span>
        {$t('notes.search_in_content')}
      </button>
      {#if onsavesearch}
        <button
          type="button"
          onclick={onsavesearch}
          class="flex min-h-[44px] md:min-h-0 shrink-0 items-center gap-2 md:gap-1 px-1 -mx-1 md:px-0 md:mx-0 text-sm md:text-[0.6875rem] text-muted-foreground transition-colors hover:text-foreground"
        >
          <Bookmark class="h-5 w-5 md:h-3 md:w-3" />
          {$t('saved_searches.save_button')}
        </button>
      {/if}
    </div>
  {/if}
</div>
