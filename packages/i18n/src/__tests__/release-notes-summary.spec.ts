import { describe, expect, it, vi } from 'vitest';

/**
 * `summarizeUnseenReleaseNotes` on a fixed manifest.
 *
 * The live manifest (covered by release-notes.test.ts) may hold no highlighted
 * item at a given time, so the highlight rules are pinned here against a small
 * synthetic history instead:
 *   - a highlighted item opens the dialog, whatever its category (a data-loss
 *     fix can be one);
 *   - `new` / `improved` light the unread dot, fix-only windows stay quiet;
 *   - the per-platform trigger filter and the (lastSeen, current] window apply.
 */
vi.mock('../release-notes/manifest.json', () => ({
  default: [
    {
      version: '1.4.0',
      date: '2026-12-04',
      items: [{ id: '1.4.0-task-better', category: 'improved', apps: ['task'], platforms: 'all' }]
    },
    {
      version: '1.3.0',
      date: '2026-12-03',
      items: [{ id: '1.3.0-small-fix', category: 'fixed', apps: ['notes'], platforms: 'all' }]
    },
    {
      version: '1.2.0',
      date: '2026-12-02',
      items: [
        {
          id: '1.2.0-data-loss-fix',
          category: 'fixed',
          apps: ['notes'],
          platforms: 'all',
          highlight: true
        }
      ]
    },
    {
      version: '1.1.0',
      date: '2026-12-01',
      items: [
        { id: '1.1.0-ios-only', category: 'new', apps: ['notes'], platforms: ['ios'], highlight: true }
      ]
    },
    {
      version: '1.0.0',
      date: '2026-11-30',
      items: [{ id: '1.0.0-feature', category: 'new', apps: ['notes'], platforms: 'all' }]
    }
  ]
}));

const { summarizeUnseenReleaseNotes } = await import('../release-notes');

const win = (lastSeenVersion: string, currentVersion: string) => ({
  lastSeenVersion,
  currentVersion
});

describe('summarizeUnseenReleaseNotes', () => {
  it('fix-only window: no dialog, no dot', () => {
    expect(summarizeUnseenReleaseNotes({ app: 'notes', platform: 'web', ...win('1.2.0', '1.3.0') })).toEqual({
      highlight: false,
      notable: false
    });
  });

  it('a highlighted fix opens the dialog (and counts as notable)', () => {
    expect(summarizeUnseenReleaseNotes({ app: 'notes', platform: 'web', ...win('1.1.0', '1.3.0') })).toEqual({
      highlight: true,
      notable: true
    });
  });

  it('a new item without a highlight lights only the dot', () => {
    expect(summarizeUnseenReleaseNotes({ app: 'notes', platform: 'web', ...win('0.9.0', '1.0.0') })).toEqual({
      highlight: false,
      notable: true
    });
  });

  it('ignores a highlight newer than the running version', () => {
    // 1.1.0 / 1.2.0 carry highlights, but a 1.0.0 bundle must not act on them.
    expect(summarizeUnseenReleaseNotes({ app: 'notes', platform: 'ios', ...win('0.9.0', '1.0.0') }).highlight).toBe(
      false
    );
  });

  it('ignores a highlight the user has already seen', () => {
    expect(summarizeUnseenReleaseNotes({ app: 'notes', platform: 'web', ...win('1.2.0', '1.4.0') })).toEqual({
      highlight: false,
      notable: false
    });
  });

  it('a native-only highlight signals that platform only, not web', () => {
    const range = win('1.0.0', '1.1.0');
    expect(summarizeUnseenReleaseNotes({ app: 'notes', platform: 'web', ...range })).toEqual({
      highlight: false,
      notable: false
    });
    expect(summarizeUnseenReleaseNotes({ app: 'notes', platform: 'ios', ...range })).toEqual({
      highlight: true,
      notable: true
    });
    expect(summarizeUnseenReleaseNotes({ app: 'notes', platform: 'android', ...range }).highlight).toBe(false);
  });

  it('filters by app', () => {
    const range = win('1.3.0', '1.4.0');
    expect(summarizeUnseenReleaseNotes({ app: 'notes', platform: 'web', ...range }).notable).toBe(false);
    expect(summarizeUnseenReleaseNotes({ app: 'task', platform: 'web', ...range })).toEqual({
      highlight: false,
      notable: true
    });
  });
});
