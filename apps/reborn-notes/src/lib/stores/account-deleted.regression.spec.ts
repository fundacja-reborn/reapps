import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * The account was deleted from another device: the refresh endpoint answers
 * `account_deleted`, and this device says so (banner, dialog with a sign-out,
 * footer, empty list) instead of "Session expired" and a password prompt that
 * can never succeed.
 *
 * Source-level: the store module pulls in IndexedDB stores and SvelteKit
 * modules that are impractical to mount here. The behaviour of the flag itself
 * is tested on the same few lines in re/task (session-expired.store.spec.ts),
 * the refresh wrapper in @reborn/auth (auth-fetch.spec.ts).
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

describe('a deleted account on another device', () => {
  it('keeps the session ended for as long as the page lives', () => {
    // Start-up and sign-in code clear `sessionExpired`; the reason must survive.
    const store = read('lib/stores/sync-status.store.ts');
    const rule = between(store, 'export const accountDeleted = writable(false);', '});');
    expect(rule).toContain('sessionExpired.subscribe((expired) => {');
    expect(rule).toContain('if (!expired && get(accountDeleted)) sessionExpired.set(true);');
  });

  it('is set together with the expired session by the refresh wrapper', () => {
    const handler = between(read('lib/utils/auth-fetch.ts'), 'onAccountDeleted: () => {', '});');
    expect(handler).toContain('accountDeleted.set(true)');
    expect(handler).toContain('sessionExpired.set(true)');
  });

  it('reaches the banner, the session prompt, the footer and the empty list', () => {
    const layout = read('routes/+layout.svelte');
    expect(layout.match(/accountDeleted=\{\$accountDeleted\}/g)).toHaveLength(2);
    expect(read('lib/components/sync/SyncStatusFooter.svelte')).toContain(
      "$accountDeleted ? $t('sync_status.account_deleted') : $t('sync_status.session_expired')"
    );
    expect(read('lib/components/NoteList.svelte')).toContain(
      "? $t('auth.session.empty_account_deleted')"
    );
  });
});
