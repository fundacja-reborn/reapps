import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Regression: a note read late must never land in another note (2026-12-12).
 *
 * Found while testing a 416 KB note on an iPad: tapping it and then a small
 * note within the seconds the large one took to read left the editor showing
 * the large note's title and text while the small note was the open one, and
 * the next edit saved that text into the small note (reproduced on localprod:
 * the small note was renamed and overwritten). loadNote wrote title/content
 * after its await without checking that it was still the latest load;
 * refreshFromStorage had the same gap and could also overwrite text typed
 * during its read.
 *
 * Behavioural, not source-level: the runes are stubbed as plain values (the
 * class only needs their initial values here) and the storage modules are
 * mocked, so the awaits can be resolved in any order.
 */

const { loadNote, update } = vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>;
  g.$state = <T>(value: T) => value;
  g.$derived = <T>(value: T) => value;
  return { loadNote: vi.fn(), update: vi.fn() };
});

vi.mock('$lib/stores/notes.store', () => ({
  notesStore: { loadNote, update, refresh: vi.fn() }
}));
vi.mock('$lib/services/note.service', () => ({
  saveVersionSnapshot: vi.fn(async () => {}),
  saveBaselineSnapshot: vi.fn(async () => {}),
  discardIfEphemeral: vi.fn(async () => false)
}));
vi.mock('$lib/stores/i18n.store', async () => {
  const { readable } = await import('svelte/store');
  return { t: readable((key: string) => key) };
});
vi.mock('@reborn/utils', () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() })
}));
vi.mock('@reborn/types', () => ({ MAX_NOTE_CONTENT_BYTES: 500_000 }));

import { noteDetailService as service } from './note-detail.service.svelte';

type StoredNote = { id: string; title: string; content: string; folder_id: string | null };

function note(id: string, title: string, content: string): StoredNote {
  return { id, title, content, folder_id: null };
}

/** A storage read that resolves only when the test says so. */
function pendingRead() {
  let resolve!: (n: StoredNote) => void;
  const promise = new Promise<StoredNote>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.useRealTimers();
  loadNote.mockReset();
  update.mockReset();
  update.mockResolvedValue(undefined);
  service.reset();
});

afterEach(() => {
  service.reset();
});

describe('loadNote - the latest tap owns the editor', () => {
  it('a large note read after a later tap does not replace the note opened last', async () => {
    const big = pendingRead();
    loadNote.mockImplementation((id: string) =>
      id === 'big' ? big.promise : Promise.resolve(note('small', 'SMALL-B', 'Note B text'))
    );

    const first = service.loadNote('big');
    const second = service.loadNote('small');
    await second;
    expect(service.title).toBe('SMALL-B');

    big.resolve(note('big', 'BIG-TEST', '# a very long note'));
    await first;

    expect(service.getNoteId()).toBe('small');
    expect(service.title).toBe('SMALL-B');
    expect(service.content).toBe('Note B text');
  });

  it('the next edit saves the open note with its own text', async () => {
    const big = pendingRead();
    loadNote.mockImplementation((id: string) =>
      id === 'big' ? big.promise : Promise.resolve(note('small', 'SMALL-B', 'Note B text'))
    );

    const first = service.loadNote('big');
    await service.loadNote('small');
    big.resolve(note('big', 'BIG-TEST', '# a very long note'));
    await first;

    service.setContentDebounced('Note B text, edited');
    await service.flushPendingSave();

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('small', 'SMALL-B', 'Note B text, edited');
  });

  it('a load still in flight does not fill the state after reset()', async () => {
    const big = pendingRead();
    loadNote.mockReturnValue(big.promise);

    const load = service.loadNote('big');
    await flush();
    service.reset();
    big.resolve(note('big', 'BIG-TEST', '# a very long note'));
    await load;

    expect(service.getNoteId()).toBeNull();
    expect(service.title).toBe('');
    expect(service.content).toBe('');
  });
});

describe('refreshFromStorage - a late read stays with its note', () => {
  it('does not write the old note into a note opened during the read', async () => {
    loadNote.mockResolvedValueOnce(note('a', 'Note A', 'A text'));
    await service.loadNote('a');

    const stale = pendingRead();
    loadNote.mockReturnValueOnce(stale.promise);
    const refresh = service.refreshFromStorage();

    loadNote.mockResolvedValueOnce(note('b', 'Note B', 'B text'));
    await service.loadNote('b');

    stale.resolve(note('a', 'Note A', 'A text from the server'));
    await refresh;

    expect(service.getNoteId()).toBe('b');
    expect(service.title).toBe('Note B');
    expect(service.content).toBe('B text');
  });

  it('keeps text typed while the read was in flight', async () => {
    loadNote.mockResolvedValueOnce(note('a', 'Note A', 'A text'));
    await service.loadNote('a');

    const read = pendingRead();
    loadNote.mockReturnValueOnce(read.promise);
    const refresh = service.refreshFromStorage();

    service.setContentDebounced('A text, typed during the read');
    read.resolve(note('a', 'Note A', 'A text from the server'));
    await refresh;

    expect(service.content).toBe('A text, typed during the read');
  });
});

describe('isLoading - nothing is saved before the note is in the buffer (2026-12-13)', () => {
  // A long note takes a while to read and decrypt (1-2 s on a phone). The
  // buffer holds the previous note, or nothing after the list cleared it, so an
  // edit or a flush in that gap would write the wrong title and text - an
  // empty note body - under the new id.

  it('is set while the note is read and cleared once its text is in', async () => {
    const big = pendingRead();
    loadNote.mockReturnValue(big.promise);

    const load = service.loadNote('big');
    await flush();
    expect(service.isLoading).toBe(true);

    big.resolve(note('big', 'BIG-TEST', '# a very long note'));
    await load;
    expect(service.isLoading).toBe(false);
    expect(service.content).toBe('# a very long note');
  });

  it('shows the title and folder the list knows, and no text of the previous note', async () => {
    loadNote.mockResolvedValueOnce(note('a', 'Note A', 'A text'));
    await service.loadNote('a');

    const big = pendingRead();
    loadNote.mockReturnValueOnce(big.promise);
    const load = service.loadNote('big', { title: 'BIG-TEST', folderId: 'f1' });
    await flush();
    expect(service.title).toBe('BIG-TEST');
    expect(service.folderId).toBe('f1');
    expect(service.content).toBe('');

    big.resolve(note('big', 'BIG-TEST', '# a very long note'));
    await load;
    expect(service.content).toBe('# a very long note');
    expect(update).not.toHaveBeenCalled();
  });

  it('keeps the text while the same note is read again', async () => {
    loadNote.mockResolvedValueOnce(note('a', 'Note A', 'A text'));
    await service.loadNote('a');
    const again = pendingRead();
    loadNote.mockReturnValueOnce(again.promise);
    const load = service.loadNote('a', { title: 'Note A', folderId: null });
    await flush();
    expect(service.content).toBe('A text');
    again.resolve(note('a', 'Note A', 'A text'));
    await load;
  });

  it('ignores a title edit made during the read and never saves the empty buffer', async () => {
    const big = pendingRead();
    loadNote.mockReturnValue(big.promise);

    const load = service.loadNote('big');
    await flush();
    service.setTitleDebounced('typed too early');
    expect(service.title).toBe('');
    expect(await service.flushPendingSave()).toBe(true);
    expect(update).not.toHaveBeenCalled();

    big.resolve(note('big', 'BIG-TEST', '# a very long note'));
    await load;
    expect(service.title).toBe('BIG-TEST');
    expect(service.hasPendingChanges()).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it('a tap on a third note during the read writes nothing into the second', async () => {
    loadNote.mockResolvedValueOnce(note('a', 'Note A', 'A text'));
    await service.loadNote('a');

    const big = pendingRead();
    loadNote.mockReturnValueOnce(big.promise);
    const second = service.loadNote('big');
    await flush();
    service.setContentDebounced('');
    service.setTitleDebounced('');

    loadNote.mockResolvedValueOnce(note('c', 'Note C', 'C text'));
    await service.loadNote('c');
    big.resolve(note('big', 'BIG-TEST', '# a very long note'));
    await second;

    expect(update).not.toHaveBeenCalled();
    expect(service.getNoteId()).toBe('c');
    expect(service.content).toBe('C text');
  });

  it('a debounce timer from the previous note does not fire into the next one', async () => {
    vi.useFakeTimers();
    loadNote.mockResolvedValueOnce(note('a', 'Note A', 'A text'));
    await service.loadNote('a');
    service.setTitleDebounced('Note A, renamed');
    // Saving A on the switch and the timer both happen; the timer must not save
    // A's buffer under B's id.
    const big = pendingRead();
    loadNote.mockReturnValueOnce(big.promise);
    const second = service.loadNote('big');
    await vi.advanceTimersByTimeAsync(5000);

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('a', 'Note A, renamed', 'A text');

    big.resolve(note('big', 'BIG-TEST', '# a very long note'));
    await second;
    await vi.advanceTimersByTimeAsync(5000);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('a failed read does not leave the note read-only', async () => {
    loadNote.mockRejectedValueOnce(new Error('IndexedDB closed'));
    await expect(service.loadNote('a')).rejects.toThrow('IndexedDB closed');
    expect(service.isLoading).toBe(false);
  });

  it('reset() during the read clears the flag', async () => {
    const big = pendingRead();
    loadNote.mockReturnValue(big.promise);
    const load = service.loadNote('big');
    await flush();
    service.reset();
    expect(service.isLoading).toBe(false);
    big.resolve(note('big', 'BIG-TEST', '# a very long note'));
    await load;
    expect(service.isLoading).toBe(false);
  });
});
