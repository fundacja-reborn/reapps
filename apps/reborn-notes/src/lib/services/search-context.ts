/**
 * Build a SearchContext for the operator-based search evaluator.
 *
 * Reads from in-memory stores synchronously - `tagsStore` already holds
 * decrypted TagDecrypted[] and `foldersStore` holds the decrypted folder tree.
 * No IndexedDB hit, no decryption: the context is rebuilt per query and is
 * cheap (linear in tag count + folder count, both small).
 *
 * Folder paths come from the FULL tree (`foldersStore.all`), archived folders
 * included: the Archive view searches with the same operators, and
 * `folder:Old` there has to find the archived folder "Old". Everyday views
 * never show a note from an archived folder (the index scope filters them out
 * before the query runs), so resolving the path there changes nothing.
 */
import { get } from 'svelte/store';
import type { FolderWithChildren } from '@reborn/types';
import type { SearchContext } from '@reborn/utils';
import { tagsStore } from '$lib/stores/tags.store';
import { foldersStore } from '$lib/stores/folders.store';

export function buildSearchContext(now: Date = new Date()): SearchContext {
  const tagIdByName = new Map<string, string>();
  for (const tag of get(tagsStore)) {
    if (tag.name) tagIdByName.set(tag.name.toLowerCase(), tag.id);
  }

  const folderIdByPath = new Map<string, string>();
  const folderPathById = new Map<string, string>();
  collectFolderPaths(get(foldersStore.all), [], folderIdByPath, folderPathById);

  return {
    tagIdByName,
    folderIdByPath,
    folderPathById,
    listIdByName: new Map(),
    now
  };
}

function collectFolderPaths(
  nodes: FolderWithChildren[],
  trail: string[],
  byPath: Map<string, string>,
  byId: Map<string, string>
): void {
  for (const node of nodes) {
    // Same normalization as the parser applies to a `folder:` value.
    const segment = node.name.trim().toLowerCase();
    const path = [...trail, segment];
    const joined = path.join('/');
    byPath.set(joined, node.id);
    byId.set(node.id, joined);
    if (node.children?.length) {
      collectFolderPaths(node.children, path, byPath, byId);
    }
  }
}
