import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

/**
 * Audit 015 N4 - which paths remove the files the phones exported through
 * the share sheet (plaintext notes, recovery codes, 2FA backup codes):
 * `purgeNativeExports`. Logout itself is tested in auth.store.logout.spec.ts,
 * the Capacitor half in @reborn/platform's shell.spec.ts.
 *
 * Source-level, like start-page.regression.spec.ts: the pages and the login
 * service pull in IndexedDB, crypto and SvelteKit modules that are impractical
 * to mount here, and under vitest the native build flag is the web's `false`.
 */

const SRC = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(SRC, path), 'utf-8');

function between(src: string, from: string, to: string): string {
  const start = src.indexOf(from);
  expect(start, `not found: ${from}`).toBeGreaterThan(-1);
  const end = src.indexOf(to, start + from.length);
  expect(end, `not found after ${from}: ${to}`).toBeGreaterThan(start);
  return src.slice(start, end);
}

describe('the account leaves the device: exported files go', () => {
  it('logout awaits the removal before its hard redirect', () => {
    const logout = between(read('lib/stores/auth.store.ts'), 'async function logout()', 'return {');
    const purge = logout.indexOf('await purgeNativeExports()');
    expect(purge).toBeGreaterThan(-1);
    expect(logout.indexOf('window.location.href = ')).toBeGreaterThan(purge);
  });

  it('account deletion and logout everywhere end in that logout', () => {
    const deletion = between(
      read('routes/settings/security/delete-account/+page.svelte'),
      'async function handleDelete(',
      '</script>'
    );
    expect(deletion).toContain('authStore.logout()');
    const everywhere = between(
      read('routes/settings/security/sessions/+page.svelte'),
      'async function logoutAll()',
      '</script>'
    );
    expect(everywhere).toContain('authStore.logout()');
  });

  it('passcode reset (local-only data wipe) awaits it before the redirect', () => {
    const reset = between(read('routes/auth/lock/+page.svelte'), 'async function handleReset()', '</script>');
    const purge = reset.indexOf('await purgeNativeExports()');
    expect(purge).toBeGreaterThan(-1);
    expect(reset.indexOf('window.location.href = ')).toBeGreaterThan(purge);
  });

  it("another account's login replaces the previous one's data and files", () => {
    const login = between(
      read('lib/services/notes-auth.service.ts'),
      'export async function loginInNotes(',
      'startAccountSessionSync();'
    );
    const wipe = login.indexOf('await clearAllUserData()');
    expect(wipe).toBeGreaterThan(-1);
    expect(login.indexOf('await purgeNativeExports()')).toBeGreaterThan(wipe);

    const twoFactor = between(
      read('routes/auth/2fa/+page.svelte'),
      "sessionStorage.removeItem('2fa_pending_password');",
      'authStore.unlockE2E(savedPassword)'
    );
    expect(twoFactor).toContain('await clearAllUserData()');
    expect(twoFactor).toContain('await purgeNativeExports()');
  });

  it('only the export wrapper reaches the Capacitor purge', () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => file !== 'lib/utils/native-file-export.ts')
      .filter((file) => /\bpurgeExportCache\(/.test(read(file)));
    expect(offenders).toEqual([]);
  });
});

describe('start-up sweep of exported files', () => {
  it('runs deferred, in the native branch, and spares an export of this run', () => {
    const layout = read('routes/+layout.svelte');
    const native = between(layout, 'if (__REBORN_NATIVE__) {\n      // App Lock', 'return () => {');
    const timer = between(native, 'deferredBootTimer = setTimeout(', '}, 3000);');
    expect(timer).toContain('void purgeNativeExports({ earlierRunsOnly: true })');
  });
});

describe('locking the app keeps the files of this session (guideline 66)', () => {
  it('lockAppNow does not purge', () => {
    const lock = between(read('lib/stores/auth.store.ts'), 'function lockAppNow(): void {', '\n  }');
    expect(lock).not.toContain('purge');
  });
});

/** `.ts` / `.svelte` sources under src/, relative to it, specs excluded. */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (/\.(ts|svelte)$/.test(name) && !/\.(spec|test)\.ts$/.test(name)) {
      out.push(relative(SRC, path));
    }
  }
  return out.sort();
}
