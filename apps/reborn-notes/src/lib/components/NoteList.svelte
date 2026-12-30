<script lang="ts">
  import { onMount, onDestroy, untrack } from 'svelte';
  import { copyText } from '$lib/utils/clipboard';
  import { SvelteSet } from 'svelte/reactivity';
  import {
    ArrowLeft,
    FilePlus,
    FolderPlus,
    FolderSync,
    RefreshCw,
    Trash2,
    Info,
    X,
    Pin,
    PinOff,
    Star,
    StarOff,
    Palette,
    FolderInput,
    RotateCcw,
    Trash,
    ListChecks,
    CheckCheck,
    ListX,
    Rows3,
    LayoutGrid,
    Archive,
    ArchiveRestore
  } from '@lucide/svelte';
  import { exportNoteAsMarkdown } from '$lib/services/export-import.service';
  import * as NoteService from '$lib/services/note.service';
  import { toastStore } from '@reborn/ui';
  import { notesStore, activeNoteId } from '$lib/stores/notes.store';
  import { noteDetailService } from '$lib/services/note-detail.service.svelte';
  import type { NoteListItem } from '$lib/stores/notes.store';
  import { tagsStore } from '$lib/stores/tags.store';
  import { SidebarTrigger } from '@reborn/ui/sidebar';
  import { t } from '$lib/stores/i18n.store';
  import { confirmBeforeDelete } from '$lib/stores/app-settings.store';
  import {
    accountDeleted,
    sessionExpired,
    isInitialSync,
    lastSyncedAt,
    syncError,
    syncProgress
  } from '$lib/stores/sync-status.store';
  import FirstSyncFailedState from './sync/FirstSyncFailedState.svelte';
  import { noteIndex } from '$lib/services/note-index.svelte';
  import { requireActiveSession } from '$lib/utils/require-active-session';
  import { useIsMobile } from '$lib/utils/mediaQuery.svelte';
  import ConfirmDialog from './shared/ConfirmDialog.svelte';
  import AccountRequiredDialog from './shared/AccountRequiredDialog.svelte';
  import { authStore } from '$lib/stores/auth.store';
  import NoteListItemComponent from './notes/NoteListItem.svelte';
  import NoteActionSheet from './notes/NoteActionSheet.svelte';
  import ShareNoteDialog from './notes/ShareNoteDialog.svelte';
  import NoteListSearchBar from './notes/NoteListSearchBar.svelte';
  import SearchSuggestionList from './notes/SearchSuggestionList.svelte';
  import { operatorSuggestions } from '$lib/utils/search-suggestions';
  import NoteListSortMenu from './notes/NoteListSortMenu.svelte';
  import MoveToFolderMenu from './notes/MoveToFolderMenu.svelte';
  import SaveSearchDialog from './notes/SaveSearchDialog.svelte';
  import SavedSearchList from './notes/SavedSearchList.svelte';
  import SavedSearchRow from './notes/SavedSearchRow.svelte';
  import { savedSearchesStore } from '$lib/stores/saved-searches.store';
  import type { SaveScope } from '$lib/utils/search-scope';
  import type { SavedSearchDecrypted } from '@reborn/types';
  import SubfolderList from './SubfolderList.svelte';
  import FolderActionMenu from './sidebar/FolderActionMenu.svelte';
  import FolderGlyph from './folders/FolderGlyph.svelte';
  import type { FolderWithChildren } from '@reborn/types';
  import { foldersStore } from '$lib/stores/folders.store';
  import { syncedFolderConfigs, runFolderSync } from '$lib/services/folder-sync.service';
  import { buildBreadcrumb } from '$lib/utils/folder-helpers';
  import { bulkRun } from '$lib/utils/bulk';
  import { openNoteColorDialog } from '$lib/stores/note-color-dialog.svelte';
  import {
    devicePrefs,
    noteListLayout,
    type NoteListLayout
  } from '$lib/stores/device-prefs.store';
  import ArchivedFolderList from './archive/ArchivedFolderList.svelte';
  import {
    archiveNote,
    archiveNotes,
    restoreNote,
    restoreNotes
  } from '$lib/services/archive-actions';
  import type { ArchiveRoot } from '$lib/utils/archive-scope';

  function findFolderNode(
    nodes: FolderWithChildren[],
    id: string
  ): FolderWithChildren | null {
    for (const n of nodes) {
      if (n.id === id) return n;
      const sub = findFolderNode(n.children ?? [], id);
      if (sub) return sub;
    }
    return null;
  }

  // ── Infinite scroll ────────────────────────────────────────────
  const PAGE_SIZE = 50;
  let visibleCount = $state(PAGE_SIZE);
  let sentinelEl = $state<HTMLDivElement | null>(null);
  let observer: IntersectionObserver | undefined;

  $effect(() => {
    void $notesStore;
    visibleCount = PAGE_SIZE;
  });

  const visibleNotes = $derived($notesStore.slice(0, visibleCount));
  const hasMore = $derived(visibleCount < $notesStore.length);

  function loadMore() {
    if (visibleCount < $notesStore.length) {
      visibleCount += PAGE_SIZE;
    }
  }

  onMount(() => {
    observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) loadMore();
      },
      { rootMargin: '200px' }
    );
  });

  $effect(() => {
    const el = sentinelEl;
    if (el && observer) {
      observer.observe(el);
      return () => observer?.unobserve(el);
    }
  });

  onDestroy(() => observer?.disconnect());

  // ── Share dialog state ─────────────────────────────────────────
  let shareDialogOpen = $state(false);
  let shareNoteId = $state<string | null>(null);
  let shareNoteTitle = $state<string>('');
  // Local-only mode has no server session: sharing can't work, so nudge the
  // user toward an account instead of opening a dialog whose calls would 401.
  let accountRequiredOpen = $state(false);

  async function handleShare(note: NoteListItem, e?: Event) {
    e?.stopPropagation();
    if ($authStore.isLocalOnly) {
      accountRequiredOpen = true;
      return;
    }
    const ok = await requireActiveSession({
      description: $t('share.session_required.create')
    });
    if (!ok) return;
    shareNoteId = note.id;
    shareNoteTitle = note.title ?? '';
    shareDialogOpen = true;
  }

  let {
    activeFolderName = '',
    activeSection = 'all',
    activeFolderId = null,
    isTrash = false,
    isArchive = false,
    archiveRoots = [],
    onArchiveFolderOpen,
    isPeriodic = false,
    showSidebarTrigger = false,
    layoutToggle = false,
    prominentHeader = false,
    autoFocusSearch = false,
    searchOnly = false,
    saveScope = null,
    subfolders = [],
    onselectionchange,
    onback,
    oncreate,
    onSubfolderSelect,
    onSubfolderNewNote,
    onSubfolderNewSubfolder,
    onNewSubfolder,
    onsavedsearchselect
  }: {
    activeFolderName?: string;
    activeSection?: string;
    /** Current folder ID - used to render a breadcrumb under search results from subfolders. */
    activeFolderId?: string | null;
    isTrash?: boolean;
    /** The Archive view: archived notes, with the archived folders listed above them. */
    isArchive?: boolean;
    /** Archived folders to list above the notes (empty once the view is narrowed to one). */
    archiveRoots?: ArchiveRoot[];
    /** Narrow the Archive view to one archived folder. */
    onArchiveFolderOpen?: (root: ArchiveRoot) => void;
    isPeriodic?: boolean;
    showSidebarTrigger?: boolean;
    /**
     * Desktop main area only (#523): show the List / Grid switch and lay the
     * cards out as this device chose. The side panel and the phone never pass
     * it, so they always show the list.
     */
    layoutToggle?: boolean;
    prominentHeader?: boolean;
    autoFocusSearch?: boolean;
    searchOnly?: boolean;
    /** Scope of the current view, composed into the query by the save dialog. */
    saveScope?: SaveScope | null;
    subfolders?: FolderWithChildren[];
    /**
     * Multi-select turned on / off (off also when the list goes away). The
     * phone layout hides its floating "New note" button meanwhile (#541).
     */
    onselectionchange?: (active: boolean) => void;
    onback?: () => void;
    oncreate?: () => void | Promise<void>;
    onSubfolderSelect?: (id: string) => void;
    /** Subfolder row menu: "New note here" / "New subfolder" for that subfolder. */
    onSubfolderNewNote?: (folderId: string) => void;
    onSubfolderNewSubfolder?: (folderId: string) => void;
    /** Only provided when we're inside a specific folder - renders the "new subfolder" icon. */
    onNewSubfolder?: () => void;
    /** Clicking a saved search pinned to the current folder - jumps to the search section. */
    onsavedsearchselect?: (search: SavedSearchDecrypted) => void;
  } = $props();

  const isMobileQuery = useIsMobile();

  // Full folder tree, archived folders included (the default store value
  // leaves them out) - for the folder path of rows in the Archive view.
  const allFolders = foldersStore.all;

  // Grid layout (#523): the same cards in 2-3 columns, by the width of the list
  // (container queries on the scroll box, so a narrow window or a larger text
  // size falls back to fewer columns). Notes keep the list order, row by row.
  const isGrid = $derived(layoutToggle && !isMobileQuery.value && $noteListLayout === 'grid');

  // Pinned notes come first; in the grid the rest starts on a new row, so the
  // pinned group stays a block of its own instead of sharing its last row.
  const firstUnpinnedIndex = $derived(
    isGrid ? visibleNotes.findIndex((n) => !n.is_pinned) : -1
  );

  const LAYOUT_OPTIONS: { value: NoteListLayout; label: string; icon: typeof Rows3 }[] =
    $derived([
      { value: 'list', label: $t('view.list'), icon: Rows3 },
      { value: 'grid', label: $t('view.grid'), icon: LayoutGrid }
    ]);

  let searchInputEl = $state<HTMLInputElement | null>(null);
  // The search bar component, for putting an operator into the box from the
  // "Search options" list of the empty search view.
  let searchBar = $state<ReturnType<typeof NoteListSearchBar> | null>(null);

  // Reset search when Rail section changes
  $effect(() => {
    void activeSection;
    untrack(() => {
      searchInput = '';
      searchInContent = false;
      notesStore.setSearch('');
      notesStore.setSearchInContent(false);
    });
  });

  // Mobile: returning from a note panel to the list should reset search.
  // The list panel stays mounted behind the note (CSS translate), so without
  // this the previous query lingers. Desktop keeps the list visible alongside
  // the note, so there is no "return" event there.
  let prevActiveNoteId: string | null = null;
  $effect(() => {
    const current = $activeNoteId;
    const prev = prevActiveNoteId;
    prevActiveNoteId = current;
    if (isMobileQuery.value && prev !== null && current === null) {
      untrack(() => {
        if (!searchInput && !searchInContent) return;
        searchInput = '';
        searchInContent = false;
        notesStore.setSearch('');
        notesStore.setSearchInContent(false);
      });
    }
  });

  $effect(() => {
    if (autoFocusSearch && searchInputEl) {
      requestAnimationFrame(() => searchInputEl?.focus());
    }
  });

  let menuOpenId = $state<string | null>(null);
  let movingNoteId = $state<string | null>(null);
  let deleteDialogOpen = $state(false);
  let noteToDelete = $state<string | null>(null);
  let permanentDeleteDialogOpen = $state(false);
  let noteToPermanentDelete = $state<string | null>(null);
  let emptyTrashDialogOpen = $state(false);
  let searchInput = $state('');
  let searchInContent = $state(false);
  let noteActionSheetOpen = $state(false);
  let sortSheetOpen = $state(false);
  let moveSheetOpen = $state(false);

  // Sync search state with store
  $effect(() => {
    notesStore.setSearch(searchInput);
  });

  $effect(() => {
    notesStore.setSearchInContent(searchInContent);
  });

  // ── Saved searches ─────────────────────────────────────────────
  let saveSearchDialogOpen = $state(false);
  // Id of a just-saved search, flashed in the saved-searches list so a first-time
  // user sees where the saved view landed. The list only renders on an empty
  // query, so a save also clears the box (see handleSearchSaved) to reveal it.
  let justSavedSearchId = $state<string | null>(null);
  let justSavedResetTimer: ReturnType<typeof setTimeout> | undefined;
  onDestroy(() => clearTimeout(justSavedResetTimer));

  // Searches pinned to the folder being browsed - shown alongside the
  // subfolder cards so a pin made from this very view doesn't "vanish"
  // into the tree (which is the only other place pins render).
  const pinnedSearches = $derived(
    activeFolderId ? $savedSearchesStore.filter((s) => s.folder_id === activeFolderId) : []
  );

  function applySavedSearch(search: SavedSearchDecrypted) {
    searchInput = search.query;
    // Restore the body-search toggle the view was saved with - without it a
    // content-phrase view silently returns a different (usually empty) result
    // set than the one the user saved.
    searchInContent = search.search_in_content;
  }

  function handleSearchSaved(id: string) {
    // Only meaningful in the search section, where the saved-searches list is the
    // empty-query view. Clearing the box drops the user onto that list with the
    // new entry flashed at the top, so it never "vanishes" behind the results.
    // Elsewhere the list isn't shown, so leave the current query untouched.
    if (!searchOnly) return;
    clearSearch();
    justSavedSearchId = id;
    clearTimeout(justSavedResetTimer);
    justSavedResetTimer = setTimeout(() => {
      justSavedSearchId = null;
    }, 2500);
  }

  function onWindowClick() {
    menuOpenId = null;
    // The picker sheet / dialog is portaled outside this list, so a click inside
    // it (the search box, empty space) still reaches the window; the note it
    // moves must survive that until the picker closes.
    if (!moveSheetOpen) movingNoteId = null;
  }

  function clearSearch() {
    searchInput = '';
    searchInContent = false;
    notesStore.setSearch('');
    notesStore.setSearchInContent(false);
  }

  async function handleCreate() {
    if (oncreate) {
      await oncreate();
      return;
    }
    const id = await notesStore.create($t('notes.untitled'));
    activeNoteId.set(id);
  }

  // ── Note action handlers ───────────────────────────────────────

  function handleMenuOpen(noteId: string) {
    menuOpenId = noteId;
    noteActionSheetOpen = true;
  }

  function handleDelete(id: string) {
    menuOpenId = null;
    noteActionSheetOpen = false;
    noteToDelete = id;
    // When confirmation is disabled (#350), delete straight to Trash (recoverable).
    if (!$confirmBeforeDelete) {
      confirmDelete();
      return;
    }
    deleteDialogOpen = true;
  }

  async function confirmDelete() {
    if (noteToDelete) await notesStore.remove(noteToDelete);
    noteToDelete = null;
  }

  function openMoveMenu(id: string) {
    menuOpenId = null;
    noteActionSheetOpen = false;
    // Phone: bottom sheet. Grid: centered dialog, a card is too narrow for the
    // popup anchored to the row (see NoteListItem `onopenmove`).
    if (isMobileQuery.value || isGrid) {
      movingNoteId = id;
      moveSheetOpen = true;
    } else {
      movingNoteId = movingNoteId === id ? null : id;
    }
  }

  // Closing the picker sheet / dialog without a click (Escape) leaves no window
  // click to clear the note; a stale id would pop the row's popup up as soon as
  // the grid switches back to the list.
  let prevMoveSheetOpen = false;
  $effect(() => {
    const open = moveSheetOpen;
    if (prevMoveSheetOpen && !open) {
      untrack(() => {
        movingNoteId = null;
      });
    }
    prevMoveSheetOpen = open;
  });

  async function handleMove(noteId: string, folderId: string | null, e?: Event) {
    e?.stopPropagation();
    movingNoteId = null;
    moveSheetOpen = false;
    await notesStore.move(noteId, folderId);
    if (noteId === $activeNoteId) noteDetailService.folderId = folderId;
  }

  async function handleTogglePin(noteId: string, e?: Event) {
    e?.stopPropagation();
    menuOpenId = null;
    noteActionSheetOpen = false;
    await notesStore.togglePin(noteId);
  }

  async function handleToggleStar(noteId: string, e?: Event) {
    e?.stopPropagation();
    menuOpenId = null;
    noteActionSheetOpen = false;
    await notesStore.toggleStar(noteId);
  }

  function handleOpenColor(noteId: string) {
    menuOpenId = null;
    noteActionSheetOpen = false;
    openNoteColorDialog([noteId]);
  }

  async function handleArchive(noteId: string, e?: Event) {
    e?.stopPropagation();
    menuOpenId = null;
    noteActionSheetOpen = false;
    await archiveNote(noteId);
  }

  async function handleUnarchive(noteId: string, e?: Event) {
    e?.stopPropagation();
    menuOpenId = null;
    noteActionSheetOpen = false;
    await restoreNote(noteId);
  }

  async function handleRestore(noteId: string, e?: Event) {
    e?.stopPropagation();
    menuOpenId = null;
    noteActionSheetOpen = false;
    await notesStore.restore(noteId);
  }

  async function handleExportNote(note: NoteListItem) {
    menuOpenId = null;
    noteActionSheetOpen = false;
    const fullNote = await NoteService.getNote(note.id);
    if (!fullNote) {
      toastStore.error($t('notes.export_failed'));
      return;
    }
    const tagNames = $tagsStore.filter((tg) => note.tags?.includes(tg.id)).map((tg) => tg.name);
    try {
      await exportNoteAsMarkdown(fullNote, tagNames);
    } catch {
      toastStore.error($t('notes.export_failed'));
    }
  }

  async function handleCopyNoteLink(note: NoteListItem) {
    menuOpenId = null;
    noteActionSheetOpen = false;
    const title = note.title || $t('notes.untitled');
    const link = `[${title}](note:${note.id})`;
    if (await copyText(link)) {
      toastStore.success($t('notes.note_link_copied'));
    } else {
      toastStore.error('Failed to copy');
    }
  }

  function handlePermanentDelete(noteId: string) {
    menuOpenId = null;
    noteActionSheetOpen = false;
    noteToPermanentDelete = noteId;
    permanentDeleteDialogOpen = true;
  }

  async function confirmPermanentDelete() {
    if (noteToPermanentDelete) await notesStore.permanentDelete(noteToPermanentDelete);
    noteToPermanentDelete = null;
  }

  // ── Multi-select state ─────────────────────────────────────────
  let selectionMode = $state(false);
  let selectedIds = new SvelteSet<string>();
  // Anchor for shift-click range selection (desktop). Tracks the last toggled id.
  let lastAnchorId = $state<string | null>(null);
  let bulkDeleteDialogOpen = $state(false);
  let bulkPermanentDeleteDialogOpen = $state(false);
  let bulkMoveSheetOpen = $state(false);

  function exitSelectionMode() {
    selectionMode = false;
    selectedIds.clear();
    lastAnchorId = null;
  }

  // Tell the parent; a list that goes away is no longer selecting.
  $effect(() => {
    if (!selectionMode) return;
    untrack(() => onselectionchange?.(true));
    return () => untrack(() => onselectionchange?.(false));
  });

  // Exit selection mode when the view changes (different folder, tag, starred, trash).
  // Tracking these reactive deps via void-references invalidates the effect when the
  // parent passes a different value.
  $effect(() => {
    void activeSection;
    void activeFolderId;
    void isTrash;
    void isArchive;
    // Opening / leaving an archived folder inside the Archive view.
    void archiveRoots.length;
    untrack(() => {
      if (selectionMode || selectedIds.size > 0) exitSelectionMode();
    });
  });

  // Mobile: returning from a note panel to the list also exits selection.
  // Tracks the previous activeNoteId so we only fire on the transition
  // "note open → list" - not on every render where activeNoteId is null
  // (which would re-fire the moment we *enter* selection mode from the list
  // and immediately undo it).
  let prevActiveNoteIdForSelection: string | null = null;
  $effect(() => {
    const current = $activeNoteId;
    const prev = prevActiveNoteIdForSelection;
    prevActiveNoteIdForSelection = current;
    if (isMobileQuery.value && prev !== null && current === null) {
      untrack(() => {
        if (selectionMode) exitSelectionMode();
      });
    }
  });

  function enterSelectionMode(noteId: string) {
    if (!selectionMode) selectionMode = true;
    selectedIds.add(noteId);
    lastAnchorId = noteId;
  }

  function toggleSelectionMode() {
    if (selectionMode) exitSelectionMode();
    else selectionMode = true;
  }

  function toggleSelection(noteId: string, opts?: { shift?: boolean }) {
    if (opts?.shift && lastAnchorId !== null && lastAnchorId !== noteId) {
      // Range from anchor → noteId across the *currently visible* notes.
      const ids = visibleNotes.map((n) => n.id);
      const iA = ids.indexOf(lastAnchorId);
      const iB = ids.indexOf(noteId);
      if (iA !== -1 && iB !== -1) {
        const [lo, hi] = iA < iB ? [iA, iB] : [iB, iA];
        for (let i = lo; i <= hi; i++) selectedIds.add(ids[i]!);
        lastAnchorId = noteId;
        if (!selectionMode) selectionMode = true;
        return;
      }
    }
    if (selectedIds.has(noteId)) {
      selectedIds.delete(noteId);
      if (selectedIds.size === 0) {
        // Empty selection naturally exits the mode - symmetric with delete/move that
        // empties the set.
        selectionMode = false;
        lastAnchorId = null;
      }
    } else {
      selectedIds.add(noteId);
      lastAnchorId = noteId;
      if (!selectionMode) selectionMode = true;
    }
  }

  // Every note of the current list (folder, tag, search...), also the ones not
  // rendered yet: the list renders PAGE_SIZE at a time, and bulk actions work on
  // $notesStore anyway (#525).
  const allSelected = $derived(
    $notesStore.length > 0 &&
      selectedIds.size >= $notesStore.length &&
      $notesStore.every((n) => selectedIds.has(n.id))
  );

  function selectAll() {
    for (const n of $notesStore) selectedIds.add(n.id);
    if ($notesStore.length > 0) {
      if (!selectionMode) selectionMode = true;
      lastAnchorId = $notesStore[$notesStore.length - 1]!.id;
    }
  }

  /** Clears the selection but stays in selection mode, to pick a few after "all". */
  function deselectAll() {
    selectedIds.clear();
    lastAnchorId = null;
  }

  // ── Bulk action helpers ────────────────────────────────────────
  // Selected items are derived from the *visible* notes store so we never operate on
  // stale IDs that have disappeared from the user's current view.
  const selectedItems = $derived($notesStore.filter((n) => selectedIds.has(n.id)));
  const allPinned = $derived(
    selectedItems.length > 0 && selectedItems.every((n) => n.is_pinned)
  );
  const allStarred = $derived(
    selectedItems.length > 0 && selectedItems.every((n) => n.is_starred)
  );

  function reportPartial(total: number, done: number, failed: number) {
    if (failed > 0) {
      toastStore.error(
        $t('notes.multiselect.partial_failure', { values: { done, total, failed } })
      );
    }
  }

  async function bulkPin() {
    const items = selectedItems;
    if (items.length === 0) return;
    // Heuristic: pin all unpinned if any unpinned exist; otherwise unpin all.
    const anyUnpinned = items.some((n) => !n.is_pinned);
    const targets = anyUnpinned
      ? items.filter((n) => !n.is_pinned).map((n) => n.id)
      : items.map((n) => n.id);
    const { done, failed } = await bulkRun(targets, (id) => notesStore.togglePin(id));
    toastStore.success(
      $t(
        anyUnpinned ? 'notes.multiselect.pinned_count' : 'notes.multiselect.unpinned_count',
        { values: { count: done } }
      )
    );
    reportPartial(targets.length, done, failed);
  }

  async function bulkStar() {
    const items = selectedItems;
    if (items.length === 0) return;
    const anyUnstarred = items.some((n) => !n.is_starred);
    const targets = anyUnstarred
      ? items.filter((n) => !n.is_starred).map((n) => n.id)
      : items.map((n) => n.id);
    const { done, failed } = await bulkRun(targets, (id) => notesStore.toggleStar(id));
    toastStore.success(
      $t(
        anyUnstarred ? 'notes.multiselect.starred_count' : 'notes.multiselect.unstarred_count',
        { values: { count: done } }
      )
    );
    reportPartial(targets.length, done, failed);
  }

  async function confirmBulkDelete() {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const { done, failed } = await bulkRun(ids, (id) => notesStore.remove(id));
    toastStore.success($t('notes.multiselect.deleted_count', { values: { count: done } }));
    reportPartial(ids.length, done, failed);
    exitSelectionMode();
  }

  async function bulkRestore() {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const { done, failed } = await bulkRun(ids, (id) => notesStore.restore(id));
    toastStore.success($t('notes.multiselect.restored_count', { values: { count: done } }));
    reportPartial(ids.length, done, failed);
    exitSelectionMode();
  }

  async function confirmBulkPermanentDelete() {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    const { done, failed } = await bulkRun(ids, (id) => notesStore.permanentDelete(id));
    toastStore.success(
      $t('notes.multiselect.permanently_deleted_count', { values: { count: done } })
    );
    reportPartial(ids.length, done, failed);
    exitSelectionMode();
  }

  async function bulkArchive() {
    const ids = selectedItems.map((n) => n.id);
    if (ids.length === 0) return;
    await archiveNotes(ids);
    exitSelectionMode();
  }

  // Archive view. Only notes archived on their own can be restored one by one;
  // a note held by an archived folder comes back with the folder or by moving
  // it out, so it is skipped here and the reason is shown.
  async function bulkUnarchive() {
    const items = selectedItems;
    if (items.length === 0) return;
    const ids = items.filter((n) => n.archive && !n.archive.folderId).map((n) => n.id);
    if (ids.length < items.length) toastStore.info($t('archive.restore_needs_folder'));
    if (ids.length > 0) await restoreNotes(ids);
    exitSelectionMode();
  }

  function openBulkColor() {
    if (selectedIds.size === 0) return;
    // Visible selection only (stale ids that left the view are skipped), like
    // the other bulk actions. The dialog applies the color on pick; the
    // selection stays so the user can see the result.
    openNoteColorDialog(selectedItems.map((n) => n.id));
  }

  function openBulkMove() {
    if (selectedIds.size === 0) return;
    bulkMoveSheetOpen = true;
  }

  async function handleBulkMove(folderId: string | null) {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    bulkMoveSheetOpen = false;
    const { done, failed } = await bulkRun(ids, (id) => notesStore.move(id, folderId));
    if (folderId === null) {
      toastStore.success($t('notes.multiselect.moved_to_root', { values: { count: done } }));
    } else {
      const folderName =
        buildBreadcrumb($foldersStore, folderId).at(-1)?.name ?? '';
      toastStore.success(
        $t('notes.multiselect.moved_to_folder', { values: { count: done, folder: folderName } })
      );
    }
    reportPartial(ids.length, done, failed);
    // Selection naturally empties if moved-out notes drop out of the current view
    // (e.g. moved to another folder). Keep IDs for cases where user is in "All".
    if (selectedItems.length === 0) exitSelectionMode();
  }

  // ── Keyboard shortcuts ─────────────────────────────────────────
  function onWindowKeydown(e: KeyboardEvent) {
    if (!selectionMode) return;
    const target = e.target as HTMLElement | null;
    const inEditableTarget =
      !!target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable);

    if (e.key === 'Escape') {
      e.preventDefault();
      exitSelectionMode();
      return;
    }
    if (inEditableTarget) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selectedIds.size === 0) return;
      e.preventDefault();
      if (isTrash) bulkPermanentDeleteDialogOpen = true;
      else bulkDeleteDialogOpen = true;
      return;
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault();
      selectAll();
    }
  }

  /**
   * Build a breadcrumb for a note relative to the active folder. Used when search
   * is active in a folder view to show notes from subfolders with their location.
   * Empty string when the note is in the active folder itself or breadcrumb does
   * not apply (no active folder, or note has no folder).
   */
  function getRelativeBreadcrumb(noteFolderId: string | undefined): string {
    // Archive view: always the full path. Archived notes come from anywhere in
    // the tree, and the path is how the user tells where one will return to.
    // Read from the full tree - the everyday one leaves archived folders out.
    if (isArchive) {
      if (!noteFolderId) return '';
      return buildBreadcrumb($allFolders, noteFolderId)
        .map((c) => c.name)
        .join(' / ');
    }
    if (!searchInput) return '';
    if (activeFolderId === null || activeFolderId === undefined) return '';
    if (!noteFolderId || noteFolderId === activeFolderId) return '';
    const fullPath = buildBreadcrumb($foldersStore, noteFolderId);
    if (fullPath.length === 0) return '';
    const rootIdx = fullPath.findIndex((c) => c.id === activeFolderId);
    const relative = rootIdx === -1 ? fullPath : fullPath.slice(rootIdx + 1);
    return relative.map((c) => c.name).join(' / ');
  }

  const activeMenuNote = $derived(
    menuOpenId ? ($notesStore.find((n) => n.id === menuOpenId) ?? null) : null
  );
  const movingNote = $derived(
    movingNoteId ? ($notesStore.find((n) => n.id === movingNoteId) ?? null) : null
  );

  // Header button sizing - matches the mobile sidebar header (h-11/h-5) when
  // `prominentHeader` is on, smaller (h-9/h-4) for desktop sidebar panes.
  const headerBtnClass = $derived(prominentHeader ? 'h-11 w-11' : 'h-9 w-9');
  const headerIconClass = $derived(prominentHeader ? 'h-5 w-5' : 'h-4 w-4');

  // Row 2 (count + actions, selection toolbar) always uses the prominent
  // sizing on mobile so the tap targets/icons match drill-in views like
  // Favorites/Trash/Folder. On mobile it sits mt-2 below the app-bar instead of
  // owning a fixed-height band. Row 1 (title) still follows `prominentHeader`.
  const rowTwoProminent = $derived(prominentHeader || isMobileQuery.value);
  const rowTwoBtnClass = $derived(rowTwoProminent ? 'h-11 w-11' : 'h-9 w-9');
  const rowTwoIconClass = $derived(rowTwoProminent ? 'h-5 w-5' : 'h-4 w-4');

  // Narrow rows (text size, issue #511). Both header rows are `@container`s:
  // with a larger interface scale every button grows while the column keeps
  // its px width (on a 360px phone the list beside the icon rail is 19rem at
  // 100% but only 11.5rem at 150%). Container queries in rem follow the root
  // font size, so these thresholds mean "room for N rem of buttons" (measured
  // on the content box, without the row's padding) and stay inactive at 100%
  // wherever the row already fitted. Row 1 rules sit below
  // `activeFolderSyncId` (rowOneSpareClass).
  // Selection toolbar: six buttons, so they get narrower instead of hiding
  // (the height, and so the touch target height, stays), and the row scrolls
  // sideways as the last resort. Needs 18rem at w-11, 15rem at w-9.
  const selectionBtnClass = $derived(
    rowTwoProminent
      ? 'h-11 w-11 @max-[18rem]:w-9 @max-[15rem]:w-7'
      : 'h-9 w-9 @max-[15rem]:w-7'
  );
  // The everyday list has two more buttons than trash / archive (eight with
  // Archive), so its steps start earlier: 23.75rem at w-11, 19.75rem at w-9,
  // 17.75rem at w-8, 15.75rem at w-7.
  const selectionBtnClassWide = $derived(
    rowTwoProminent
      ? 'h-11 w-11 @max-[26rem]:w-9 @max-[22rem]:w-8 @max-[19.5rem]:w-7'
      : 'h-9 w-9 @max-[23rem]:w-8 @max-[20rem]:w-7'
  );
  const toolbarBtnClass = $derived(
    isTrash || isArchive ? selectionBtnClass : selectionBtnClassWide
  );

  // ── Active folder action menu + inline rename ─────────────────
  const activeFolder = $derived<FolderWithChildren | null>(
    activeFolderId ? findFolderNode($foldersStore, activeFolderId) : null
  );

  // Sync marker in the folder header: a synced folder gets a clickable glyph
  // (link is by folder id, so it follows renames). Tapping runs a manual sync.
  const activeFolderSyncId = $derived(
    activeFolder ? ($syncedFolderConfigs.get(activeFolder.id) ?? null) : null
  );
  let syncingActiveFolder = $state(false);

  // Row 1 on a narrow row (see "Narrow rows" above): New note here / New
  // subfolder go first (both are in the folder menu), then the decorative
  // folder glyph (below 11rem). The row needs ~13.75rem of content, ~16.75rem
  // with the sync button (mobile, h-11 buttons); desktop needs ~14rem.
  const rowOneSpareClass = $derived(
    prominentHeader
      ? activeFolderSyncId
        ? '@max-[17rem]:hidden'
        : '@max-[14rem]:hidden'
      : '@max-[14.25rem]:hidden'
  );

  async function handleActiveFolderSync() {
    if (!activeFolderSyncId || syncingActiveFolder) return;
    syncingActiveFolder = true;
    try {
      await runFolderSync('manual', activeFolderSyncId);
      toastStore.success($t('folders.sync_done'));
    } finally {
      syncingActiveFolder = false;
    }
  }

  let editingFolderName = $state('');
  let editingActiveFolder = $state(false);
  let editFolderInputEl = $state<HTMLInputElement | undefined>(undefined);

  function startActiveFolderRename() {
    if (!activeFolder) return;
    editingFolderName = activeFolder.name;
    editingActiveFolder = true;
    setTimeout(() => editFolderInputEl?.select(), 0);
  }

  async function commitActiveFolderRename() {
    if (!editingActiveFolder || !activeFolder) return;
    const trimmed = editingFolderName.trim();
    if (trimmed && trimmed !== activeFolder.name) {
      await foldersStore.rename(activeFolder.id, trimmed);
    }
    editingActiveFolder = false;
  }

  function cancelActiveFolderRename() {
    editingActiveFolder = false;
  }

  // Exit rename mode when the active folder changes (navigation away).
  $effect(() => {
    void activeFolderId;
    untrack(() => {
      if (editingActiveFolder) editingActiveFolder = false;
    });
  });
</script>

<svelte:window onclick={onWindowClick} onkeydown={onWindowKeydown} />

<div class="flex h-full flex-col">
  <!-- Panel header (hidden in searchOnly mode). Two rows:
       row 1 = back + folder name + (in folder view) new-subfolder
       row 2 = note count + actions, OR selection toolbar when multi-select is on. -->
  {#if !searchOnly}
    <!-- Row 1: title + folder-level action. Stays visible during selection.
         prominentHeader = this row owns the top of the mobile screen, so it
         also takes the iOS notch inset; min-h grows by the same amount so the
         content keeps its full 3.5rem box (env() is 0 elsewhere). -->
    <div
      class="@container shrink-0 items-center gap-1 {prominentHeader
        ? 'flex min-h-[calc(3.5rem+env(safe-area-inset-top,0px))] px-4 pt-[env(safe-area-inset-top,0px)]'
        : `hidden h-10 md:flex ${onback ? 'px-3' : 'px-5'}`}"
    >
      {#if onback}
        <button
          type="button"
          onclick={onback}
          class="flex {headerBtnClass} shrink-0 items-center justify-center rounded-md text-sidebar-foreground
         hover:bg-sidebar-accent transition-colors"
          aria-label={$t('nav.back')}
        >
          <ArrowLeft class={headerIconClass} />
        </button>
      {/if}
      {#if showSidebarTrigger}
        <SidebarTrigger class="md:hidden -ms-1 shrink-0" />
      {/if}
      <!-- Only for a folder with a chosen color/icon: an uncustomized folder
           keeps the plain title it always had. -->
      {#if activeFolder && !editingActiveFolder && !activeFolder.decrypt_failed && (activeFolder.color || activeFolder.icon)}
        <FolderGlyph
          color={activeFolder.color}
          icon={activeFolder.icon}
          class="me-1 {prominentHeader ? 'h-5 w-5 @max-[11rem]:hidden' : 'h-4 w-4'}"
        />
      {/if}
      {#if editingActiveFolder && activeFolder}
        <input
          bind:this={editFolderInputEl}
          bind:value={editingFolderName}
          class="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-sm caret-primary focus:outline-none focus:ring-1 focus:ring-primary"
          onkeydown={(e) => {
            if (e.key === 'Enter') commitActiveFolderRename();
            if (e.key === 'Escape') cancelActiveFolderRename();
          }}
          onblur={commitActiveFolderRename}
        />
      {:else if prominentHeader}
        <!-- Mobile app-bar title: single shared token across all views (logo
             stands in for All Notes; see +page.svelte). -->
        <h1 class="min-w-0 flex-1 truncate text-xl font-semibold tracking-tight">
          {activeFolderName}
        </h1>
      {:else}
        <span class="min-w-0 flex-1 truncate text-sm font-normal">{activeFolderName}</span>
      {/if}

      {#if activeFolderSyncId && !editingActiveFolder}
        <button
          type="button"
          onclick={handleActiveFolderSync}
          disabled={syncingActiveFolder}
          title={$t('folders.synced_folder')}
          aria-label={$t('folders.sync_now')}
          class="flex {headerBtnClass} shrink-0 items-center justify-center rounded-md text-primary transition-colors hover:bg-accent disabled:opacity-60"
        >
          {#if syncingActiveFolder}
            <RefreshCw class="{headerIconClass} animate-spin" />
          {:else}
            <FolderSync class={headerIconClass} />
          {/if}
        </button>
      {/if}

      {#if activeFolder}
        <button
          type="button"
          onclick={handleCreate}
          title={$t('folders.new_note_here')}
          aria-label={$t('folders.new_note_here')}
          class="flex {headerBtnClass} {rowOneSpareClass} shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          <FilePlus class={headerIconClass} />
        </button>
      {/if}

      {#if onNewSubfolder}
        <button
          type="button"
          onclick={onNewSubfolder}
          title={$t('folders.new_subfolder')}
          aria-label={$t('folders.new_subfolder')}
          class="flex {headerBtnClass} {activeFolder ? rowOneSpareClass : ''} shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          <FolderPlus class={headerIconClass} />
        </button>
      {/if}

      {#if activeFolder}
        <FolderActionMenu
          folder={activeFolder}
          buttonClass={headerBtnClass}
          iconClass={headerIconClass}
          onNewNote={handleCreate}
          onNewSubfolder={onNewSubfolder}
          onStartRename={startActiveFolderRename}
          onAfterDelete={onback}
        />
      {/if}
    </div>
    {@render listToolbar()}
  {/if}

  <!-- Row 2: count + per-list actions; swaps to the selection toolbar in
       multi-select. Folder/all views render it under the title; the dedicated
       search view renders it above the search box (same order) so bulk actions
       (move/pin/star/delete) reach search results too (#374). -->
  {#snippet listToolbar()}
    {#if selectionMode}
      <div
        class="@container flex shrink-0 items-center gap-1 overflow-x-auto {rowTwoProminent
          ? 'mt-2 px-4'
          : `h-10 ${onback ? 'px-3' : 'px-5'}`}"
        role="toolbar"
        aria-label={$t('notes.multiselect.count', { values: { count: selectedIds.size } })}
      >
        <button
          type="button"
          onclick={exitSelectionMode}
          class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent transition-colors"
          aria-label={$t('notes.multiselect.exit')}
          title={$t('notes.multiselect.exit')}
        >
          <X class={rowTwoIconClass} />
        </button>
        <span class="min-w-0 flex-1 truncate text-sm font-medium">
          {$t('notes.multiselect.count', { values: { count: selectedIds.size } })}
        </span>

        <button
          type="button"
          onclick={allSelected ? deselectAll : selectAll}
          disabled={$notesStore.length === 0}
          class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors disabled:pointer-events-none disabled:opacity-40"
          aria-label={allSelected
            ? $t('notes.multiselect.deselect_all')
            : $t('notes.multiselect.select_all')}
          title={allSelected
            ? $t('notes.multiselect.deselect_all')
            : $t('notes.multiselect.select_all')}
        >
          {#if allSelected}
            <ListX class={rowTwoIconClass} />
          {:else}
            <CheckCheck class={rowTwoIconClass} />
          {/if}
        </button>

        {#if isTrash}
          <button
            type="button"
            onclick={bulkRestore}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={$t('notes.multiselect.restore_all')}
            title={$t('notes.multiselect.restore_all')}
          >
            <RotateCcw class={rowTwoIconClass} />
          </button>
          <button
            type="button"
            onclick={() => (bulkPermanentDeleteDialogOpen = true)}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-destructive hover:bg-destructive/10 transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={$t('notes.multiselect.permanent_delete_all')}
            title={$t('notes.multiselect.permanent_delete_all')}
          >
            <Trash class={rowTwoIconClass} />
          </button>
        {:else if isArchive}
          <button
            type="button"
            onclick={bulkUnarchive}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={$t('archive.restore')}
            title={$t('archive.restore')}
          >
            <ArchiveRestore class={rowTwoIconClass} />
          </button>
          <button
            type="button"
            onclick={openBulkMove}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={$t('notes.multiselect.move_all')}
            title={$t('notes.multiselect.move_all')}
          >
            <FolderInput class={rowTwoIconClass} />
          </button>
          <button
            type="button"
            onclick={() => (bulkDeleteDialogOpen = true)}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-destructive hover:bg-destructive/10 transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={$t('notes.multiselect.delete_all')}
            title={$t('notes.multiselect.delete_all')}
          >
            <Trash2 class={rowTwoIconClass} />
          </button>
        {:else}
          <button
            type="button"
            onclick={bulkPin}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={allPinned
              ? $t('notes.multiselect.unpin_all')
              : $t('notes.multiselect.pin_all')}
            title={allPinned
              ? $t('notes.multiselect.unpin_all')
              : $t('notes.multiselect.pin_all')}
          >
            {#if allPinned}
              <PinOff class={rowTwoIconClass} />
            {:else}
              <Pin class={rowTwoIconClass} />
            {/if}
          </button>
          <button
            type="button"
            onclick={bulkStar}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={allStarred
              ? $t('notes.multiselect.unstar_all')
              : $t('notes.multiselect.star_all')}
            title={allStarred
              ? $t('notes.multiselect.unstar_all')
              : $t('notes.multiselect.star_all')}
          >
            {#if allStarred}
              <StarOff class={rowTwoIconClass} />
            {:else}
              <Star class={rowTwoIconClass} />
            {/if}
          </button>
          <button
            type="button"
            onclick={openBulkColor}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={$t('notes.multiselect.color_all')}
            title={$t('notes.multiselect.color_all')}
          >
            <Palette class={rowTwoIconClass} />
          </button>
          <button
            type="button"
            onclick={openBulkMove}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={$t('notes.multiselect.move_all')}
            title={$t('notes.multiselect.move_all')}
          >
            <FolderInput class={rowTwoIconClass} />
          </button>
          <button
            type="button"
            onclick={bulkArchive}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={$t('archive.action')}
            title={$t('archive.action')}
          >
            <Archive class={rowTwoIconClass} />
          </button>
          <button
            type="button"
            onclick={() => (bulkDeleteDialogOpen = true)}
            disabled={selectedIds.size === 0}
            class="flex {toolbarBtnClass} shrink-0 items-center justify-center rounded-md text-destructive hover:bg-destructive/10 transition-colors disabled:pointer-events-none disabled:opacity-40"
            aria-label={$t('notes.multiselect.delete_all')}
            title={$t('notes.multiselect.delete_all')}
          >
            <Trash2 class={rowTwoIconClass} />
          </button>
        {/if}
      </div>
    {:else}
      <div
        class="flex shrink-0 items-center gap-1 {rowTwoProminent
          ? 'mt-2 px-4'
          : `h-10 ps-5 ${onback ? 'pe-3' : 'pe-5'}`}"
      >
        <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {$t('notes.notes_count', { values: { count: $notesStore.length } })}
        </span>

        {#if $notesStore.length > 0}
          <button
            type="button"
            onclick={toggleSelectionMode}
            title={$t('notes.multiselect.enter')}
            aria-label={$t('notes.multiselect.enter')}
            class="flex {rowTwoBtnClass} shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            <ListChecks class={rowTwoIconClass} />
          </button>
        {/if}

        <!-- Trash and archive have a fixed order (archive: newest archived first). -->
        {#if !isTrash && !isArchive}
          <NoteListSortMenu bind:sortSheetOpen prominent={rowTwoProminent} />
        {/if}

        {#if layoutToggle && !isMobileQuery.value}
          <div
            class="ms-1 flex shrink-0 items-center gap-0.5 rounded-md border p-0.5"
            role="group"
            aria-label={$t('view.title')}
          >
            {#each LAYOUT_OPTIONS as { value, label, icon: Icon } (value)}
              {@const active = $noteListLayout === value}
              <button
                type="button"
                onclick={() => devicePrefs.setNoteListLayout(value)}
                title={label}
                aria-label={label}
                aria-pressed={active}
                class="flex h-7 w-7 items-center justify-center rounded transition-colors {active
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-accent/50 hover:text-accent-foreground'}"
              >
                <Icon class="h-4 w-4" />
              </button>
            {/each}
          </div>
        {/if}

        {#if isTrash}
          <button
            type="button"
            onclick={() => {
              emptyTrashDialogOpen = true;
            }}
            disabled={$notesStore.length === 0}
            title={$t('trash.empty_trash')}
            aria-label={$t('trash.empty_trash')}
            class="flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-destructive transition-colors hover:bg-destructive/10 disabled:pointer-events-none disabled:opacity-40"
          >
            <Trash2 class="h-3.5 w-3.5" />
            {$t('trash.empty_trash')}
          </button>
        {/if}
      </div>
    {/if}
  {/snippet}

  <!-- Search view has no panel header, so the count + selection toolbar ride
       above the search box - same toolbar-over-filter order as every other
       list view. Always rendered in search mode (even at 0 matches, where it
       reads "0 notes", like an empty folder) so the search box keeps a fixed
       row and never jumps as results appear or disappear. -->
  {#if searchOnly}
    {@render listToolbar()}
  {/if}

  <!-- Search bar. No save affordance in trash or archive: neither bucket has a
       query operator, so a saved view could never reproduce such a result. -->
  <NoteListSearchBar
    bind:this={searchBar}
    bind:searchInput
    bind:searchInContent
    bind:searchInputEl
    onsavesearch={isTrash || isArchive ? undefined : () => (saveSearchDialogOpen = true)}
    scopeFolderId={isArchive ? null : (activeFolderId ?? null)}
    archive={isArchive}
    optionsInPanel={searchOnly}
  />

  <!-- Trash retention notice: trashed notes are auto-purged after 30 days
       (cleanTrash(30) in hooks.client.ts). Pinned above the list so the policy
       is visible whether trash is full or empty. -->
  {#if isTrash}
    <!-- Mobile keeps the lineless header system (no border); desktop retains its
         existing divider via md:border-b. py-2 + the list's py-1 gives the same
         info-bar -> first card rhythm as search -> first card elsewhere. -->
    <div
      class="flex items-start gap-1.5 px-4 py-2 text-[0.6875rem] leading-snug text-muted-foreground md:border-b"
    >
      <Info class="mt-px h-3.5 w-3.5 shrink-0" />
      <span>{$t('trash.auto_delete_notice', { values: { days: 30 } })}</span>
    </div>
  {/if}

  <!-- Archive notice: what the archive is, in one line, same slot and look as
       the trash notice above. -->
  {#if isArchive}
    <div
      class="flex items-start gap-1.5 px-4 py-2 text-[0.6875rem] leading-snug text-muted-foreground md:border-b"
    >
      <Info class="mt-px h-3.5 w-3.5 shrink-0" />
      <span>{$t('archive.notice')}</span>
    </div>
  {/if}

  <!-- Notes list -->
  <!-- pb: room for the phone's floating "New note" button (0 when it is not shown) -->
  <div
    class="flex-1 overflow-y-auto px-3 pb-[var(--rn-fab-clearance,0px)] {isGrid
      ? '@container'
      : ''}"
  >
    {#if !searchInput && !searchOnly}
      <!-- Pinned searches ABOVE the subfolders: they aggregate the whole
           subtree (lenses over everything below), and the short curated list
           stays above the fold even when the folder has many subfolders. -->
      {#if pinnedSearches.length > 0}
        <div class="mb-3 flex flex-col gap-1">
          <h2 class="px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {$t('saved_searches.title')}
          </h2>
          <ul class="flex flex-col gap-1" role="list">
            {#each pinnedSearches as search (search.id)}
              <SavedSearchRow
                {search}
                context="tree"
                onselect={(s) => onsavedsearchselect?.(s)}
              />
            {/each}
          </ul>
        </div>
      {/if}
      <SubfolderList
        {subfolders}
        parentId={activeFolderId}
        onselect={(id) => onSubfolderSelect?.(id)}
        onnewnote={onSubfolderNewNote}
        onnewsubfolder={onSubfolderNewSubfolder}
      />
      {#if isArchive}
        <ArchivedFolderList roots={archiveRoots} onopen={(root) => onArchiveFolderOpen?.(root)} />
      {/if}
    {/if}
    {#if searchOnly && !searchInput}
      {#if $savedSearchesStore.length > 0}
        <SavedSearchList onselect={applySavedSearch} highlightId={justSavedSearchId} />
      {:else}
        <p class="px-2 pt-3 text-sm text-muted-foreground">{$t('notes.search_hint')}</p>
      {/if}
      <!-- What the box understands besides plain words. Listed here, not in a
           menu over the saved searches: the box is focused the moment this
           view opens. A row puts its operator into the box. -->
      <div class="py-2">
        <SearchSuggestionList
          title={$t('search_suggest.options_title')}
          items={operatorSuggestions($t)}
          showGuide
          onpick={(item) => searchBar?.insertSuggestion(item)}
        />
      </div>
    {:else if $notesStore.length === 0}
      {#if (subfolders.length === 0 && !(isArchive && archiveRoots.length > 0)) || searchInput}
        <div class="px-4 py-8 text-center">
          {#if searchInput}
            <p class="text-sm text-muted-foreground">
              {#if activeFolderId && activeFolderName}
                {$t('notes.no_match_in_folder', {
                  values: { query: searchInput, folder: activeFolderName }
                })}
              {:else}
                {$t('notes.no_match', { values: { query: searchInput } })}
              {/if}
            </p>
            <button
              type="button"
              onclick={clearSearch}
              class="mt-2 text-xs text-primary underline-offset-4 hover:underline"
            >
              {$t('notes.clear_search')}
            </button>
          {:else if isTrash}
            <p class="text-sm text-muted-foreground">{$t('trash.empty_short')}</p>
          {:else if isArchive}
            <p class="text-sm text-muted-foreground">{$t('archive.empty')}</p>
          {:else if $sessionExpired}
            <p class="text-sm text-muted-foreground">
              {$accountDeleted
                ? $t('auth.session.empty_account_deleted')
                : $t('auth.session.empty_no_data')}
            </p>
          {:else if $isInitialSync}
            <p class="text-sm text-muted-foreground">{$t('sync_status.initial.title')}</p>
            {#if $syncProgress && $syncProgress.total > 0}
              <p class="mt-1 text-xs text-muted-foreground/70">
                {$t('sync_status.syncing_progress', {
                  values: { done: $syncProgress.done, total: $syncProgress.total }
                })}
              </p>
            {/if}
          {:else if $syncError && $lastSyncedAt === null && noteIndex.count === 0}
            <!-- The first pull of the session failed, none has succeeded since
                 and this device holds no notes at all: after a sign-in nothing
                 came down, so this is not "No notes yet" (the notes are still
                 on the server). With notes on the device an empty folder is
                 just empty. -->
            <FirstSyncFailedState />
          {:else}
            <p class="text-sm text-muted-foreground">{$t('notes.no_notes_short')}</p>
            <button
              type="button"
              onclick={handleCreate}
              class="mt-2 text-xs text-primary underline-offset-4 hover:underline"
            >
              {$t('notes.create_one')}
            </button>
          {/if}
        </div>
      {/if}
    {:else}
      <ul
        class={isGrid
          ? 'grid grid-cols-1 gap-2 py-1 @min-[32rem]:grid-cols-2 @min-[48rem]:grid-cols-3'
          : 'flex flex-col gap-2 py-1'}
      >
        {#each visibleNotes as note, i (note.id)}
          <NoteListItemComponent
            {note}
            {isTrash}
            {isArchive}
            inGrid={isGrid}
            class={i > 0 && i === firstUnpinnedIndex ? 'col-start-1' : ''}
            onopenmove={isGrid ? openMoveMenu : undefined}
            breadcrumb={getRelativeBreadcrumb(note.folder_id)}
            bind:movingNoteId
            {selectionMode}
            isSelected={selectedIds.has(note.id)}
            onenterselection={() => enterSelectionMode(note.id)}
            ontoggleselect={(opts) => toggleSelection(note.id, opts)}
            onmenuopen={handleMenuOpen}
            onpin={handleTogglePin}
            onstar={handleToggleStar}
            oncolor={handleOpenColor}
            onmove={handleMove}
            onexport={handleExportNote}
            oncopylink={handleCopyNoteLink}
            onshare={handleShare}
            ondelete={handleDelete}
            onrestore={handleRestore}
            onpermanentdelete={handlePermanentDelete}
            onarchive={handleArchive}
            onunarchive={handleUnarchive}
          />
        {/each}
      </ul>
      {#if hasMore}
        <div bind:this={sentinelEl} class="h-8 w-full" aria-hidden="true"></div>
      {/if}
    {/if}
  </div>
</div>

<!-- Mobile: Note action Sheet -->
<NoteActionSheet
  bind:open={noteActionSheetOpen}
  note={activeMenuNote}
  {isTrash}
  onpin={handleTogglePin}
  onstar={handleToggleStar}
  oncolor={handleOpenColor}
  onmove={openMoveMenu}
  onexport={handleExportNote}
  oncopylink={handleCopyNoteLink}
  onshare={(note) => handleShare(note)}
  ondelete={handleDelete}
  onrestore={handleRestore}
  onpermanentdelete={handlePermanentDelete}
  onarchive={handleArchive}
  onunarchive={handleUnarchive}
/>

<!-- Move to folder: bottom sheet on the phone, centered dialog for a grid card
     (forceSheet only matters on desktop; the phone always gets the sheet). -->
{#if isMobileQuery.value || isGrid}
  <MoveToFolderMenu
    selection={movingNoteId
      ? { kind: 'single', id: movingNoteId, currentFolderId: movingNote?.folder_id ?? null }
      : null}
    bind:open={moveSheetOpen}
    forceSheet
    onmove={(folderId, e) => movingNoteId && handleMove(movingNoteId, folderId, e)}
  />
{/if}

<SaveSearchDialog
  bind:open={saveSearchDialogOpen}
  query={searchInput}
  {searchInContent}
  scope={saveScope}
  inSearchSection={searchOnly}
  onsaved={handleSearchSaved}
/>

<ConfirmDialog
  bind:open={deleteDialogOpen}
  title={$t('notes.delete_title')}
  description={$t('notes.delete_desc')}
  confirmText={$t('notes.delete_note')}
  destructive
  onConfirm={confirmDelete}
/>

<ConfirmDialog
  bind:open={permanentDeleteDialogOpen}
  title={$t('notes.perm_delete_title')}
  description={$t('notes.perm_delete_desc')}
  confirmText={$t('notes.perm_delete_confirm')}
  destructive
  onConfirm={confirmPermanentDelete}
/>

<ConfirmDialog
  bind:open={emptyTrashDialogOpen}
  title={$t('trash.empty_trash')}
  description={$t('trash.confirm_empty')}
  confirmText={$t('trash.empty_trash')}
  destructive
  onConfirm={async () => {
    await notesStore.emptyTrash();
  }}
/>

<!-- Bulk: move-to-folder picker (bottom sheet on both desktop and mobile -
     no per-item anchor for an absolute desktop popup) -->
<MoveToFolderMenu
  selection={selectedIds.size > 0
    ? { kind: 'multi', count: selectedIds.size }
    : null}
  bind:open={bulkMoveSheetOpen}
  forceSheet
  onmove={(folderId) => handleBulkMove(folderId)}
  onclose={() => (bulkMoveSheetOpen = false)}
/>

<!-- Bulk: delete confirmation (active view → move to trash) -->
<ConfirmDialog
  bind:open={bulkDeleteDialogOpen}
  title={$t('notes.multiselect.bulk_delete_title', { values: { count: selectedIds.size } })}
  description={$t('notes.multiselect.bulk_delete_desc')}
  confirmText={$t('notes.multiselect.delete_all')}
  destructive
  onConfirm={confirmBulkDelete}
/>

<!-- Bulk: permanent delete confirmation (trash view) -->
<ConfirmDialog
  bind:open={bulkPermanentDeleteDialogOpen}
  title={$t('notes.multiselect.bulk_permanent_delete_title', {
    values: { count: selectedIds.size }
  })}
  description={$t('notes.multiselect.bulk_permanent_delete_desc')}
  confirmText={$t('notes.multiselect.permanent_delete_all')}
  destructive
  onConfirm={confirmBulkPermanentDelete}
/>

{#if shareNoteId}
  <ShareNoteDialog bind:open={shareDialogOpen} noteId={shareNoteId} noteTitle={shareNoteTitle} />
{/if}

<AccountRequiredDialog bind:open={accountRequiredOpen} reason="sharing" />
