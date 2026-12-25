import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { ACCOUNT_LOCAL_STORAGE } from '@reborn/storage';

/**
 * re/notes and re/task share one account and, on the web, one origin. Signing
 * out of re/notes (or deleting the account in it) cleared only its own
 * database: what re/task kept of the same account stayed in the browser
 * (audit 2026-12-25).
 *
 * Source-level: the auth store pulls in IndexedDB, crypto and SvelteKit
 * modules that are impractical to mount here. The clean-up itself is tested
 * in @reborn/storage (peer-app-data.spec.ts).
 */

const SRC = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(SRC, path), 'utf-8');

function between(src: string, from: string, to: string): string {
  const start = src.indexOf(from);
  expect(start, `not found: ${from}`).toBeGreaterThan(-1);
  const end = src.indexOf(to, start + from.length);
  expect(end, `not found after ${from}: ${to}`).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe('signing out removes the account from this device, not only from re/notes', () => {
  const logout = between(
    read('lib/stores/auth.store.ts'),
    'async function logout(): Promise<void> {',
    '  return {'
  );

  it('clears what re/task keeps, after its own data and before the hard redirect', () => {
    const own = logout.indexOf('await clearAllUserData()');
    const other = logout.indexOf("await clearPeerAppData('notes')");
    const redirect = logout.indexOf('window.location.href = ');
    expect(own).toBeGreaterThan(-1);
    expect(other, "await clearPeerAppData('notes') missing").toBeGreaterThan(own);
    expect(redirect, 'hard redirect missing').toBeGreaterThan(other);
  });

  it('still removes its own account entries itself', () => {
    expect(logout).toContain('forgetRememberedPlace()');
    expect(logout).toContain('clearNotesDeltaWatermark()');
  });
});

describe('the shared list names the keys this app writes', () => {
  // re/task removes these when re/notes is not open at its sign-out. A key
  // renamed here and not there would quietly stay behind.
  it('the remembered place', () => {
    expect(read('lib/stores/start-place.ts')).toContain(
      "const STORAGE_KEY = 'reborn-notes-last-place';"
    );
    expect(ACCOUNT_LOCAL_STORAGE.notes.keys).toEqual(['reborn-notes-last-place']);
  });

  it('the delta watermark and the unreadable-notes list', () => {
    expect(read('lib/services/notes-sync.service.ts')).toContain(
      "const WATERMARK_PREFIX = 'notes_delta_since_';"
    );
    expect(read('lib/services/unreadable-notes.ts')).toContain(
      "const STORAGE_PREFIX = 'notes_unreadable_';"
    );
    expect(ACCOUNT_LOCAL_STORAGE.notes.prefixes).toEqual([
      'notes_delta_since_',
      'notes_unreadable_'
    ]);
  });
});
