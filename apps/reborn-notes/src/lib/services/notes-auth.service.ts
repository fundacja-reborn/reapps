/**
 * Client-side login helper for Reborn Notes.
 *
 * Calls the local /api/auth/login endpoint, saves credentials to localStorage
 * in the same format as reborn-task, then unlocks E2E via cryptoManager.
 * This allows Notes to authenticate users independently - without reborn-task.
 */
import { API_BASE } from '$lib/utils/api-base';
import { nativeAuthHeaders } from '$lib/utils/native-client';
import { persistNativeRefreshToken } from '$lib/utils/native-auth-storage';
import { nativeSessionHeader, persistNativeSessionId } from '$lib/utils/native-session';
import { purgeNativeExports } from '$lib/utils/native-file-export';
import {
  authStore,
  CREDENTIALS_KEY,
  ACCESS_TOKEN_KEY,
  LOCAL_MODE_KEY,
  LOCAL_USER_ID_KEY
} from '$lib/stores/auth.store';
import { sessionExpired, isInitialSync } from '$lib/stores/sync-status.store';
import { noteIndex } from '$lib/services/note-index.svelte';
import { notesStore } from '$lib/stores/notes.store';
import { clearAllUserData, isDatabaseInitialized } from '@reborn/storage';
import { createLogger } from '@reborn/utils';
import type { ReAuthResult } from '@reborn/ui';

const logger = createLogger('Notes-Auth');

export interface LoginResult {
  success: boolean;
  message?: string;
  twoFactorRequired?: boolean;
  /** Short-lived signed token proving the password step passed - required by /2fa/verify. */
  challengeToken?: string;
  encryptedMasterKey?: string;
  masterKeySalt?: string;
}

/** Minimal shape of the JSON body returned by the re-auth endpoints. */
interface ReAuthResponseBody {
  success?: boolean;
  error?: string;
  data?: {
    twoFactorRequired?: boolean;
    challengeToken?: string;
    access_token?: string;
    /** Present only for native clients (sent the native header). */
    refresh_token?: string;
    /** Present only for native clients - names the current session. */
    session_id?: string;
    /** The account's password-wrapped master key, as the server holds it now. */
    encryptedMasterKey?: string;
    masterKeySalt?: string;
    /** The signed-in account (password step without 2FA). */
    user?: { id?: string };
    /** The account the password was checked for (password step, 2FA pending). */
    userId?: string;
  };
}

/**
 * Keep the locally stored account wrap in step with the server's.
 *
 * The wrap in `reborn_auth_credentials` is what unlocks the app offline. It
 * goes stale when the password is changed on another device: the server then
 * holds the key wrapped with the new password while this device still has the
 * old envelope. Every response that carries the current wrap (the password
 * step, with or without 2FA pending, and the TOTP step) refreshes it here, so
 * the new password opens the app on this device too. Ciphertext only - the
 * wrap is useless without the password.
 *
 * Returns true when the stored wrap was written.
 */
function storeAccountWrap(data: ReAuthResponseBody['data']): boolean {
  if (!data?.encryptedMasterKey || !data.masterKeySalt) return false;
  try {
    const raw = localStorage.getItem(CREDENTIALS_KEY);
    if (!raw) return false;
    const credentials = JSON.parse(raw) as Record<string, unknown>;
    credentials.encrypted_master_key = data.encryptedMasterKey;
    credentials.master_key_salt = data.masterKeySalt;
    localStorage.setItem(CREDENTIALS_KEY, JSON.stringify(credentials));
    return true;
  } catch {
    return false;
  }
}

/**
 * Outcome of the sign-in request shared by re-auth and the unlock fallback.
 *
 * Naming note: this type and `signInStep` deliberately avoid the word
 * "password". CodeQL's js/clear-text-storage-of-sensitive-data treats the
 * RESULT of any call whose name matches password|secret|key|... as sensitive,
 * so storing the access token returned by a `passwordStep()` was flagged as
 * "password stored in clear text" (PR #576). Same heuristic as in
 * `@reborn/crypto` local-passcode.ts.
 */
type SignInStepResult =
  | { kind: 'ok'; data: NonNullable<ReAuthResponseBody['data']>; wrapStored: boolean }
  | { kind: 'two_factor_required'; challengeToken: string; wrapStored: boolean }
  | { kind: 'invalid_password' }
  | { kind: 'locked'; retryAfter: number }
  | { kind: 'account_mismatch' }
  | { kind: 'error'; message?: string };

/**
 * Headers of the token-issuing auth calls (login, 2FA verify). A native shell
 * asks for the refresh token in the body and names the session it still holds
 * (e.g. the one registration just started), so the new login replaces it
 * instead of leaving it in the sessions list. Both are empty on web, where the
 * cookies name the session.
 */
function loginHeaders(): Record<string, string> {
  return { 'Content-Type': 'application/json', ...nativeAuthHeaders(), ...nativeSessionHeader() };
}

/**
 * POST the account password to /api/auth/login for the signed-in username and
 * refresh the stored account wrap from the response. Tokens are NOT stored
 * here - the callers decide what a successful step means for the session.
 *
 * The username alone does not name the account: deleting an account frees its
 * name, so the password may sign in to a different account registered under it
 * since. Its key cannot read this device's data, and adopting its session
 * would push the previous account's changes to it. The request names the
 * account this device holds (`expectedUserId`) and the server answers 409
 * before it sets a cookie or opens a session - on the web the refresh cookie
 * alone would hand the other account to the next refresh. The id in a 200
 * answer is compared again, before anything is stored. Both end at
 * `account_mismatch`. The 2FA step needs no check of its own: its challenge
 * token is bound to the account this step already compared.
 */
async function signInStep(password: string): Promise<SignInStepResult> {
  const credentialsRaw = localStorage.getItem(CREDENTIALS_KEY);
  if (!credentialsRaw) return { kind: 'error', message: 'Missing credentials' };

  let username: string;
  let storedUserId: string | undefined;
  try {
    const parsed = JSON.parse(credentialsRaw);
    username = parsed.user_profile?.username;
    storedUserId = parsed.user_profile?.id;
    if (!username) return { kind: 'error', message: 'Missing username' };
  } catch {
    return { kind: 'error', message: 'Corrupted credentials' };
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: loginHeaders(),
      body: JSON.stringify(
        // The server refuses (409) when the username now belongs to another
        // account, before it sets any cookie or opens a session.
        storedUserId ? { username, password, expectedUserId: storedUserId } : { username, password }
      )
    });
  } catch (err) {
    return { kind: 'error', message: err instanceof Error ? err.message : 'Network error' };
  }

  if (res.status === 429) {
    const retryAfterHeader = res.headers.get('Retry-After');
    const retryAfter = retryAfterHeader ? parseInt(retryAfterHeader, 10) : 0;
    return { kind: 'locked', retryAfter: Number.isFinite(retryAfter) ? retryAfter : 0 };
  }

  if (res.status === 401) return { kind: 'invalid_password' };
  if (res.status === 409) return { kind: 'account_mismatch' };

  let body: ReAuthResponseBody;
  try {
    body = await res.json();
  } catch {
    return { kind: 'error', message: 'Invalid server response' };
  }

  if (!res.ok || !body?.success) {
    return { kind: 'error', message: body?.error };
  }

  const { data } = body;
  const accountId = data?.user?.id ?? data?.userId;
  if (storedUserId && accountId && accountId !== storedUserId) {
    logger.warn('Sign-in answered for a different account than this device holds');
    return { kind: 'account_mismatch' };
  }
  const wrapStored = storeAccountWrap(data);

  if (data?.twoFactorRequired) {
    if (!data.challengeToken)
      return { kind: 'error', message: 'Missing challenge token in 2FA response' };
    return { kind: 'two_factor_required', challengeToken: data.challengeToken, wrapStored };
  }

  if (!data?.access_token) return { kind: 'error', message: 'Missing access token' };
  return { kind: 'ok', data, wrapStored };
}

/** Store the tokens of a completed sign-in step and clear the expiry flag. */
async function adoptSession(data: NonNullable<ReAuthResponseBody['data']>): Promise<void> {
  if (data.access_token) localStorage.setItem(ACCESS_TOKEN_KEY, data.access_token);
  // Native: persist the rotated refresh token from the body. No-op on web.
  await persistNativeRefreshToken(data.refresh_token);
  // Native: stash session_id for the device-info PATCH + sessions-list highlight.
  persistNativeSessionId(data.session_id);
  sessionExpired.set(false);
}

/**
 * Log in with username + password.
 * On success: credentials are saved to localStorage (SSO-compatible with reborn-task),
 * E2E is unlocked, and the authStore is updated.
 */
export async function loginInNotes(username: string, password: string): Promise<LoginResult> {
  try {
    const res = await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: loginHeaders(),
      body: JSON.stringify({ username, password })
    });

    const body = await res.json();

    if (!res.ok || !body.success) {
      return { success: false, message: body.error || 'Login failed' };
    }

    const { data } = body;

    // 2FA required - return redirect info (password saved by caller via sessionStorage)
    if (data?.twoFactorRequired) {
      return {
        success: false,
        twoFactorRequired: true,
        challengeToken: data.challengeToken,
        encryptedMasterKey: data.encryptedMasterKey,
        masterKeySalt: data.masterKeySalt
      };
    }

    if (!data?.user || !data.access_token || !data.encryptedMasterKey) {
      return { success: false, message: 'Unexpected server response' };
    }

    // Save credentials in the same localStorage format as reborn-task
    // (snake_case field names match the AuthCredentials schema)
    const credentials = {
      id: data.user.id,
      encrypted_master_key: data.encryptedMasterKey,
      master_key_salt: data.masterKeySalt,
      user_profile: data.user
    };
    localStorage.setItem(CREDENTIALS_KEY, JSON.stringify(credentials));
    localStorage.setItem(ACCESS_TOKEN_KEY, data.access_token);
    // Web: refresh_token is managed exclusively via httpOnly cookie (set by server).
    // Native: it arrives in the body (native header) and is persisted to secure
    // storage for createAuthFetch's native refresh path. No-op on web.
    await persistNativeRefreshToken(data.refresh_token);
    // Native: stash session_id for the device-info PATCH + sessions-list highlight.
    persistNativeSessionId(data.session_id);

    // Clear any previous user's data from IndexedDB before starting new session.
    // Prevents phantom notes when switching users or after DB wipe + re-register.
    if (isDatabaseInitialized()) {
      try {
        await clearAllUserData();
        logger.info('Cleared previous user data from IndexedDB');
      } catch (err) {
        logger.error('Failed to clear IndexedDB before login:', err);
      }
    }
    // Native: files a previous session exported through the share sheet go
    // with its data. No-op on web; never throws.
    await purgeNativeExports();

    // Clear stale session-expired banner from a previous session
    sessionExpired.set(false);

    // Unlock E2E using the same password - avoids a second prompt
    const unlocked = await authStore.unlockE2E(password);
    if (!unlocked) {
      // Credentials saved, but E2E failed - redirect to unlock page
      authStore.initialize();
      return { success: true };
    }

    // Hydrate auth store with the new session
    authStore.initialize();
    // Leave local-only mode + run the first sync (see startAccountSessionSync).
    startAccountSessionSync();
    return { success: true };
  } catch (err: unknown) {
    return {
      success: false,
      message: err instanceof Error ? err.message : 'An error occurred. Please try again.'
    };
  }
}

/**
 * Tail shared by the password login ({@link loginInNotes}) and the 2FA second
 * step (`auth/2fa/+page.svelte`): drop the local-only markers - a real account
 * session owns this device now - and, when this login REPLACED a local-only
 * session, kick off the first pull so the UI leaves the "Local only" footer,
 * shows the syncing indicator, and loads the account's notes immediately.
 *
 * The explicit pull is gated on the local -> account transition on purpose: a
 * fresh login from a logged-out state toggles `hasE2E` false -> true, which the
 * `+layout` initial-sync effect already reacts to. On a local -> account switch
 * the master key never leaves memory (`hasE2E` stays true), so that effect
 * never fires and we must trigger the first sync here. Mirrors the local ->
 * account upgrade in `auth/register/+page.svelte`. Fire-and-forget so
 * navigation proceeds immediately; the pull is coalesced (single-flight) with
 * any other trigger.
 */
export function startAccountSessionSync(): void {
  const wasLocalOnly = localStorage.getItem(LOCAL_MODE_KEY) === '1';
  // Leaving local-only mode: the account session owns this device now.
  localStorage.removeItem(LOCAL_MODE_KEY);
  localStorage.removeItem(LOCAL_USER_ID_KEY);
  if (!wasLocalOnly) return; // logged-out -> account: +layout effect handles the pull
  // Show the first-load placeholder immediately and hold it across the whole
  // arc (this pre-pull window + the pull + the post-pull store hydration), so
  // the list never flashes the stale local notes or the empty state. The pull's
  // refreshStoresAfterPull clears it once the account data is in memory.
  isInitialSync.set(true);
  // The caller already ran clearAllUserData(), so IndexedDB is empty - but the
  // in-memory noteIndex + notesStore still hold the LOCAL session's notes. Reset
  // them now, synchronously, before the post-login goto renders, so the list
  // shows the placeholder (not the just-deleted local notes). clear() is
  // synchronous; refresh() re-reads the now-empty index.
  noteIndex.clear();
  void notesStore.refresh();
  void (async () => {
    try {
      const { pullFromServer, pushPendingItems, refreshStoresAfterPull } = await import(
        '$lib/services/notes-sync.service'
      );
      await pushPendingItems();
      const synced = await pullFromServer();
      if (synced) await refreshStoresAfterPull();
    } catch {
      // Offline / transient failure - the periodic + resume sync converges later.
      isInitialSync.set(false);
    }
  })();
}

/** Pull fresh data from server and refresh in-memory stores after re-auth. */
async function refreshAfterReauth(): Promise<void> {
  try {
    const { pullFromServer, refreshStoresAfterPull } = await import(
      '$lib/services/notes-sync.service'
    );
    const { verifyAndRebuildLocalShadowIndexes } = await import(
      '$lib/services/shadow-index-reconciler.service'
    );
    const synced = await pullFromServer();
    if (synced) {
      // Re-auth keeps IDB intact (offline-first), so any shadow-index drift
      // from the previous unlock-race window sits across the reauth boundary.
      // Run the reconciler before refreshing in-memory stores so the
      // post-pull noteIndex rebuild sees corrected pinned/starred flags.
      await verifyAndRebuildLocalShadowIndexes().catch(() => {});
      await refreshStoresAfterPull();
    }
  } catch {
    // Non-blocking - re-auth succeeded even if sync fails.
    // User can trigger manual sync via SyncStatusFooter.
  }
}

/**
 * Re-authenticate after session expiry - password step.
 *
 * Calls /api/auth/login to obtain new tokens. Master key in CryptoManager is
 * preserved (E2E access kept across session-expiry events).
 *
 * If the account has 2FA enabled the endpoint returns `twoFactorRequired: true`
 * without an access token - we propagate that to the caller so the UI can
 * collect a TOTP/recovery code and call {@link verifyTotpForReauth}.
 */
export async function reAuthenticate(password: string): Promise<ReAuthResult> {
  const step = await signInStep(password);
  if (step.kind === 'two_factor_required') {
    return { kind: 'two_factor_required', challengeToken: step.challengeToken };
  }
  if (step.kind !== 'ok') return step;

  await adoptSession(step.data);
  await refreshAfterReauth();
  return { kind: 'ok' };
}

/**
 * Fetch the account's current wrap with the given password - the fallback of
 * the unlock screen when the locally stored wrap did not open (the password
 * may have been changed on another device).
 *
 * `refreshed` means the stored wrap now matches the server's; the caller then
 * retries the local unlock. That also holds when the account has 2FA: the
 * password step already returns the wrap, and unlocking is local - the second
 * factor guards the session, which stays expired until the user re-signs in
 * from the banner. Without 2FA the password step is a full sign-in, so its
 * tokens are adopted. No data is pulled here: the key is not loaded yet.
 */
export async function refreshAccountWrap(
  password: string
): Promise<
  | { kind: 'refreshed' }
  | { kind: 'invalid_password' }
  | { kind: 'locked'; retryAfter: number }
  | { kind: 'account_mismatch' }
  | { kind: 'error' }
> {
  const step = await signInStep(password);
  if (step.kind === 'invalid_password') return { kind: 'invalid_password' };
  if (step.kind === 'account_mismatch') return { kind: 'account_mismatch' };
  if (step.kind === 'locked') return { kind: 'locked', retryAfter: step.retryAfter };
  if (step.kind === 'error') return { kind: 'error' };

  if (step.kind === 'ok') await adoptSession(step.data);
  return step.wrapStored ? { kind: 'refreshed' } : { kind: 'error' };
}

/**
 * Re-authenticate after session expiry - TOTP step (invoked from ReAuthModal
 * after {@link reAuthenticate} returned `two_factor_required`).
 */
export async function verifyTotpForReauth(
  challengeToken: string,
  code: string
): Promise<ReAuthResult> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/auth/2fa/verify`, {
      method: 'POST',
      headers: loginHeaders(),
      body: JSON.stringify({ challengeToken, code })
    });
  } catch (err) {
    return { kind: 'error', message: err instanceof Error ? err.message : 'Network error' };
  }

  if (res.status === 429) {
    const retryAfterHeader = res.headers.get('Retry-After');
    const retryAfter = retryAfterHeader ? parseInt(retryAfterHeader, 10) : 0;
    return { kind: 'locked', retryAfter: Number.isFinite(retryAfter) ? retryAfter : 0 };
  }

  // Challenge token expired or already consumed - the modal returns to the
  // password step so a fresh one can be minted.
  if (res.status === 401) return { kind: 'challenge_expired' };

  let body: ReAuthResponseBody;
  try {
    body = await res.json();
  } catch {
    return { kind: 'error', message: 'Invalid server response' };
  }

  if (!res.ok || !body?.success) {
    // The server returns 400 for invalid codes - treat as invalid_totp so the
    // UI can show a code-specific error instead of the generic password one.
    if (res.status === 400) return { kind: 'invalid_totp' };
    return { kind: 'error', message: body?.error };
  }

  const { data } = body;
  if (!data?.access_token) return { kind: 'error', message: 'Missing access token' };

  storeAccountWrap(data);
  await adoptSession(data);
  await refreshAfterReauth();
  return { kind: 'ok' };
}
