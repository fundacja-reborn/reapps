/**
 * What the search box offers under the caret (re/notes).
 *
 * Pure: takes the caret token from `tokenAtCaret` (@reborn/utils), the tags
 * and folders already decrypted in memory, and returns the rows to show. The
 * component (`NoteListSearchBar.svelte`) only renders them and writes the
 * chosen row back into the input.
 *
 * Three kinds of menu:
 *   - `operators`: the operators themselves (`tag:`, `folder:`, `is:starred`,
 *     ...) with one line saying what each one finds;
 *   - names: after `tag:` / `folder:` - the user's tags / folder paths, written
 *     with the quoting the parser needs;
 *   - dates: after `created:` / `modified:` - the keywords, the usual relative
 *     ranges and the date formats with today's date as the example.
 *
 * Nothing leaves the device: the names come from the same in-memory stores the
 * sidebar renders, and a suggestion is only text put into the search box.
 */
import type { FolderWithChildren, TagDecrypted } from '@reborn/types';
import { foldSearchText, quoteOperatorValue, type CaretToken } from '@reborn/utils';

export type SuggestionIcon =
  | 'tag'
  | 'folder'
  | 'star'
  | 'pin'
  | 'link'
  | 'no-tag'
  | 'no-folder'
  | 'created'
  | 'modified'
  | 'date';

export interface SearchSuggestion {
  /** Stable key within one menu. */
  id: string;
  /** Text that replaces the token under the caret (the negating `-` included). */
  insert: string;
  /**
   * true: the token is finished, a space follows. false: more is to come - an
   * operator waiting for its value, a date the user will most likely edit.
   */
  complete: boolean;
  icon: SuggestionIcon;
  /** Query syntax, shown in monospace and left-to-right: `tag:`, `<7d`. */
  code?: string;
  /** The user's own text (a tag name, a folder path) - rendered in `<bdi>`. */
  name?: string;
  /** Translated line saying what the row finds. */
  description?: string;
}

export interface SuggestionMenu {
  kind: 'operators' | 'tags' | 'folders' | 'dates';
  /** Translated heading. */
  title: string;
  items: SearchSuggestion[];
  /** Shown instead of rows when a name menu has nothing that matches. */
  emptyText?: string;
}

/** Translation lookup (`$t` of svelte-i18n has this shape). */
export type Translate = (key: string) => string;

export interface SuggestionInput {
  token: CaretToken;
  /** The whole query is empty (or only whitespace). */
  queryEmpty: boolean;
  /**
   * The user asked for the operators (the options button, Arrow Down). Without
   * it they show only for an empty query, so that plain words typed into the
   * box never open a menu.
   */
  explicit: boolean;
  tags: TagDecrypted[];
  folders: FolderWithChildren[];
  /**
   * Folder whose view the search runs in. Search there covers that folder and
   * its subfolders, so only those are worth offering. Null: every folder.
   */
  scopeFolderId?: string | null;
  now: Date;
  t: Translate;
}

interface OperatorDef {
  id: string;
  code: string;
  complete: boolean;
  icon: SuggestionIcon;
  descriptionKey: string;
}

/** Operators that exist in re/notes, in the order they are offered. */
const OPERATORS: readonly OperatorDef[] = [
  { id: 'tag', code: 'tag:', complete: false, icon: 'tag', descriptionKey: 'tag' },
  { id: 'folder', code: 'folder:', complete: false, icon: 'folder', descriptionKey: 'folder' },
  { id: 'is-starred', code: 'is:starred', complete: true, icon: 'star', descriptionKey: 'is_starred' },
  { id: 'is-pinned', code: 'is:pinned', complete: true, icon: 'pin', descriptionKey: 'is_pinned' },
  { id: 'has-link', code: 'has:link', complete: true, icon: 'link', descriptionKey: 'has_link' },
  { id: 'no-tag', code: 'no:tag', complete: true, icon: 'no-tag', descriptionKey: 'no_tag' },
  { id: 'no-folder', code: 'no:folder', complete: true, icon: 'no-folder', descriptionKey: 'no_folder' },
  { id: 'created', code: 'created:', complete: false, icon: 'created', descriptionKey: 'created' },
  { id: 'modified', code: 'modified:', complete: false, icon: 'modified', descriptionKey: 'modified' }
];

/** Keys whose values are a short fixed list, served from `OPERATORS`. */
const FLAG_KEYS: ReadonlySet<string> = new Set(['is', 'has', 'no']);
const DATE_KEYS: ReadonlySet<string> = new Set(['created', 'modified']);

/** A menu that long is a list to scroll, not a suggestion. */
const MAX_NAME_ROWS = 50;

/** The operators as rows, for the list shown when the search view is empty. */
export function operatorSuggestions(t: Translate): SearchSuggestion[] {
  return OPERATORS.map((op) => toOperatorRow(op, false, t));
}

/**
 * The menu for the caret position, or null when there is nothing to offer
 * (a plain word, a quoted phrase, an operator of another app).
 */
export function buildSearchSuggestions(input: SuggestionInput): SuggestionMenu | null {
  const { token, t } = input;

  if (token.key === null) {
    // A quoted phrase is text by definition.
    if (token.quoted) return null;
    if (!input.explicit && !(input.queryEmpty && token.typed === '')) return null;
    const prefix = token.typed.toLowerCase();
    const items = OPERATORS.filter((op) => op.code.startsWith(prefix)).map((op) =>
      toOperatorRow(op, token.negated, t)
    );
    if (items.length === 0) return null;
    return {
      kind: 'operators',
      title: t(token.negated ? 'search_suggest.exclude_title' : 'search_suggest.options_title'),
      items
    };
  }

  if (token.key === 'tag') return tagMenu(input);
  if (token.key === 'folder') return folderMenu(input);

  if (FLAG_KEYS.has(token.key)) {
    const prefix = `${token.key}:${token.typed.toLowerCase()}`;
    const items = OPERATORS.filter((op) => op.complete && op.code.startsWith(prefix)).map((op) =>
      toOperatorRow(op, token.negated, t)
    );
    if (items.length === 0) return null;
    return {
      kind: 'operators',
      title: t(token.negated ? 'search_suggest.exclude_title' : 'search_suggest.options_title'),
      items
    };
  }

  if (DATE_KEYS.has(token.key)) return dateMenu(input, token.key);

  return null;
}

function toOperatorRow(op: OperatorDef, negated: boolean, t: Translate): SearchSuggestion {
  const code = (negated ? '-' : '') + op.code;
  return {
    id: op.id,
    insert: code,
    complete: op.complete,
    icon: op.icon,
    code,
    description: t(`search_suggest.op.${op.descriptionKey}`)
  };
}

/**
 * Rank a name against what is typed: 0 = exact, 1 = starts with it, 2 = a
 * later word starts with it, 3 = contains it, -1 = no match. Folded the way
 * search itself folds text, so Arabic matches on its base letters here too.
 */
function rankName(name: string, typed: string): number {
  if (!typed) return 1;
  const haystack = foldSearchText(name);
  const needle = foldSearchText(typed);
  if (!needle) return 1;
  if (haystack === needle) return 0;
  if (haystack.startsWith(needle)) return 1;
  const idx = haystack.indexOf(needle);
  if (idx === -1) return -1;
  const before = haystack[idx - 1];
  return before === ' ' || before === '/' || before === '-' || before === '_' ? 2 : 3;
}

function byRankThenName<T extends { rank: number; name: string }>(a: T, b: T): number {
  return a.rank - b.rank || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}

function tagMenu({ token, tags, t }: SuggestionInput): SuggestionMenu {
  const prefix = token.negated ? '-tag:' : 'tag:';
  const items = tags
    .map((tag) => ({ tag, name: tag.name, value: quoteOperatorValue(tag.name) }))
    // No name (undecryptable row) or a name the grammar cannot express.
    .filter((row) => row.value !== null && !row.tag.decrypt_failed)
    .map((row) => ({ ...row, rank: rankName(row.name, token.typed) }))
    .filter((row) => row.rank !== -1)
    .sort(byRankThenName)
    .slice(0, MAX_NAME_ROWS)
    .map(
      (row): SearchSuggestion => ({
        id: row.tag.id,
        insert: prefix + row.value,
        complete: true,
        icon: 'tag',
        name: row.name
      })
    );
  return {
    kind: 'tags',
    title: t('tags.title'),
    items,
    // Nothing typed and still nothing to list: there are no tags at all.
    emptyText: t(token.typed === '' ? 'tags.no_tags_yet' : 'tags.no_matching')
  };
}

interface FolderPath {
  id: string;
  /** Names from the top level down, joined with `/` - what `folder:` takes. */
  path: string;
  /** The folder's own name, for ranking: typing "act" should find `Projects/Active`. */
  leaf: string;
}

function collectFolderPaths(
  nodes: FolderWithChildren[],
  trail: string[],
  out: FolderPath[],
  /** Collect only below this folder; null collects everything. */
  scopeFolderId: string | null,
  inScope: boolean
): void {
  for (const node of nodes) {
    // An undecryptable folder has no name to put in a path.
    const name = node.name.trim();
    const path = [...trail, name];
    if (inScope && name) out.push({ id: node.id, path: path.join('/'), leaf: name });
    if (node.children?.length) {
      collectFolderPaths(
        node.children,
        path,
        out,
        scopeFolderId,
        inScope || node.id === scopeFolderId
      );
    }
  }
}

function folderMenu({ token, folders, scopeFolderId, t }: SuggestionInput): SuggestionMenu {
  const prefix = token.negated ? '-folder:' : 'folder:';
  const paths: FolderPath[] = [];
  const scope = scopeFolderId ?? null;
  collectFolderPaths(folders, [], paths, scope, scope === null);

  const items = paths
    .map((p) => ({ ...p, name: p.path, value: quoteOperatorValue(p.path) }))
    .filter((row) => row.value !== null)
    .map((row) => {
      // The folder's own name counts first, the rest of the path second.
      const leafRank = rankName(row.leaf, token.typed);
      const pathRank = rankName(row.path, token.typed);
      const rank = leafRank !== -1 ? leafRank : pathRank === -1 ? -1 : pathRank + 3;
      return { ...row, rank };
    })
    .filter((row) => row.rank !== -1)
    .sort(byRankThenName)
    .slice(0, MAX_NAME_ROWS)
    .map(
      (row): SearchSuggestion => ({
        id: row.id,
        insert: prefix + row.value,
        complete: true,
        icon: 'folder',
        name: row.path
      })
    );
  const nothingToList = scope === null ? 'folders.no_folders_short' : 'notes.folder_no_subfolders';
  return {
    kind: 'folders',
    title: t('folders.title'),
    items,
    emptyText: t(token.typed === '' ? nothingToList : 'notes.folder_no_results')
  };
}

/** `YYYY-MM-DD` in local time - the only date format the operators read. */
function isoDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function dateMenu({ token, now, t }: SuggestionInput, key: string): SuggestionMenu | null {
  const today = isoDay(now);
  const monthStart = isoDay(new Date(now.getFullYear(), now.getMonth(), 1));
  // `complete: false` rows are formats: today's date stands in as the example
  // and the caret stays behind it, ready to be edited.
  const rows: { value: string; labelKey: string; complete: boolean }[] = [
    { value: 'today', labelKey: 'today', complete: true },
    { value: 'yesterday', labelKey: 'yesterday', complete: true },
    { value: '<7d', labelKey: 'last_7_days', complete: true },
    { value: '<30d', labelKey: 'last_30_days', complete: true },
    { value: '>30d', labelKey: 'older_30_days', complete: true },
    { value: today, labelKey: 'on_day', complete: false },
    { value: `>${today}`, labelKey: 'after_day', complete: false },
    { value: `<${today}`, labelKey: 'before_day', complete: false },
    { value: `${monthStart}..${today}`, labelKey: 'between_days', complete: false }
  ];
  const typed = token.typed.toLowerCase();
  const prefix = `${token.negated ? '-' : ''}${key}:`;
  const items = rows
    .filter((row) => row.value.startsWith(typed))
    .map(
      (row): SearchSuggestion => ({
        id: row.labelKey,
        insert: prefix + row.value,
        complete: row.complete,
        icon: 'date',
        code: row.value,
        description: t(`search_suggest.date.${row.labelKey}`)
      })
    );
  if (items.length === 0) return null;
  return { kind: 'dates', title: t(`search_suggest.op.${key}`), items };
}
