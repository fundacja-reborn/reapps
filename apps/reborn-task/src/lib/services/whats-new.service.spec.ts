// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * "What's new" after an update: dialog only for highlights, unread dot for the
 * rest, per-app baseline that moves only when the dialog is shown.
 *
 * Covers:
 *   - quiet updates: a highlight opens the dialog, `new` / `improved` light the
 *     dot, fix-only stays silent, and in both quiet cases the baseline does NOT
 *     move (the notes pile up into the next dialog);
 *   - opening the dialog by hand (`markWhatsNewSeen`) advances the baseline and
 *     clears the dot, never moving it backwards;
 *   - the Settings opt-out turns a highlight into the dot;
 *   - the per-app baseline regression: Task and Notes shared one key on the same
 *     origin, so the first app to load suppressed the other's dialog. The key is
 *     per app now, with the legacy one migrated and kept until BOTH apps own a
 *     baseline; new-user / already-seen behaviour unchanged.
 *
 * i18n is mocked: a local compareVersions (trivial, separately tested in the
 * package) keeps the test deterministic and off the live manifest, while
 * summarizeUnseenReleaseNotes is a spy so each test controls what the gap holds.
 */

vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/stores/whats-new.svelte', () => ({
  openWhatsNew: vi.fn(),
  whatsNew: { open: false, unread: false }
}));
vi.mock('@reborn/utils', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}));
vi.mock('@reborn/i18n', () => ({
  // Mirror of the package's pure x.y.z compare - kept inline so the service test
  // depends on neither the built package nor the live release manifest.
  compareVersions: (a: string, b: string) => {
    const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
    const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const d = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (d !== 0) return d > 0 ? 1 : -1;
    }
    return 0;
  },
  summarizeUnseenReleaseNotes: vi.fn()
}));

const APP = 'task' as const;
const OTHER_APP = 'notes' as const;
const LEGACY_KEY = 'whats_new_last_seen';
const OWN_KEY = `whats_new_last_seen_${APP}`;
const OTHER_KEY = `whats_new_last_seen_${OTHER_APP}`;
const AUTO_OPEN_KEY = `whats_new_auto_open_${APP}`;
const CURRENT = '0.38.0';
const PREVIOUS = '0.37.0';

const HIGHLIGHT = { highlight: true, notable: true };
const NOTABLE = { highlight: false, notable: true };
const FIXES_ONLY = { highlight: false, notable: false };

// Re-import per test: the module's `shown` latch and the per-app key resolution
// must start fresh each time.
async function load() {
  const svc = await import('./whats-new.service');
  const i18n = await import('@reborn/i18n');
  const store = await import('$lib/stores/whats-new.svelte');
  store.whatsNew.open = false;
  store.whatsNew.unread = false;
  return {
    ...svc,
    summarize: vi.mocked(i18n.summarizeUnseenReleaseNotes),
    openWhatsNew: vi.mocked(store.openWhatsNew),
    whatsNew: store.whatsNew
  };
}

describe('maybeShowWhatsNew - quiet updates', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    localStorage.clear();
    vi.stubGlobal('__APP_VERSION__', CURRENT);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a highlight in the gap opens the dialog and advances the baseline', async () => {
    localStorage.setItem(OWN_KEY, PREVIOUS);
    const { maybeShowWhatsNew, openWhatsNew, summarize, whatsNew } = await load();
    summarize.mockReturnValue(HIGHLIGHT);

    maybeShowWhatsNew(APP, 'web');

    expect(summarize).toHaveBeenCalledWith({
      app: APP,
      platform: 'web',
      lastSeenVersion: PREVIOUS,
      currentVersion: CURRENT
    });
    expect(openWhatsNew).toHaveBeenCalledTimes(1);
    expect(whatsNew.unread).toBe(false);
    expect(localStorage.getItem(OWN_KEY)).toBe(CURRENT);
  });

  it('new / improved without a highlight: unread dot, no dialog, baseline kept', async () => {
    localStorage.setItem(OWN_KEY, PREVIOUS);
    const { maybeShowWhatsNew, openWhatsNew, summarize, whatsNew } = await load();
    summarize.mockReturnValue(NOTABLE);

    maybeShowWhatsNew(APP, 'web');

    expect(openWhatsNew).not.toHaveBeenCalled();
    expect(whatsNew.unread).toBe(true);
    expect(localStorage.getItem(OWN_KEY)).toBe(PREVIOUS);
  });

  it('fix-only gap: no dot, no dialog, baseline kept for the next dialog', async () => {
    localStorage.setItem(OWN_KEY, PREVIOUS);
    const { maybeShowWhatsNew, openWhatsNew, summarize, whatsNew } = await load();
    summarize.mockReturnValue(FIXES_ONLY);

    maybeShowWhatsNew(APP, 'web');

    expect(openWhatsNew).not.toHaveBeenCalled();
    expect(whatsNew.unread).toBe(false);
    expect(localStorage.getItem(OWN_KEY)).toBe(PREVIOUS);
  });

  it('automatic opening switched off: a highlight lights the dot instead', async () => {
    localStorage.setItem(OWN_KEY, PREVIOUS);
    localStorage.setItem(AUTO_OPEN_KEY, '0');
    const { maybeShowWhatsNew, openWhatsNew, summarize, whatsNew } = await load();
    summarize.mockReturnValue(HIGHLIGHT);

    maybeShowWhatsNew(APP, 'web');

    expect(openWhatsNew).not.toHaveBeenCalled();
    expect(whatsNew.unread).toBe(true);
    expect(localStorage.getItem(OWN_KEY)).toBe(PREVIOUS);
  });

  it('re-running after an automatic open does not re-open (latch)', async () => {
    localStorage.setItem(OWN_KEY, PREVIOUS);
    const { maybeShowWhatsNew, openWhatsNew, summarize } = await load();
    summarize.mockReturnValue(HIGHLIGHT);

    maybeShowWhatsNew(APP, 'web');
    maybeShowWhatsNew(APP, 'web');

    expect(openWhatsNew).toHaveBeenCalledTimes(1);
  });

  it('opening by hand after a dot clears it, and a re-check stays quiet', async () => {
    localStorage.setItem(OWN_KEY, PREVIOUS);
    const { maybeShowWhatsNew, markWhatsNewSeen, openWhatsNew, summarize, whatsNew } = await load();
    summarize.mockReturnValue(NOTABLE);

    maybeShowWhatsNew(APP, 'web');
    expect(whatsNew.unread).toBe(true);

    markWhatsNewSeen(APP); // the layout calls this whenever the dialog opens
    expect(whatsNew.unread).toBe(false);
    expect(localStorage.getItem(OWN_KEY)).toBe(CURRENT);

    // e.g. the unlock gate re-runs in the same page load
    summarize.mockClear();
    maybeShowWhatsNew(APP, 'web');
    expect(summarize).not.toHaveBeenCalled();
    expect(whatsNew.unread).toBe(false);
    expect(openWhatsNew).not.toHaveBeenCalled();
  });

  it('already up to date: no dialog, no dot, no version check, baseline unchanged', async () => {
    localStorage.setItem(OWN_KEY, CURRENT);
    const { maybeShowWhatsNew, openWhatsNew, summarize, whatsNew } = await load();

    maybeShowWhatsNew(APP, 'web');

    expect(openWhatsNew).not.toHaveBeenCalled();
    expect(summarize).not.toHaveBeenCalled();
    expect(whatsNew.unread).toBe(false);
    expect(localStorage.getItem(OWN_KEY)).toBe(CURRENT);
  });
});

describe('markWhatsNewSeen - opening the dialog by hand', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    localStorage.clear();
    vi.stubGlobal('__APP_VERSION__', CURRENT);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('advances the baseline to the running version and clears the dot', async () => {
    localStorage.setItem(OWN_KEY, PREVIOUS);
    const { markWhatsNewSeen, whatsNew } = await load();
    whatsNew.unread = true;

    markWhatsNewSeen(APP);

    expect(localStorage.getItem(OWN_KEY)).toBe(CURRENT);
    expect(whatsNew.unread).toBe(false);
  });

  it('records the baseline when none exists yet', async () => {
    const { markWhatsNewSeen } = await load();

    markWhatsNewSeen(APP);

    expect(localStorage.getItem(OWN_KEY)).toBe(CURRENT);
  });

  it('never moves the baseline backwards (older build after a rollback)', async () => {
    localStorage.setItem(OWN_KEY, '0.39.0');
    const { markWhatsNewSeen } = await load();

    markWhatsNewSeen(APP);

    expect(localStorage.getItem(OWN_KEY)).toBe('0.39.0');
  });

  it('touches only its own app baseline', async () => {
    localStorage.setItem(OWN_KEY, PREVIOUS);
    localStorage.setItem(OTHER_KEY, PREVIOUS);
    const { markWhatsNewSeen } = await load();

    markWhatsNewSeen(APP);

    expect(localStorage.getItem(OTHER_KEY)).toBe(PREVIOUS);
  });
});

describe('automatic opening setting', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
  });

  it('is on by default and stored per device only when switched off', async () => {
    const { isWhatsNewAutoOpenEnabled, setWhatsNewAutoOpen } = await load();
    expect(isWhatsNewAutoOpenEnabled(APP)).toBe(true);

    setWhatsNewAutoOpen(APP, false);
    expect(localStorage.getItem(AUTO_OPEN_KEY)).toBe('0');
    expect(isWhatsNewAutoOpenEnabled(APP)).toBe(false);
    // per app: the other app keeps its own default
    expect(isWhatsNewAutoOpenEnabled(OTHER_APP)).toBe(true);

    setWhatsNewAutoOpen(APP, true);
    expect(localStorage.getItem(AUTO_OPEN_KEY)).toBeNull();
    expect(isWhatsNewAutoOpenEnabled(APP)).toBe(true);
  });
});

describe('maybeShowWhatsNew - per-app baseline', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    localStorage.clear();
    vi.stubGlobal('__APP_VERSION__', CURRENT);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('new user (no baseline at all): records a silent baseline, no dialog, no dot', async () => {
    const { maybeShowWhatsNew, openWhatsNew, summarize, whatsNew } = await load();

    maybeShowWhatsNew(APP, 'web');

    expect(openWhatsNew).not.toHaveBeenCalled();
    expect(summarize).not.toHaveBeenCalled();
    expect(whatsNew.unread).toBe(false);
    expect(localStorage.getItem(OWN_KEY)).toBe(CURRENT);
    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
  });

  it('migrates the legacy shared key so the gap is still checked from it', async () => {
    localStorage.setItem(LEGACY_KEY, PREVIOUS);
    const { maybeShowWhatsNew, openWhatsNew, summarize } = await load();
    summarize.mockReturnValue(HIGHLIGHT);

    maybeShowWhatsNew(APP, 'web');

    expect(summarize).toHaveBeenCalledWith({
      app: APP,
      platform: 'web',
      lastSeenVersion: PREVIOUS,
      currentVersion: CURRENT
    });
    expect(openWhatsNew).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(OWN_KEY)).toBe(CURRENT);
  });

  it('a quiet update persists the migrated baseline into the per-app key', async () => {
    localStorage.setItem(LEGACY_KEY, PREVIOUS);
    const { maybeShowWhatsNew, summarize } = await load();
    summarize.mockReturnValue(NOTABLE);

    maybeShowWhatsNew(APP, 'web');

    expect(localStorage.getItem(OWN_KEY)).toBe(PREVIOUS);
  });

  it('keeps the legacy key until the other app has migrated too', async () => {
    localStorage.setItem(LEGACY_KEY, PREVIOUS); // the other app has NOT migrated yet
    const { maybeShowWhatsNew, summarize } = await load();
    summarize.mockReturnValue(HIGHLIGHT);

    maybeShowWhatsNew(APP, 'web');

    // The other app still needs the legacy value to migrate, so it must survive.
    expect(localStorage.getItem(LEGACY_KEY)).toBe(PREVIOUS);
    expect(localStorage.getItem(OWN_KEY)).toBe(CURRENT);
  });

  it('drops the legacy key once both apps own a baseline', async () => {
    localStorage.setItem(LEGACY_KEY, PREVIOUS);
    localStorage.setItem(OTHER_KEY, CURRENT); // the other app already migrated
    const { maybeShowWhatsNew, summarize } = await load();
    summarize.mockReturnValue(FIXES_ONLY);

    maybeShowWhatsNew(APP, 'web');

    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
    expect(localStorage.getItem(OWN_KEY)).toBe(PREVIOUS);
    expect(localStorage.getItem(OTHER_KEY)).toBe(CURRENT);
  });
});
