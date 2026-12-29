import { describe, it, expect } from 'vitest';
import type {
  NoteStoredLocal,
  NoteSensitiveMetadata,
  FolderEncrypted,
  TagEncrypted
} from '@reborn/types';
import {
  ACCOUNT_PROBE_PLAINTEXT,
  buildPortablePayload,
  isAccountProbeReadable,
  reencryptPortablePayload,
  resolveBackupOwnership,
  noteToPortable,
  folderToPortable,
  decryptFieldOr,
  type PortableCrypto
} from './portable-backup-utils';
import { decodeFolderMetadata, encodeFolderMetadata } from './folder-metadata';
import { decodeNoteMetadata } from './note-metadata';

/**
 * Fake account-scoped crypto. Ciphertext is tagged with the account id, so a
 * different account's crypto throws on decrypt - exactly like AES-GCM with the
 * wrong master key. This is what lets us prove cross-account portability: data
 * exported under account A must re-encrypt and read back under account B, and
 * A's ciphertext must NOT be readable by B (and vice versa).
 */
function makeFakeCrypto(accountId: string): PortableCrypto {
  const wrap = (kind: string, plain: string) => `${accountId}::${kind}::${encodeURIComponent(plain)}`;
  const unwrap = (kind: string, ct: string) => {
    const prefix = `${accountId}::${kind}::`;
    if (typeof ct !== 'string' || !ct.startsWith(prefix)) {
      throw new Error(`decrypt failed: ciphertext not for ${accountId}/${kind}`);
    }
    return decodeURIComponent(ct.slice(prefix.length));
  };
  // Objects are JSON text under the same cipher, as in cryptoManager
  // (encryptObject = encrypt(JSON.stringify(...))): a bundle written with
  // encryptText (the padded note/folder metadata codecs) reads back with
  // decryptObject and vice versa.
  return {
    encryptText: async (t) => wrap('txt', t),
    decryptText: async (ct) => unwrap('txt', ct),
    encryptObject: async (o) => wrap('txt', JSON.stringify(o)),
    decryptObject: async (ct) => JSON.parse(unwrap('txt', ct))
  };
}

const A = makeFakeCrypto('accountA');
const B = makeFakeCrypto('accountB');

async function makeStoredNote(
  crypto: PortableCrypto,
  plain: {
    id: string;
    title: string;
    content: string;
    folder_id?: string;
    is_archived?: boolean;
    meta?: NoteSensitiveMetadata;
    created_at?: string;
    updated_at?: string;
  }
): Promise<NoteStoredLocal> {
  return {
    id: plain.id,
    user_id: 'user-A',
    folder_id: plain.folder_id,
    title_encrypted: await crypto.encryptText(plain.title),
    content_encrypted: await crypto.encryptText(plain.content),
    metadata_encrypted: plain.meta ? await crypto.encryptObject(plain.meta) : undefined,
    is_archived: plain.is_archived ?? false,
    is_pinned: plain.meta?.is_pinned ?? false,
    is_starred: plain.meta?.is_starred ?? false,
    created_at: plain.created_at ?? '2026-01-01T00:00:00.000Z',
    updated_at: plain.updated_at ?? '2026-01-02T00:00:00.000Z',
    sync_status: 'synced',
    sync_version: 1
  } as NoteStoredLocal;
}

async function makeStoredFolder(
  crypto: PortableCrypto,
  plain: {
    id: string;
    name: string;
    parent_id?: string;
    order_index?: number;
    is_archived?: boolean;
    appearance?: { color?: string; icon?: string };
  }
): Promise<FolderEncrypted> {
  return {
    id: plain.id,
    user_id: 'user-A',
    parent_id: plain.parent_id,
    name_encrypted: await crypto.encryptText(plain.name),
    metadata_encrypted: plain.appearance
      ? await encodeFolderMetadata(crypto, { ...plain.appearance })
      : undefined,
    order_index: plain.order_index ?? 0,
    is_archived: plain.is_archived ?? false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    sync_status: 'synced',
    sync_version: 1
  } as FolderEncrypted;
}

async function makeStoredTag(
  crypto: PortableCrypto,
  plain: { id: string; name: string; color?: string }
): Promise<TagEncrypted> {
  return {
    id: plain.id,
    user_id: 'user-A',
    name_encrypted: await crypto.encryptText(plain.name),
    color_encrypted: plain.color ? await crypto.encryptText(plain.color) : undefined,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    sync_status: 'synced',
    sync_version: 1
  } as TagEncrypted;
}

// Convenience: read wire fields that the typed Record hides behind `unknown`.
const field = (rec: Record<string, unknown>, key: string): string => String(rec[key]);

/**
 * Deterministic, collision-free ID generator injected into
 * `reencryptPortablePayload` so assertions don't depend on `globalThis.crypto`
 * and the new IDs are predictable. Folders are minted first, then tags, then
 * notes (the order the function assigns them).
 */
function seqIds(prefix = 'id'): () => string {
  let i = 0;
  return () => `${prefix}-${++i}`;
}

describe('buildPortablePayload (export, decrypt with account key)', () => {
  it('produces account-agnostic plaintext (no source-account ciphertext, no user_id)', async () => {
    const notes = [
      await makeStoredNote(A, {
        id: 'n1',
        title: 'My note',
        content: '# Hello\nworld',
        folder_id: 'f1',
        meta: { is_pinned: true, is_starred: false, tags: ['t1', 't2'] }
      })
    ];
    const folders = [await makeStoredFolder(A, { id: 'f1', name: 'Work', order_index: 3 })];
    const tags = [await makeStoredTag(A, { id: 't1', name: 'urgent', color: '#FF0000' })];

    const payload = await buildPortablePayload(A, notes, folders, tags, '2026-06-25T00:00:00.000Z');

    expect(payload.app).toBe('reborn-notes');
    expect(payload.format).toBe('plaintext');

    const n = payload.data.notes[0];
    expect(n.title).toBe('My note');
    expect(n.content).toBe('# Hello\nworld');
    expect(n.is_pinned).toBe(true);
    expect(n.is_starred).toBe(false);
    expect(n.tags).toEqual(['t1', 't2']);
    expect(n.folder_id).toBe('f1');
    // Account-agnostic: ciphertext and ownership must not leak into the data.
    // (The account probe next to it is account-key ciphertext by design - see
    // the "account probe" tests below.)
    expect(JSON.stringify(payload.data)).not.toContain('accountA::');
    expect(JSON.stringify(payload)).not.toContain('user_id');

    expect(payload.data.folders[0].name).toBe('Work');
    expect(payload.data.folders[0].order_index).toBe(3);
    expect(payload.data.tags[0].name).toBe('urgent');
    expect(payload.data.tags[0].color).toBe('#FF0000');
  });

  it('preserves periodic metadata and reads pin/star/tags from metadata, not shadow indexes', async () => {
    // Shadow indexes deliberately disagree with metadata; metadata must win.
    const note = await makeStoredNote(A, {
      id: 'n2',
      title: 'Daily',
      content: 'body',
      meta: {
        is_pinned: true,
        is_starred: true,
        tags: ['daily'],
        periodic: { kind: 'daily', anchor: '2026-06-25' }
      }
    });
    note.is_pinned = false; // stale shadow index - must be ignored
    note.is_starred = false;

    const portable = await noteToPortable(A, note);
    expect(portable.is_pinned).toBe(true);
    expect(portable.is_starred).toBe(true);
    expect(portable.periodic).toEqual({ kind: 'daily', anchor: '2026-06-25' });
  });
});

describe('reencryptPortablePayload (import, re-encrypt with target account key)', () => {
  it('round-trips A -> portable -> B: readable by B, NOT by A, ownership transferred', async () => {
    const notes = [
      await makeStoredNote(A, {
        id: 'n1',
        title: 'Secret title',
        content: 'Secret body',
        folder_id: 'f1',
        meta: { is_pinned: true, is_starred: true, tags: ['t1'] },
        created_at: '2026-03-01T00:00:00.000Z',
        updated_at: '2026-03-02T00:00:00.000Z'
      })
    ];
    const folders = [await makeStoredFolder(A, { id: 'f1', name: 'Folder name' })];
    const tags = [await makeStoredTag(A, { id: 't1', name: 'tagname', color: '#00FF00' })];

    const payload = await buildPortablePayload(A, notes, folders, tags, '2026-06-25T00:00:00.000Z');
    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });

    const n = wire.notes[0];
    // Target account (B) can read every re-encrypted field...
    expect(await B.decryptText(field(n, 'title_encrypted'))).toBe('Secret title');
    expect(await B.decryptText(field(n, 'content_encrypted'))).toBe('Secret body');
    const newTagId = String(wire.tags[0].id);
    const meta = await decodeNoteMetadata(B, field(n, 'metadata_encrypted'));
    // Tag reference is remapped to the tag's NEW id, not the source 't1'.
    expect(meta).toEqual({ is_pinned: true, is_starred: true, tags: [newTagId] });

    // ...the source account (A) cannot (the bug being fixed: A-key ciphertext
    // used to survive untouched and was unreadable on B).
    await expect(A.decryptText(field(n, 'title_encrypted'))).rejects.toThrow();

    // Ownership transferred, structural fields preserved, sync reset to pending.
    // IDs are regenerated - reusing the source account's IDs makes the server
    // 403 the push ("Rejected by server") - and the note's folder_id is remapped
    // to the folder's NEW id.
    expect(n.id).not.toBe('n1');
    expect(n.user_id).toBe('user-B');
    expect(n.folder_id).toBe(String(wire.folders[0].id));
    expect(n.folder_id).not.toBe('f1');
    expect(n.is_archived).toBe(false);
    expect(n.created_at).toBe('2026-03-01T00:00:00.000Z');
    expect(n.updated_at).toBe('2026-03-02T00:00:00.000Z');
    expect(n.sync_status).toBe('pending');
    expect(n.sync_version).toBe(0);

    const f = wire.folders[0];
    expect(f.id).not.toBe('f1');
    expect(await B.decryptText(field(f, 'name_encrypted'))).toBe('Folder name');
    expect(f.user_id).toBe('user-B');

    const t = wire.tags[0];
    expect(t.id).not.toBe('t1');
    expect(await B.decryptText(field(t, 'name_encrypted'))).toBe('tagname');
    expect(await B.decryptText(field(t, 'color_encrypted'))).toBe('#00FF00');
    expect(t.user_id).toBe('user-B');
  });

  it('regenerates all IDs and remaps foreign keys (parent_id, folder_id, tags); drops dangling refs', async () => {
    // Parent + child folder, a note in the child folder tagged with one known
    // tag and one tag that is NOT in the backup (dangling - must be dropped).
    const folders = [
      await makeStoredFolder(A, { id: 'parent', name: 'Parent' }),
      await makeStoredFolder(A, { id: 'child', name: 'Child', parent_id: 'parent' })
    ];
    const tags = [await makeStoredTag(A, { id: 'tagA', name: 'keep' })];
    const noteWithDangling = await makeStoredNote(A, {
      id: 'note1',
      title: 'In child',
      content: 'x',
      folder_id: 'child',
      meta: { is_pinned: false, is_starred: false, tags: ['tagA', 'ghost'] }
    });
    // A second note pointing at a folder that is not part of the backup; its
    // folder_id must be dropped (note lands at root) rather than 403 on push.
    const orphanNote = await makeStoredNote(A, {
      id: 'note2',
      title: 'Orphan',
      content: 'y',
      folder_id: 'missing-folder'
    });

    const payload = await buildPortablePayload(
      A,
      [noteWithDangling, orphanNote],
      folders,
      tags,
      '2026-06-25T00:00:00.000Z'
    );
    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });

    // Every emitted ID is fresh - none reuses a source ID (which would collide
    // with account A's records on the server and 403 the push).
    const sourceIds = new Set(['parent', 'child', 'tagA', 'note1', 'note2']);
    for (const rec of [...wire.folders, ...wire.tags, ...wire.notes]) {
      expect(sourceIds.has(String(rec.id))).toBe(false);
    }

    // Index folders/notes by their decrypted name/title to assert relationships.
    const folderByName: Record<string, Record<string, unknown>> = {};
    for (const f of wire.folders) folderByName[await B.decryptText(field(f, 'name_encrypted'))] = f;
    const noteByTitle: Record<string, Record<string, unknown>> = {};
    for (const nn of wire.notes) noteByTitle[await B.decryptText(field(nn, 'title_encrypted'))] = nn;

    // parent_id of the child folder points at the parent's NEW id.
    expect(folderByName['Child'].parent_id).toBe(String(folderByName['Parent'].id));
    expect(folderByName['Parent'].parent_id).toBeUndefined();

    // Note in the child folder: folder_id remapped, dangling 'ghost' tag dropped,
    // known tag remapped to its new id.
    const newTagId = String(wire.tags[0].id);
    const inChild = noteByTitle['In child'];
    expect(inChild.folder_id).toBe(String(folderByName['Child'].id));
    const meta = await B.decryptObject<NoteSensitiveMetadata>(field(inChild, 'metadata_encrypted'));
    expect(meta.tags).toEqual([newTagId]); // 'ghost' dropped, 'tagA' remapped

    // Orphan note: folder_id pointing at a folder not in the backup is dropped.
    expect(noteByTitle['Orphan'].folder_id).toBeUndefined();
  });

  it("rewrites note-to-note links in content to the imported notes' new ids; leaves links outside the backup as-is", async () => {
    // Real UUID-shaped ids so the `note:` link regex matches (links reference
    // notes by UUID). The two notes cross-link; one also links a note that is
    // NOT part of the backup.
    const ALPHA = '550e8400-e29b-41d4-a716-446655440000';
    const BETA = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
    const OUTSIDE = '00000000-0000-4000-8000-0000000000ff';
    const notes = [
      await makeStoredNote(A, {
        id: ALPHA,
        title: 'Alpha',
        content: `Link to [Beta](note:${BETA}), to [a section](note:${BETA}#intro), and to [gone](note:${OUTSIDE}).`
      }),
      await makeStoredNote(A, {
        id: BETA,
        title: 'Beta',
        content: `Back to [Alpha](note:${ALPHA}).`
      })
    ];

    const payload = await buildPortablePayload(A, notes, [], [], '2026-06-25T00:00:00.000Z');
    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });

    const noteByTitle: Record<string, Record<string, unknown>> = {};
    for (const nn of wire.notes) noteByTitle[await B.decryptText(field(nn, 'title_encrypted'))] = nn;
    const alphaId = String(noteByTitle['Alpha'].id);
    const betaId = String(noteByTitle['Beta'].id);
    const alphaContent = await B.decryptText(field(noteByTitle['Alpha'], 'content_encrypted'));
    const betaContent = await B.decryptText(field(noteByTitle['Beta'], 'content_encrypted'));

    // Ids are regenerated (the very thing that used to break the links)...
    expect(alphaId).not.toBe(ALPHA);
    expect(betaId).not.toBe(BETA);
    // ...and every link to a note inside the backup now points at its new id,
    // with the #heading anchor preserved.
    expect(alphaContent).toContain(`[Beta](note:${betaId})`);
    expect(alphaContent).toContain(`[a section](note:${betaId}#intro)`);
    expect(betaContent).toContain(`[Alpha](note:${alphaId})`);
    // The source ids are gone from the bodies entirely.
    expect(alphaContent).not.toContain(ALPHA);
    expect(alphaContent).not.toContain(BETA);
    expect(betaContent).not.toContain(ALPHA);
    // A link to a note that was not part of the backup is left verbatim - it
    // would dangle either way, and we never mangle the surrounding Markdown.
    expect(alphaContent).toContain(`[gone](note:${OUTSIDE})`);
  });

  it('defaults pin/star/tags for a note with no metadata, and omits tag color when absent', async () => {
    const notes = [await makeStoredNote(A, { id: 'n1', title: 'Plain', content: '' })];
    const tags = [await makeStoredTag(A, { id: 't1', name: 'nocolor' })];
    const payload = await buildPortablePayload(A, notes, [], tags, '2026-06-25T00:00:00.000Z');
    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });

    const meta = await decodeNoteMetadata(B, field(wire.notes[0], 'metadata_encrypted'));
    expect(meta).toEqual({ is_pinned: false, is_starred: false, tags: [] });
    expect(wire.tags[0].color_encrypted).toBeUndefined();
  });

  it('survives a locally-corrupt note (undecryptable on its own account) via fallback title', async () => {
    // Simulate a corrupt row: ciphertext from a different account that A can't read.
    const note = (await makeStoredNote(A, { id: 'n1', title: 'ok', content: 'ok' })) as NoteStoredLocal;
    note.title_encrypted = 'accountX::txt::garbage';
    const portable = await noteToPortable(A, note);
    expect(portable.title).toBe('Untitled');
  });
});

describe('decryptFieldOr', () => {
  it('returns the fallback for empty or undecryptable input, decrypts otherwise', async () => {
    expect(await decryptFieldOr(A, undefined, 'fb')).toBe('fb');
    expect(await decryptFieldOr(A, '', 'fb')).toBe('fb');
    expect(await decryptFieldOr(A, 'accountB::txt::x', 'fb')).toBe('fb'); // wrong account
    expect(await decryptFieldOr(A, await A.encryptText('real'), 'fb')).toBe('real');
  });
});

describe('folder appearance in portable backups', () => {
  it('exports color/icon as plaintext keys and re-encrypts them under the target account', async () => {
    const folders = [
      await makeStoredFolder(A, {
        id: 'f1',
        name: 'Work',
        appearance: { color: 'blue', icon: 'briefcase' }
      }),
      await makeStoredFolder(A, { id: 'f2', name: 'Plain' })
    ];
    const payload = await buildPortablePayload(A, [], folders, [], '2026-11-09T00:00:00.000Z');

    expect(payload.data.folders[0]).toMatchObject({ color: 'blue', icon: 'briefcase' });
    expect(payload.data.folders[1].color).toBeUndefined();
    expect(payload.data.folders[1].icon).toBeUndefined();

    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });
    const work = wire.folders[0];
    expect(await decodeFolderMetadata(B, field(work, 'metadata_encrypted'))).toEqual({
      color: 'blue',
      icon: 'briefcase'
    });
    // Unreadable with the source account's key - re-encrypted, not copied.
    expect(await decodeFolderMetadata(A, field(work, 'metadata_encrypted'))).toBeNull();
    // A folder without appearance gets no bundle at all.
    expect(wire.folders[1].metadata_encrypted).toBeUndefined();
  });

  it('exports an undecryptable bundle as "no appearance" instead of failing', async () => {
    const folder = await makeStoredFolder(A, { id: 'f1', name: 'Broken' });
    folder.metadata_encrypted = 'accountX::txt::garbage';
    const portable = await folderToPortable(A, folder);
    expect(portable.name).toBe('Broken');
    expect(portable.color).toBeUndefined();
    expect(portable.icon).toBeUndefined();
  });
});

describe('note color in portable backups', () => {
  it('exports the color as a plaintext key and re-encrypts it, padded, under the target account', async () => {
    const notes = [
      await makeStoredNote(A, {
        id: 'n1',
        title: 'Colored',
        content: '',
        meta: { is_pinned: false, is_starred: true, tags: [], color: 'violet' }
      }),
      await makeStoredNote(A, {
        id: 'n2',
        title: 'Plain',
        content: '',
        meta: { is_pinned: false, is_starred: true, tags: [] }
      })
    ];
    const payload = await buildPortablePayload(A, notes, [], [], '2026-11-10T00:00:00.000Z');

    expect(payload.data.notes[0].color).toBe('violet');
    expect(payload.data.notes[1].color).toBeUndefined();

    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });
    const colored = field(wire.notes[0], 'metadata_encrypted');
    const plain = field(wire.notes[1], 'metadata_encrypted');
    expect(await decodeNoteMetadata(B, colored)).toEqual({
      is_pinned: false,
      is_starred: true,
      tags: [],
      color: 'violet'
    });
    expect(await decodeNoteMetadata(A, colored)).toBeNull();
    // Padded: the colored and the plain note are indistinguishable by length
    // (compared as plaintext - this fake cipher is not length-preserving).
    expect((await B.decryptText(colored)).length).toBe((await B.decryptText(plain)).length);
  });

  it('reads the color from metadata, not from any local field', async () => {
    const note = await makeStoredNote(A, { id: 'n1', title: 't', content: '', meta: { tags: [] } });
    (note as unknown as Record<string, unknown>).color = 'red';
    expect((await noteToPortable(A, note)).color).toBeUndefined();
  });
});

describe('archive marker in portable backups', () => {
  const AT = '2026-11-13T09:27:41.123Z';

  it('carries an archived note across accounts, and keeps it apart from the trash flag', async () => {
    const notes = [
      await makeStoredNote(A, {
        id: 'n1',
        title: 'Archived',
        content: '',
        meta: { is_pinned: false, is_starred: false, tags: [], archived_at: AT }
      }),
      await makeStoredNote(A, {
        id: 'n2',
        title: 'Active',
        content: '',
        meta: { is_pinned: false, is_starred: false, tags: [] }
      })
    ];
    const payload = await buildPortablePayload(A, notes, [], [], '2026-11-13T10:00:00.000Z');

    expect(payload.data.notes[0].archived_at).toBe(AT);
    expect(payload.data.notes[0].is_archived).toBe(false); // trash flag, untouched
    expect(payload.data.notes[1].archived_at).toBeUndefined();

    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });
    const archived = field(wire.notes[0], 'metadata_encrypted');
    const active = field(wire.notes[1], 'metadata_encrypted');
    expect(await decodeNoteMetadata(B, archived)).toEqual({
      is_pinned: false,
      is_starred: false,
      tags: [],
      archived_at: AT
    });
    expect((await decodeNoteMetadata(B, active))?.archived_at).toBeUndefined();
    // Same padded length either way: the restored account's server cannot
    // tell the archived note from the active one.
    expect((await B.decryptText(archived)).length).toBe((await B.decryptText(active)).length);
    // The marker never becomes a plain field of the row.
    expect(wire.notes[0]).not.toHaveProperty('archived_at');
  });

  it('carries an archived folder, with and without appearance', async () => {
    const folders = [
      await makeStoredFolder(A, { id: 'f1', name: 'Old project' }),
      await makeStoredFolder(A, {
        id: 'f2',
        name: 'Old, colored',
        appearance: { color: 'blue', icon: 'briefcase' }
      }),
      await makeStoredFolder(A, { id: 'f3', name: 'Active' })
    ];
    folders[0].metadata_encrypted = await encodeFolderMetadata(A, { archived_at: AT });
    folders[1].metadata_encrypted = await encodeFolderMetadata(A, {
      color: 'blue',
      icon: 'briefcase',
      archived_at: AT
    });
    const payload = await buildPortablePayload(A, [], folders, [], '2026-11-13T10:00:00.000Z');

    expect(payload.data.folders[0].archived_at).toBe(AT);
    expect(payload.data.folders[1]).toMatchObject({ color: 'blue', archived_at: AT });
    expect(payload.data.folders[2].archived_at).toBeUndefined();

    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });
    expect(await decodeFolderMetadata(B, field(wire.folders[0], 'metadata_encrypted'))).toEqual({
      archived_at: AT
    });
    expect(await decodeFolderMetadata(B, field(wire.folders[1], 'metadata_encrypted'))).toEqual({
      color: 'blue',
      icon: 'briefcase',
      archived_at: AT
    });
    expect(wire.folders[2].metadata_encrypted).toBeUndefined();
    // Plain column stays what it was: the archive does not use it.
    expect(wire.folders[0].is_archived).toBe(false);
    expect(wire.folders[0]).not.toHaveProperty('archived_at');
  });

  it('drops a malformed marker from a hand-edited backup instead of archiving on garbage', async () => {
    const notes = [
      await makeStoredNote(A, { id: 'n1', title: 't', content: '', meta: { tags: [] } })
    ];
    const payload = await buildPortablePayload(A, notes, [], [], '2026-11-13T10:00:00.000Z');
    (payload.data.notes[0] as unknown as Record<string, unknown>).archived_at = 'not a date';
    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });
    const meta = await decodeNoteMetadata(B, field(wire.notes[0], 'metadata_encrypted'));
    expect(meta?.archived_at).toBeUndefined();
  });
});

// Audit 015 N7: tag colors go into `style` attributes, so only `#rrggbb`
// crosses a portable backup in either direction.
describe('tag color in portable backups', () => {
  const crafted = 'red; background-image: url(https://example.invalid/t)';

  it('exports a palette color and re-encrypts it under the target account', async () => {
    const tags = [await makeStoredTag(A, { id: 't1', name: 'Work', color: '#3b82f6' })];
    const payload = await buildPortablePayload(A, [], [], tags, '2026-12-09T00:00:00.000Z');

    expect(payload.data.tags[0].color).toBe('#3b82f6');

    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });
    expect(await B.decryptText(field(wire.tags[0], 'color_encrypted'))).toBe('#3b82f6');
  });

  it('does not export a stored color outside the pattern', async () => {
    const tags = [await makeStoredTag(A, { id: 't1', name: 'Work', color: crafted })];
    const payload = await buildPortablePayload(A, [], [], tags, '2026-12-09T00:00:00.000Z');

    expect(payload.data.tags[0].color).toBeUndefined();
    expect(payload.data.tags[0].name).toBe('Work');
  });

  it('drops a crafted color from a hand-edited backup instead of encrypting it', async () => {
    const tags = [
      await makeStoredTag(A, { id: 't1', name: 'Work', color: '#ef4444' }),
      await makeStoredTag(A, { id: 't2', name: 'Home', color: '#22c55e' })
    ];
    const payload = await buildPortablePayload(A, [], [], tags, '2026-12-09T00:00:00.000Z');
    payload.data.tags[0].color = crafted;
    (payload.data.tags[1] as unknown as Record<string, unknown>).color = { toString: () => crafted };

    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });

    expect(wire.tags).toHaveLength(2);
    expect(wire.tags[0].color_encrypted).toBeUndefined();
    expect(wire.tags[1].color_encrypted).toBeUndefined();
    expect(await B.decryptText(field(wire.tags[0], 'name_encrypted'))).toBe('Work');
  });
});

describe('account probe (whose backup is this?)', () => {
  it('the export adds a probe that only the exporting account can read', async () => {
    const payload = await buildPortablePayload(A, [], [], [], '2026-12-29T00:00:00.000Z');

    expect(typeof payload.account_probe).toBe('string');
    expect(await isAccountProbeReadable(A, payload.account_probe)).toBe(true);
    expect(await isAccountProbeReadable(B, payload.account_probe)).toBe(false);
  });

  it('the probe is a fixed text: no id, no name, nothing of the account', async () => {
    const payload = await buildPortablePayload(A, [], [], [], '2026-12-29T00:00:00.000Z');
    expect(await A.decryptText(payload.account_probe!)).toBe(ACCOUNT_PROBE_PLAINTEXT);
    expect(ACCOUNT_PROBE_PLAINTEXT).toBe('reborn-notes-backup');
  });

  it('a missing, empty, foreign or wrong-text probe is not readable', async () => {
    expect(await isAccountProbeReadable(A, undefined)).toBe(false);
    expect(await isAccountProbeReadable(A, '')).toBe(false);
    expect(await isAccountProbeReadable(A, 42)).toBe(false);
    expect(await isAccountProbeReadable(A, await B.encryptText(ACCOUNT_PROBE_PLAINTEXT))).toBe(
      false
    );
    // Decrypts, but is not the probe text.
    expect(await isAccountProbeReadable(A, await A.encryptText('something else'))).toBe(false);
  });
});

describe('resolveBackupOwnership', () => {
  it('a readable probe means the same account, even on an empty device', () => {
    // A new device before its first pull: nothing local to compare ids with.
    expect(
      resolveBackupOwnership({ probeReadable: true, backupIds: ['n1'], localIds: new Set() })
    ).toBe('same');
  });

  it('a backup without a readable probe is the same account when it shares an id with the device', () => {
    // Backups made before the probe existed, or before a key change.
    expect(
      resolveBackupOwnership({
        probeReadable: false,
        backupIds: ['n1', 'n2', 'f1'],
        localIds: new Set(['x', 'f1'])
      })
    ).toBe('same');
  });

  it('no readable probe and no shared id is a foreign backup', () => {
    expect(
      resolveBackupOwnership({
        probeReadable: false,
        backupIds: ['n1', 'f1'],
        localIds: new Set(['a', 'b'])
      })
    ).toBe('foreign');
    expect(
      resolveBackupOwnership({ probeReadable: false, backupIds: [], localIds: new Set(['a']) })
    ).toBe('foreign');
  });
});

describe('reencryptPortablePayload with keepIds (backup of the importing account)', () => {
  it('keeps every id, every foreign key and every note link', async () => {
    const folders = [
      await makeStoredFolder(A, { id: 'parent', name: 'Parent' }),
      await makeStoredFolder(A, { id: 'child', name: 'Child', parent_id: 'parent' })
    ];
    const tags = [await makeStoredTag(A, { id: 'tagA', name: 'keep', color: '#112233' })];
    const notes = [
      await makeStoredNote(A, {
        id: '11111111-1111-4111-8111-111111111111',
        title: 'First',
        content: 'see [second](note:22222222-2222-4222-8222-222222222222)',
        folder_id: 'child',
        meta: { is_pinned: true, is_starred: false, tags: ['tagA'] }
      }),
      await makeStoredNote(A, {
        id: '22222222-2222-4222-8222-222222222222',
        title: 'Second',
        content: 'body'
      })
    ];
    const payload = await buildPortablePayload(A, notes, folders, tags, '2026-12-29T00:00:00.000Z');

    // An id generator that must never be asked: nothing gets a new id.
    const wire = await reencryptPortablePayload(A, payload, 'user-A', {
      keepIds: true,
      newId: () => {
        throw new Error('no new id expected for a same-account restore');
      }
    });

    expect(wire.folders.map((f) => f.id)).toEqual(['parent', 'child']);
    expect(wire.folders[1].parent_id).toBe('parent');
    expect(wire.tags.map((t) => t.id)).toEqual(['tagA']);
    expect(wire.notes.map((n) => n.id)).toEqual([
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222'
    ]);
    expect(wire.notes[0].folder_id).toBe('child');
    const meta = await decodeNoteMetadata(A, field(wire.notes[0], 'metadata_encrypted'));
    expect(meta?.tags).toEqual(['tagA']);
    expect(await A.decryptText(field(wire.notes[0], 'content_encrypted'))).toBe(
      'see [second](note:22222222-2222-4222-8222-222222222222)'
    );
    expect(wire.merged).toEqual({ folders: 0, tags: 0 });
  });

  it('never merges by name, even when merge targets are passed', async () => {
    const folders = [await makeStoredFolder(A, { id: 'f1', name: 'Work' })];
    const payload = await buildPortablePayload(A, [], folders, [], '2026-12-29T00:00:00.000Z');

    const wire = await reencryptPortablePayload(A, payload, 'user-A', {
      keepIds: true,
      mergeInto: { folders: [{ id: 'local-work', name: 'Work' }], tags: [] }
    });

    expect(wire.folders.map((f) => f.id)).toEqual(['f1']);
    expect(wire.merged.folders).toBe(0);
  });
});

describe('reencryptPortablePayload for a foreign backup: folders and tags merged by name', () => {
  it('a note lands in the existing folder with the existing tag; neither is written again', async () => {
    const folders = [await makeStoredFolder(A, { id: 'fa', name: 'Work' })];
    const tags = [await makeStoredTag(A, { id: 'ta', name: 'Urgent', color: '#FF0000' })];
    const notes = [
      await makeStoredNote(A, {
        id: 'na',
        title: 'Plan',
        content: 'x',
        folder_id: 'fa',
        meta: { is_pinned: false, is_starred: false, tags: ['ta'] }
      })
    ];
    const payload = await buildPortablePayload(A, notes, folders, tags, '2026-12-29T00:00:00.000Z');

    const wire = await reencryptPortablePayload(B, payload, 'user-B', {
      newId: seqIds(),
      // Case differs on purpose: the match ignores it, the existing name stays.
      mergeInto: {
        folders: [{ id: 'b-work', name: 'WORK' }],
        tags: [{ id: 'b-urgent', name: 'urgent' }]
      }
    });

    // Merged folders and tags drop out of the writes: local name, case, color
    // and icon stay untouched.
    expect(wire.folders).toEqual([]);
    expect(wire.tags).toEqual([]);
    expect(wire.merged).toEqual({ folders: 1, tags: 1 });

    const n = wire.notes[0];
    expect(n.id).not.toBe('na'); // notes always get a new id
    expect(n.folder_id).toBe('b-work');
    const meta = await decodeNoteMetadata(B, field(n, 'metadata_encrypted'));
    expect(meta?.tags).toEqual(['b-urgent']);
    expect(wire.idMaps.folders.get('fa')).toBe('b-work');
    expect(wire.idMaps.tags.get('ta')).toBe('b-urgent');
  });

  it('matches the whole path of names, not a name alone', async () => {
    const folders = [
      await makeStoredFolder(A, { id: 'work', name: 'Work' }),
      await makeStoredFolder(A, { id: 'work-notes', name: 'Notes', parent_id: 'work' }),
      await makeStoredFolder(A, { id: 'home', name: 'Home' }),
      await makeStoredFolder(A, { id: 'home-notes', name: 'Notes', parent_id: 'home' })
    ];
    const payload = await buildPortablePayload(A, [], folders, [], '2026-12-29T00:00:00.000Z');

    const wire = await reencryptPortablePayload(B, payload, 'user-B', {
      newId: seqIds(),
      mergeInto: {
        folders: [
          { id: 'b-work', name: 'Work' },
          { id: 'b-work-notes', name: 'Notes', parent_id: 'b-work' }
        ],
        tags: []
      }
    });

    // Work and Work/Notes exist; Home and Home/Notes are new. Home/Notes must
    // not be merged into Work/Notes just because both are called "Notes".
    expect(wire.merged.folders).toBe(2);
    expect(wire.idMaps.folders.get('work')).toBe('b-work');
    expect(wire.idMaps.folders.get('work-notes')).toBe('b-work-notes');
    const names = await Promise.all(
      wire.folders.map((f) => B.decryptText(field(f, 'name_encrypted')))
    );
    expect(names.sort()).toEqual(['Home', 'Notes']);
    const homeNotes = wire.folders.find((f) => f.id === wire.idMaps.folders.get('home-notes'))!;
    expect(homeNotes.parent_id).toBe(wire.idMaps.folders.get('home'));
  });

  it('a new subfolder of a merged folder hangs under the existing one', async () => {
    const folders = [
      await makeStoredFolder(A, { id: 'work', name: 'Work' }),
      await makeStoredFolder(A, { id: 'q4', name: 'Q4', parent_id: 'work' })
    ];
    const payload = await buildPortablePayload(A, [], folders, [], '2026-12-29T00:00:00.000Z');

    const wire = await reencryptPortablePayload(B, payload, 'user-B', {
      newId: seqIds(),
      mergeInto: { folders: [{ id: 'b-work', name: 'Work' }], tags: [] }
    });

    expect(wire.folders).toHaveLength(1);
    expect(wire.folders[0].parent_id).toBe('b-work');
  });

  it('does not merge a trashed or archived backup folder, nor anything below it', async () => {
    const folders = [
      await makeStoredFolder(A, { id: 'old', name: 'Old', is_archived: true }),
      await makeStoredFolder(A, { id: 'old-sub', name: 'Sub', parent_id: 'old' })
    ];
    const payload = await buildPortablePayload(A, [], folders, [], '2026-12-29T00:00:00.000Z');
    // A second folder that carries the archive marker in its bundle.
    payload.data.folders.push({
      id: 'shelf',
      name: 'Shelf',
      archived_at: '2026-10-01T00:00:00.000Z',
      order_index: 0,
      is_archived: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-02T00:00:00.000Z'
    });

    const wire = await reencryptPortablePayload(B, payload, 'user-B', {
      newId: seqIds(),
      mergeInto: {
        folders: [
          { id: 'b-old', name: 'Old' },
          { id: 'b-old-sub', name: 'Sub', parent_id: 'b-old' },
          { id: 'b-shelf', name: 'Shelf' }
        ],
        tags: []
      }
    });

    // Merging them into visible folders would bring their notes back among
    // the active ones.
    expect(wire.merged.folders).toBe(0);
    expect(wire.folders).toHaveLength(3);
  });

  it('two backup tags that merge into one existing tag are listed once on the note', async () => {
    const tags = [
      await makeStoredTag(A, { id: 't1', name: 'todo' }),
      await makeStoredTag(A, { id: 't2', name: 'TODO' })
    ];
    const notes = [
      await makeStoredNote(A, {
        id: 'n1',
        title: 'Both',
        content: 'x',
        meta: { is_pinned: false, is_starred: false, tags: ['t1', 't2'] }
      })
    ];
    const payload = await buildPortablePayload(A, notes, [], tags, '2026-12-29T00:00:00.000Z');

    const wire = await reencryptPortablePayload(B, payload, 'user-B', {
      newId: seqIds(),
      mergeInto: { folders: [], tags: [{ id: 'b-todo', name: 'Todo' }] }
    });

    const meta = await decodeNoteMetadata(B, field(wire.notes[0], 'metadata_encrypted'));
    expect(meta?.tags).toEqual(['b-todo']);
    expect(wire.merged.tags).toBe(2);
  });

  it('without merge targets every folder and tag is new, as before', async () => {
    const folders = [await makeStoredFolder(A, { id: 'fa', name: 'Work' })];
    const tags = [await makeStoredTag(A, { id: 'ta', name: 'urgent' })];
    const payload = await buildPortablePayload(A, [], folders, tags, '2026-12-29T00:00:00.000Z');

    const wire = await reencryptPortablePayload(B, payload, 'user-B', { newId: seqIds() });

    expect(wire.folders).toHaveLength(1);
    expect(wire.tags).toHaveLength(1);
    expect(wire.merged).toEqual({ folders: 0, tags: 0 });
  });
});
