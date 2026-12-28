/**
 * The `folder:` operator has to resolve archived folders too: the Archive view
 * searches with the same operators as every other view, and its notes mostly
 * live in archived folders. The everyday tree (the `foldersStore` value) leaves
 * those folders out, so the context is built from the full tree.
 */
import { describe, expect, it, vi } from 'vitest';
import { evaluate, parseQuery, type SearchEntity } from '@reborn/utils';
import type { FolderWithChildren } from '@reborn/types';

function folder(id: string, name: string, children: FolderWithChildren[] = []): FolderWithChildren {
  return { id, name, children } as unknown as FolderWithChildren;
}

// Full tree: a live "Inbox", an archived "Inbox" with the same name, and an
// archived "Old" below the live "Projects".
const FULL_TREE = [
  folder('f-inbox', 'Inbox'),
  folder('f-projects', 'Projects', [folder('f-old', ' Old ')]),
  folder('f-inbox-archived', 'Inbox')
];
// Everyday tree: archived folders pruned.
const EVERYDAY_TREE = [folder('f-inbox', 'Inbox'), folder('f-projects', 'Projects')];

vi.mock('$lib/stores/tags.store', async () => {
  const { readable } = await import('svelte/store');
  return { tagsStore: readable([{ id: 't-work', name: 'Work' }]) };
});

vi.mock('$lib/stores/folders.store', async () => {
  const { readable } = await import('svelte/store');
  return {
    foldersStore: {
      subscribe: readable(EVERYDAY_TREE).subscribe,
      all: { subscribe: readable(FULL_TREE).subscribe }
    }
  };
});

const { buildSearchContext } = await import('./search-context');

function note(folderId: string | null): SearchEntity {
  return {
    id: 'n',
    title: 'Note',
    tagIds: [],
    folderId,
    listId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    dueAt: null,
    flags: {}
  };
}

describe('buildSearchContext', () => {
  it('resolves an archived folder, so folder: works in the Archive view', () => {
    const ctx = buildSearchContext();
    const ast = parseQuery('folder:projects/old');
    expect(evaluate(ast, note('f-old'), ctx)).toBe(true);
    // ...and the subtree rule still holds for its live parent.
    expect(evaluate(parseQuery('folder:Projects'), note('f-old'), ctx)).toBe(true);
  });

  it('matches both folders when an archived one shares its path with a live one', () => {
    const ctx = buildSearchContext();
    const ast = parseQuery('folder:inbox');
    expect(evaluate(ast, note('f-inbox'), ctx)).toBe(true);
    expect(evaluate(ast, note('f-inbox-archived'), ctx)).toBe(true);
    expect(evaluate(ast, note('f-projects'), ctx)).toBe(false);
  });

  it('trims folder names the way the parser trims a folder: value', () => {
    const ctx = buildSearchContext();
    expect(ctx.folderPathById?.get('f-old')).toBe('projects/old');
  });

  it('keys tags by lowercased name', () => {
    expect(buildSearchContext().tagIdByName.get('work')).toBe('t-work');
  });
});
