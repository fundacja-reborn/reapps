/**
 * "What's new" after an update: open the dialog only for highlighted items,
 * otherwise light the unread dot.
 *
 * Called once the app is unlocked and showing content - the caller gates on
 * auth/unlock state, so the dialog never opens over a lock or auth screen. We
 * compare the running __APP_VERSION__ against the last version the user has
 * already seen release notes for, then summarize the items in that gap for this
 * app + platform:
 *   - a highlighted item (chosen at the content gate, guideline 68) opens the
 *     dialog directly, unless the user switched automatic opening off in
 *     Settings;
 *   - otherwise a `new` / `improved` item (or a highlight with automatic opening
 *     off) lights the unread dot on the avatar, the avatar-menu item and the
 *     Settings row; a fix-only gap stays quiet.
 *
 * The baseline moves only when the dialog is actually opened - by this check or
 * by hand (`markWhatsNewSeen`, called from the root layout whenever the dialog
 * opens). Small releases therefore pile up into the next dialog instead of each
 * interrupting on its own, and a still-locked session never burns the prompt.
 *
 * The baseline is scoped per app: Task and Notes share a browser origin, so a
 * single shared key let whichever app loaded first advance it and suppress the
 * other app's dialog even when each had its own notes. The pre-per-app key is
 * migrated on first read and dropped once both apps hold their own baseline.
 *
 * First run on a device records a baseline silently - new users are not greeted
 * with a changelog. Content is bundled and the check is local: the server never
 * learns the client version or what was viewed (guideline 62 zero-telemetry).
 */
import { browser } from '$app/environment';
import { compareVersions, summarizeUnseenReleaseNotes } from '@reborn/i18n';
import type { ReleaseApp, ReleasePlatform } from '@reborn/i18n';
import { createLogger } from '@reborn/utils';
import { openWhatsNew, whatsNew } from '$lib/stores/whats-new.svelte';

const logger = createLogger('notes:whats-new');

// Pre-per-app shared key (Task + Notes used the same one on this origin).
const LEGACY_KEY = 'whats_new_last_seen';
// Per-app baseline key, e.g. "whats_new_last_seen_notes".
const baselineKey = (app: ReleaseApp) => `whats_new_last_seen_${app}`;
// Per-app, per-device opt-out of the automatic dialog ("0" = off, absent = on).
const autoOpenKey = (app: ReleaseApp) => `whats_new_auto_open_${app}`;
// Apps sharing this browser origin. Used only to decide when the legacy shared
// key can be safely dropped: once every app holds its own baseline, none still
// needs the legacy value to migrate. Keep in sync with ReleaseApp - an extra
// entry only delays cleanup, a missing one risks dropping the key too early.
const ORIGIN_APPS: ReleaseApp[] = ['notes', 'task'];

// Latched only once we have actually opened the dialog (not on a no-op check),
// so re-running the gate after an unlock in the same page load never re-pops a
// dialog the user just closed - while a no-op first run (already up to date)
// does not latch, leaving the door open for a later legitimate open.
let shown = false;

export function maybeShowWhatsNew(app: ReleaseApp, platform: ReleasePlatform): void {
  if (!browser || shown) return;

  const current = __APP_VERSION__;
  const key = baselineKey(app);

  let lastSeen: string | null;
  try {
    lastSeen = localStorage.getItem(key);
    // Migrate the pre-per-app shared baseline on first read after the rename, so
    // the release shipping this fix still surfaces each app's own notes instead
    // of being swallowed by a fresh "first run" baseline.
    if (lastSeen === null) lastSeen = localStorage.getItem(LEGACY_KEY);
  } catch {
    return; // localStorage unavailable - harmless to re-check later
  }

  // First run on this device: record a baseline, don't greet new users.
  if (!lastSeen) {
    safeSet(key, current);
    return;
  }

  // Persist the (possibly migrated) baseline into the per-app key, so the legacy
  // fallback is not re-read every load and cleanup can proceed. The value does
  // not move here - only opening the dialog advances it.
  safeSet(key, lastSeen);

  // Nothing newer than what the user has already seen.
  if (compareVersions(current, lastSeen) <= 0) {
    whatsNew.unread = false;
    return;
  }

  const unseen = summarizeUnseenReleaseNotes({
    app,
    platform,
    lastSeenVersion: lastSeen,
    currentVersion: current
  });

  if (unseen.highlight && isWhatsNewAutoOpenEnabled(app)) {
    shown = true; // latch only on a real open
    logger.info(`Updated to ${current} - opening What's new`);
    openWhatsNew();
    markWhatsNewSeen(app);
    return;
  }

  // Not worth an interruption: keep the baseline, so these notes are still
  // unseen when the dialog next opens, and show the dot if there is more than
  // fixes.
  whatsNew.unread = unseen.notable;
}

/**
 * The dialog has been shown: everything up to the running version is seen.
 * Called by the root layout whenever the dialog opens (automatically, from the
 * avatar menu or from Settings), so the unread dot goes out and the next
 * post-update check starts from here. Never moves the baseline backwards (an
 * older build after a rollback must not replay notes already seen).
 */
export function markWhatsNewSeen(app: ReleaseApp): void {
  if (!browser) return;
  whatsNew.unread = false;
  const current = __APP_VERSION__;
  const key = baselineKey(app);
  let lastSeen: string | null;
  try {
    lastSeen = localStorage.getItem(key);
  } catch {
    return;
  }
  if (lastSeen && compareVersions(lastSeen, current) >= 0) return;
  safeSet(key, current);
}

/** Whether a highlighted update may open the dialog on its own (default: yes). */
export function isWhatsNewAutoOpenEnabled(app: ReleaseApp): boolean {
  if (!browser) return true;
  try {
    return localStorage.getItem(autoOpenKey(app)) !== '0';
  } catch {
    return true;
  }
}

/**
 * Settings switch "Open automatically after important updates". Stored only on
 * this device (like the baseline); off turns a highlight into the unread dot.
 */
export function setWhatsNewAutoOpen(app: ReleaseApp, enabled: boolean): void {
  if (!browser) return;
  try {
    if (enabled) localStorage.removeItem(autoOpenKey(app));
    else localStorage.setItem(autoOpenKey(app), '0');
  } catch {
    /* ignore */
  }
}

function safeSet(key: string, version: string): void {
  try {
    localStorage.setItem(key, version);
    // Drop the legacy shared key only once every origin app holds its own
    // baseline - removing it sooner would deny the other app the value it needs
    // to migrate. Until then the orphan is harmless (one short string), and for
    // a user who only ever opens one app it correctly lingers for the other.
    if (ORIGIN_APPS.every((a) => localStorage.getItem(baselineKey(a)) !== null)) {
      localStorage.removeItem(LEGACY_KEY);
    }
  } catch {
    /* ignore */
  }
}
