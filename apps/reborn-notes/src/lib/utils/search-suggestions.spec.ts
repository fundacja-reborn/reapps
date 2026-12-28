import { describe, expect, it } from 'vitest';
import type { FolderWithChildren, TagDecrypted } from '@reborn/types';
import { parseQuery, replaceCaretToken, tokenAtCaret } from '@reborn/utils';
import {
  buildSearchSuggestions,
  operatorSuggestions,
  type SuggestionInput
} from './search-suggestions';

const t = (key: string) => key;
const NOW = new Date(2026, 11, 28, 12, 0, 0); // 2026-12-28

function tag(id: string, name: string, extra: Partial<TagDecrypted> = {}): TagDecrypted {
  return { id, name, created_at: '', updated_at: '', ...extra };
}

function folder(id: string, name: string, children: FolderWithChildren[] = []): FolderWithChildren {
  return { id, name, children } as unknown as FolderWithChildren;
}

const TAGS = [
  tag('t-work', 'work'),
  tag('t-workshop', 'Workshop'),
  tag('t-side', 'side projects'),
  tag('t-quote', '5" disk'),
  tag('t-ghost', '', { decrypt_failed: true })
];

const FOLDERS = [
  folder('f-inbox', 'Inbox'),
  folder('f-projects', 'My Projects', [
    folder('f-active', 'Active', [folder('f-q2', 'Q2 (draft)')]),
    folder('f-done', 'Done')
  ])
];

/** `tag:wo|` -> the menu for that input with the caret at the bar. */
function menuFor(marked: string, overrides: Partial<SuggestionInput> = {}) {
  const caret = marked.indexOf('|');
  const input = marked.slice(0, caret) + marked.slice(caret + 1);
  const token = tokenAtCaret(input, caret);
  const menu = buildSearchSuggestions({
    token,
    queryEmpty: input.trim() === '',
    explicit: false,
    tags: TAGS,
    folders: FOLDERS,
    now: NOW,
    t,
    ...overrides
  });
  return { input, token, menu };
}

const codes = (menu: ReturnType<typeof menuFor>['menu']) => menu?.items.map((i) => i.insert);

describe('operators menu', () => {
  it('opens on an empty query with every re/notes operator', () => {
    const { menu } = menuFor('|');
    expect(menu?.kind).toBe('operators');
    expect(codes(menu)).toEqual([
      'tag:',
      'folder:',
      'is:starred',
      'is:pinned',
      'has:link',
      'no:tag',
      'no:folder',
      'created:',
      'modified:'
    ]);
  });

  it('offers nothing that belongs to re/task', () => {
    const all = operatorSuggestions(t).map((i) => i.insert);
    for (const taskOnly of ['list:', 'due:', 'is:completed', 'is:overdue']) {
      expect(all).not.toContain(taskOnly);
    }
  });

  it('stays closed while plain words are typed', () => {
    expect(menuFor('ta|').menu).toBeNull();
    expect(menuFor('meeting |').menu).toBeNull();
    expect(menuFor('meeting no|').menu).toBeNull();
    expect(menuFor('-|').menu).toBeNull();
  });

  it('opens on request anywhere, filtered by what is typed', () => {
    expect(codes(menuFor('meeting |', { explicit: true }).menu)).toHaveLength(9);
    expect(codes(menuFor('meeting no|', { explicit: true }).menu)).toEqual(['no:tag', 'no:folder']);
    expect(codes(menuFor('CR|', { explicit: true }).menu)).toEqual(['created:']);
    expect(menuFor('meeting xyz|', { explicit: true }).menu).toBeNull();
  });

  it('keeps the minus on a negated term and says so in the heading', () => {
    const { menu } = menuFor('-|', { explicit: true });
    expect(menu?.title).toBe('search_suggest.exclude_title');
    expect(codes(menu)?.slice(0, 3)).toEqual(['-tag:', '-folder:', '-is:starred']);
  });

  it('never opens inside a quoted phrase', () => {
    expect(menuFor('"ta|', { explicit: true }).menu).toBeNull();
  });

  it('marks operators that still need a value as unfinished', () => {
    const byCode = new Map(operatorSuggestions(t).map((i) => [i.insert, i.complete]));
    expect(byCode.get('tag:')).toBe(false);
    expect(byCode.get('created:')).toBe(false);
    expect(byCode.get('is:starred')).toBe(true);
    expect(byCode.get('no:folder')).toBe(true);
  });
});

describe('flag values (is: / has: / no:)', () => {
  it('lists the values once the colon is typed', () => {
    expect(codes(menuFor('is:|').menu)).toEqual(['is:starred', 'is:pinned']);
    expect(codes(menuFor('has:|').menu)).toEqual(['has:link']);
    expect(codes(menuFor('no:f|').menu)).toEqual(['no:folder']);
    expect(codes(menuFor('-is:p|').menu)).toEqual(['-is:pinned']);
  });

  it('closes on a value that does not exist in re/notes', () => {
    expect(menuFor('is:completed|').menu).toBeNull();
  });
});

describe('tag names', () => {
  it('lists the tags after tag:, skipping names that cannot be written', () => {
    const { menu } = menuFor('tag:|');
    expect(menu?.kind).toBe('tags');
    // No undecryptable tag, no tag with a double quote in its name.
    expect(menu?.items.map((i) => i.name)).toEqual(['side projects', 'work', 'Workshop']);
  });

  it('ranks an exact name first, then names that start with what is typed', () => {
    expect(menuFor('tag:work|').menu?.items.map((i) => i.name)).toEqual(['work', 'Workshop']);
    // "pro" starts the second word of "side projects".
    expect(menuFor('tag:pro|').menu?.items.map((i) => i.name)).toEqual(['side projects']);
  });

  it('quotes a name with spaces and keeps the minus', () => {
    expect(codes(menuFor('tag:side|').menu)).toEqual(['tag:"side projects"']);
    expect(codes(menuFor('-tag:wor|').menu)).toEqual(['-tag:work', '-tag:Workshop']);
  });

  it('says so when no tag matches', () => {
    const { menu } = menuFor('tag:zzz|');
    expect(menu?.items).toEqual([]);
    expect(menu?.emptyText).toBe('tags.no_matching');
  });

  it('says there are no tags when there are none to list', () => {
    const { menu } = menuFor('tag:|', { tags: [] });
    expect(menu?.items).toEqual([]);
    expect(menu?.emptyText).toBe('tags.no_tags_yet');
  });

  it('matches while the value is still inside an open quote', () => {
    expect(codes(menuFor('tag:"side pro|').menu)).toEqual(['tag:"side projects"']);
  });
});

describe('folder paths', () => {
  it('offers full paths from the top level', () => {
    const { menu } = menuFor('folder:|');
    expect(menu?.kind).toBe('folders');
    expect(menu?.items.map((i) => i.name)).toEqual([
      'Inbox',
      'My Projects',
      'My Projects/Active',
      'My Projects/Active/Q2 (draft)',
      'My Projects/Done'
    ]);
  });

  it("finds a nested folder by its own name and inserts the whole path", () => {
    const { menu } = menuFor('folder:act|');
    expect(menu?.items[0]).toMatchObject({
      name: 'My Projects/Active',
      insert: 'folder:"My Projects/Active"',
      complete: true
    });
  });

  it('puts a folder named like the query before folders that only contain it in their path', () => {
    const names = menuFor('folder:my|').menu?.items.map((i) => i.name);
    expect(names?.[0]).toBe('My Projects');
    expect(names).toContain('My Projects/Done');
  });

  it('offers only the subfolders of the folder the search runs in', () => {
    const { menu } = menuFor('folder:|', { scopeFolderId: 'f-projects' });
    expect(menu?.items.map((i) => i.name)).toEqual([
      'My Projects/Active',
      'My Projects/Active/Q2 (draft)',
      'My Projects/Done'
    ]);
    expect(menuFor('folder:|', { scopeFolderId: 'f-inbox' }).menu?.items).toEqual([]);
  });

  it('says why the list is empty: no folders, no subfolders, or no match', () => {
    expect(menuFor('folder:|', { folders: [] }).menu?.emptyText).toBe('folders.no_folders_short');
    expect(menuFor('folder:|', { scopeFolderId: 'f-inbox' }).menu?.emptyText).toBe(
      'notes.folder_no_subfolders'
    );
    expect(menuFor('folder:zzz|', { scopeFolderId: 'f-projects' }).menu?.emptyText).toBe(
      'notes.folder_no_results'
    );
  });

  it('says so when no folder matches', () => {
    expect(menuFor('folder:zzz|').menu?.emptyText).toBe('notes.folder_no_results');
  });
});

describe('dates', () => {
  it('offers keywords, relative ranges and the formats with today as the example', () => {
    const { menu } = menuFor('created:|');
    expect(menu?.kind).toBe('dates');
    expect(codes(menu)).toEqual([
      'created:today',
      'created:yesterday',
      'created:<7d',
      'created:<30d',
      'created:>30d',
      'created:2026-12-28',
      'created:>2026-12-28',
      'created:<2026-12-28',
      'created:2026-12-01..2026-12-28'
    ]);
  });

  it('leaves the caret behind a format, and finishes a keyword', () => {
    const byCode = new Map(menuFor('modified:|').menu?.items.map((i) => [i.code, i.complete]));
    expect(byCode.get('today')).toBe(true);
    expect(byCode.get('<7d')).toBe(true);
    expect(byCode.get('2026-12-28')).toBe(false);
    expect(byCode.get('2026-12-01..2026-12-28')).toBe(false);
  });

  it('filters by what is typed and closes on a date of the user\'s own', () => {
    expect(codes(menuFor('modified:<|').menu)).toEqual([
      'modified:<7d',
      'modified:<30d',
      'modified:<2026-12-28'
    ]);
    expect(codes(menuFor('created:TO|').menu)).toEqual(['created:today']);
    expect(menuFor('created:2025-03-0|').menu).toBeNull();
  });
});

describe('other keys', () => {
  it('offers nothing for an operator of re/task or an unknown key', () => {
    expect(menuFor('list:|').menu).toBeNull();
    expect(menuFor('due:|').menu).toBeNull();
    expect(menuFor('taq:|').menu).toBeNull();
  });
});

describe('every row is a query the parser understands', () => {
  // The contract of the feature: a picked row never degrades to plain text.
  const inputs = ['tag:|', 'folder:|', 'is:|', 'has:|', 'no:|', 'created:|', 'modified:|', '-tag:|'];

  for (const marked of inputs) {
    it(marked, () => {
      const { input, token, menu } = menuFor(marked);
      expect(menu?.items.length).toBeGreaterThan(0);
      for (const item of menu?.items ?? []) {
        const { value } = replaceCaretToken(input, token, item.insert, { complete: item.complete });
        const root = parseQuery(value).root;
        expect(root?.kind, `${item.insert} -> ${value}`).toBe('leaf-filter');
      }
    });
  }

  it('finished operators from the options list parse as filters too', () => {
    for (const item of operatorSuggestions(t).filter((i) => i.complete)) {
      expect(parseQuery(item.insert).root?.kind, item.insert).toBe('leaf-filter');
    }
  });
});
