/**
 * Which synced folder a note is a file copy of (live folder sync,
 * guideline 67) - the source of the line the editor shows over such a note.
 *
 * Two sources of truth, in order:
 *  1. This device's links. A linked directory keeps a file-to-note manifest,
 *     so here the answer is exact: a note is a copy when a file maps to it,
 *     wherever it sits now (moved out of the folder, it is still replaced
 *     when its file changes), and a note the user created in the app inside
 *     the synced folder is not one.
 *  2. The folder sync marker in the encrypted folder metadata
 *     (FolderSensitiveMetadata.folder_sync), set by the linked device. Other
 *     devices have no manifest, so for them every note inside a marked folder
 *     (or a subfolder of one) counts as a copy.
 */
import type { FolderWithChildren } from '@reborn/types';

/** What the notice needs to know about one link on this device. */
export interface LocalFolderLink {
  /** Destination folder of the link; null before its first run. */
  targetFolderId: string | null;
  /** Notes that are copies of a file in the linked directory. */
  noteIds: ReadonlySet<string>;
}

/** Where a note's file lives, as the notice puts it. */
export interface SyncedSource {
  /** The synced folder (the link's destination) the note is a copy from. */
  folder: FolderWithChildren;
  /**
   * True when this device links the directory (the file is here); false when
   * only the marker tells, so the file is on another device. The notice says
   * "on this device" / "on another device" accordingly.
   */
  onThisDevice: boolean;
}

interface IndexedFolder {
  node: FolderWithChildren;
  parentId: string | undefined;
}

function indexTree(
  nodes: readonly FolderWithChildren[],
  parentId: string | undefined,
  out: Map<string, IndexedFolder>
): Map<string, IndexedFolder> {
  for (const node of nodes) {
    out.set(node.id, { node, parentId });
    if (node.children?.length) indexTree(node.children, node.id, out);
  }
  return out;
}

/**
 * The synced folder (the link's destination) the note's file lives in, and
 * whether that directory is linked on this device, or null when the note is
 * not a file copy as far as this device can tell. `tree` is the full folder
 * tree, archived folders included.
 */
export function findSyncedSourceFolder(
  noteId: string,
  folderId: string | null | undefined,
  tree: readonly FolderWithChildren[],
  links: readonly LocalFolderLink[]
): SyncedSource | null {
  const folders = indexTree(tree, undefined, new Map());

  for (const link of links) {
    if (!link.targetFolderId || !link.noteIds.has(noteId)) continue;
    const target = folders.get(link.targetFolderId);
    if (target) return { folder: target.node, onThisDevice: true };
  }

  // Nearest marked folder up the chain. The visited set stops a corrupted
  // parent cycle from looping forever.
  const visited = new Set<string>();
  let current = folderId ? folders.get(folderId) : undefined;
  while (current && !visited.has(current.node.id)) {
    visited.add(current.node.id);
    if (current.node.folder_sync === true) {
      const markedId = current.node.id;
      // Linked here, yet the manifest above did not list the note: it was
      // made in the app, and no file will replace it.
      if (links.some((l) => l.targetFolderId === markedId)) return null;
      return { folder: current.node, onThisDevice: false };
    }
    current = current.parentId ? folders.get(current.parentId) : undefined;
  }
  return null;
}
