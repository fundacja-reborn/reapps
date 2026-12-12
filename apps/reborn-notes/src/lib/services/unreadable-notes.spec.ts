import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { get } from 'svelte/store';
import {
  mergeUnreadableNotes,
  estimatePlaintextBytes,
  toUnreadableNote,
  readableTitle,
  loadedKeyReadsPage,
  loadUnreadableNotes,
  applyUnreadableNotesChange,
  clearUnreadableNotes,
  unreadableNotes,
  type UnreadableNote
} from './unreadable-notes';

function entry(id: string, updated_at: string): UnreadableNote {
  return {
    id,
    updated_at,
    created_at: '2026-06-17T11:56:45.290Z',
    folder_id: null,
    in_trash: false,
    content_bytes: 2,
    title_encrypted: null
  };
}

const A = entry('a', '2026-06-20T16:12:27.119Z');
const B = entry('b', '2026-07-01T10:00:00.000Z');

/** `iv:ciphertext` as CryptoManager writes it: 12-byte IV, plaintext + 16-byte tag. */
function fakeCiphertext(plaintextBytes: number): string {
  const b64 = (n: number) => Buffer.alloc(n, 7).toString('base64');
  return `${b64(12)}:${b64(plaintextBytes + 16)}`;
}

describe('estimatePlaintextBytes', () => {
  it('reads the body size from an iv:ciphertext value, padding included', () => {
    for (const n of [0, 1, 2, 3, 100, 4097]) {
      expect(estimatePlaintextBytes(fakeCiphertext(n))).toBe(n);
    }
  });

  it("matches the reporter's note: 41 characters of ciphertext = 2 bytes of content", () => {
    expect(fakeCiphertext(2)).toHaveLength(41);
    expect(estimatePlaintextBytes(fakeCiphertext(2))).toBe(2);
  });

  it('says nothing for a value of another shape', () => {
    expect(estimatePlaintextBytes(undefined)).toBeNull();
    expect(estimatePlaintextBytes('')).toBeNull();
    expect(estimatePlaintextBytes('no-separator')).toBeNull();
    expect(estimatePlaintextBytes('a:b:c')).toBeNull();
    expect(estimatePlaintextBytes('iv:AAAA')).toBeNull(); // shorter than the tag
  });
});

describe('toUnreadableNote', () => {
  it('keeps the plaintext fields of the server row and the title ciphertext', () => {
    const title = fakeCiphertext(20);
    expect(
      toUnreadableNote({
        id: 'n',
        created_at: '2026-06-17T11:56:45.290Z',
        updated_at: '2026-06-20T16:12:27.119Z',
        folder_id: 'f1',
        deleted_at: '2026-06-21T00:00:00.000Z',
        title_encrypted: title,
        content_encrypted: fakeCiphertext(1500)
      })
    ).toEqual({
      id: 'n',
      created_at: '2026-06-17T11:56:45.290Z',
      updated_at: '2026-06-20T16:12:27.119Z',
      folder_id: 'f1',
      in_trash: true,
      content_bytes: 1500,
      title_encrypted: title
    });
  });

  it('treats the legacy is_archived flag as trash and drops a long title ciphertext', () => {
    const note = toUnreadableNote({
      id: 'n',
      created_at: 'c',
      updated_at: 'u',
      is_archived: true,
      title_encrypted: 'x'.repeat(3000)
    });
    expect(note.in_trash).toBe(true);
    expect(note.folder_id).toBeNull();
    expect(note.title_encrypted).toBeNull();
    expect(note.content_bytes).toBeNull();
  });
});

describe('readableTitle', () => {
  it('returns the title when the key reads it, trimmed', async () => {
    const note = { title_encrypted: 'iv:ct' };
    expect(await readableTitle(note, () => Promise.resolve('  Shopping list '))).toBe(
      'Shopping list'
    );
  });

  it('returns null when decryption fails, the title is blank or absent', async () => {
    expect(
      await readableTitle({ title_encrypted: 'iv:ct' }, () => Promise.reject(new Error('x')))
    ).toBeNull();
    expect(await readableTitle({ title_encrypted: 'iv:ct' }, () => Promise.resolve('  '))).toBeNull();
    const decrypt = vi.fn();
    expect(await readableTitle({ title_encrypted: null }, decrypt)).toBeNull();
    expect(decrypt).not.toHaveBeenCalled();
  });
});

describe('mergeUnreadableNotes', () => {
  it('adds new failures, oldest first', () => {
    expect(mergeUnreadableNotes([], { unreadable: [B, A], resolved: [] })).toEqual([A, B]);
  });

  it('drops notes stored this pull (rewritten under the right key) and deleted on purpose', () => {
    expect(mergeUnreadableNotes([A, B], { unreadable: [], resolved: ['a'] })).toEqual([B]);
  });

  it('a repeat failure replaces the older entry instead of duplicating it', () => {
    const later = { ...entry('a', '2026-08-01T00:00:00.000Z'), in_trash: true };
    expect(mergeUnreadableNotes([A], { unreadable: [later], resolved: [] })).toEqual([later]);
  });

  it('a reconcile drops entries the server no longer has (deleted on another device)', () => {
    expect(
      mergeUnreadableNotes([A, B], { unreadable: [], resolved: [], serverIds: new Set(['b']) })
    ).toEqual([B]);
  });

  it('without the server id set nothing is dropped for being absent', () => {
    expect(
      mergeUnreadableNotes([A, B], { unreadable: [], resolved: [], serverIds: null })
    ).toEqual([A, B]);
  });
});

describe('loadedKeyReadsPage', () => {
  const okDecrypt = () => Promise.resolve({});
  const failDecrypt = () => Promise.reject(new Error('OperationError'));

  it('says yes when other rows of the page decrypted while it was written', async () => {
    const verdict = await loadedKeyReadsPage({
      rejectedIds: new Set(['bad']),
      decryptedIds: new Set(['x', 'y']),
      rows: [],
      decrypt: vi.fn(failDecrypt)
    });
    expect(verdict).toBe(true);
  });

  it('samples rows already stored here (skipped by the page) - the stuck-watermark delta', async () => {
    // since = the bad row's updated_at: it leads the page, every other row is
    // already stored, so nothing decrypted while the page was written.
    const decrypt = vi.fn(okDecrypt);
    const verdict = await loadedKeyReadsPage({
      rejectedIds: new Set(['bad']),
      decryptedIds: new Set(),
      rows: [
        { id: 'bad', metadata_encrypted: 'iv:bad' },
        { id: 'r1', metadata_encrypted: 'iv:r1' },
        { id: 'r2', metadata_encrypted: 'iv:r2' },
        { id: 'r3', metadata_encrypted: 'iv:r3' }
      ],
      decrypt
    });
    expect(verdict).toBe(true);
    // Stops as soon as readable rows outnumber rejected ones (2 > 1).
    expect(decrypt).toHaveBeenCalledTimes(2);
    expect(decrypt).not.toHaveBeenCalledWith('iv:bad');
  });

  it('says no when the loaded key rejects the rest of the page too (wrong key on the device)', async () => {
    const verdict = await loadedKeyReadsPage({
      rejectedIds: new Set(['n1']),
      decryptedIds: new Set(),
      rows: [
        { id: 'n1', metadata_encrypted: 'iv:1' },
        { id: 'n2', metadata_encrypted: 'iv:2' },
        { id: 'n3', metadata_encrypted: 'iv:3' }
      ],
      decrypt: vi.fn(failDecrypt)
    });
    expect(verdict).toBe(false);
  });

  it('says no when rejected rows are the majority, even if some decrypt', async () => {
    // A device that once pushed rows under its own (foreign) key reads those,
    // but rejects the account's real notes: never offer to delete those.
    const verdict = await loadedKeyReadsPage({
      rejectedIds: new Set(['g1', 'g2', 'g3']),
      decryptedIds: new Set(['foreign']),
      rows: [],
      decrypt: vi.fn(okDecrypt)
    });
    expect(verdict).toBe(false);
  });

  it('says no for a page holding only the rejected row (nothing to compare with)', async () => {
    const verdict = await loadedKeyReadsPage({
      rejectedIds: new Set(['bad']),
      decryptedIds: new Set(),
      rows: [{ id: 'bad', metadata_encrypted: 'iv:bad' }],
      decrypt: vi.fn(okDecrypt)
    });
    expect(verdict).toBe(false);
  });

  it('skips rows without metadata and keeps to its budget', async () => {
    const decrypt = vi.fn(failDecrypt);
    const rows = [
      { id: 'bad', metadata_encrypted: 'iv:bad' },
      { id: 'empty', metadata_encrypted: '' },
      ...Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, metadata_encrypted: `iv:${i}` }))
    ];
    const verdict = await loadedKeyReadsPage({
      rejectedIds: new Set(['bad']),
      decryptedIds: new Set(),
      rows,
      decrypt
    });
    expect(verdict).toBe(false);
    // Budget = rejected rows + 3.
    expect(decrypt).toHaveBeenCalledTimes(4);
    expect(decrypt).not.toHaveBeenCalledWith('');
  });

  it('says no when nothing was rejected', async () => {
    const verdict = await loadedKeyReadsPage({
      rejectedIds: new Set(),
      decryptedIds: new Set(['x']),
      rows: [],
      decrypt: vi.fn(okDecrypt)
    });
    expect(verdict).toBe(false);
  });
});

describe('unreadable notes persistence', () => {
  let storage: Map<string, string>;

  beforeEach(() => {
    storage = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
      key: (i: number) => [...storage.keys()][i] ?? null,
      get length() {
        return storage.size;
      }
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    unreadableNotes.set([]);
  });

  it('records per account and publishes the list', () => {
    applyUnreadableNotesChange('user-1', { unreadable: [A], resolved: [] });
    expect(get(unreadableNotes)).toEqual([A]);
    expect(JSON.parse(storage.get('notes_unreadable_user-1')!)).toEqual([A]);

    unreadableNotes.set([]);
    loadUnreadableNotes('user-1');
    expect(get(unreadableNotes)).toEqual([A]);
    loadUnreadableNotes('user-2');
    expect(get(unreadableNotes)).toEqual([]);
  });

  it('removes the key once the list is empty', () => {
    applyUnreadableNotesChange('user-1', { unreadable: [A], resolved: [] });
    applyUnreadableNotesChange('user-1', { unreadable: [], resolved: ['a'] });
    expect(storage.has('notes_unreadable_user-1')).toBe(false);
    expect(get(unreadableNotes)).toEqual([]);
  });

  it('ignores a damaged stored value', () => {
    storage.set('notes_unreadable_user-1', '{not json');
    loadUnreadableNotes('user-1');
    expect(get(unreadableNotes)).toEqual([]);
    storage.set('notes_unreadable_user-1', JSON.stringify([A, { id: 1 }, 'x']));
    loadUnreadableNotes('user-1');
    expect(get(unreadableNotes)).toEqual([A]);
  });

  it('keeps an entry with missing details, marking them unknown', () => {
    storage.set(
      'notes_unreadable_user-1',
      JSON.stringify([{ id: 'old', updated_at: '2026-06-20T16:12:27.119Z', content_bytes: -3 }])
    );
    loadUnreadableNotes('user-1');
    expect(get(unreadableNotes)).toEqual([
      {
        id: 'old',
        updated_at: '2026-06-20T16:12:27.119Z',
        created_at: '2026-06-20T16:12:27.119Z',
        folder_id: null,
        in_trash: false,
        content_bytes: null,
        title_encrypted: null
      }
    ]);
  });

  it('clear forgets every account and leaves other keys alone', () => {
    applyUnreadableNotesChange('user-1', { unreadable: [A], resolved: [] });
    applyUnreadableNotesChange('user-2', { unreadable: [B], resolved: [] });
    storage.set('notes_delta_since_user-1', '2026-12-12T00:00:00.000Z');
    clearUnreadableNotes();
    expect([...storage.keys()]).toEqual(['notes_delta_since_user-1']);
    expect(get(unreadableNotes)).toEqual([]);
  });
});
