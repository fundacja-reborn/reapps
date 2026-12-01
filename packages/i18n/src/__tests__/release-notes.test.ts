import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  RELEASE_NOTES,
  UPCOMING,
  compareVersions,
  summarizeUnseenReleaseNotes,
  selectReleases
} from '../release-notes';
import type { ReleaseNotesText } from '../release-notes';
import { SUPPORTED_LOCALES } from '../config';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEXT_DIR = join(__dirname, '..', 'release-notes', 'text');
const LOCALES = SUPPORTED_LOCALES;

const VALID_CATEGORIES = new Set(['new', 'improved', 'fixed']);
const VALID_APPS = new Set(['notes', 'task']);
const VALID_PLATFORMS = new Set(['web', 'android', 'ios', 'macos', 'windows', 'linux']);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function readText(locale: string): ReleaseNotesText {
  return JSON.parse(readFileSync(join(TEXT_DIR, `${locale}.json`), 'utf8'));
}

const allIds = RELEASE_NOTES.flatMap((r) => r.items.map((i) => i.id));
const upcomingIds = UPCOMING.map((i) => i.id);
// Released + upcoming ids share the i18n text namespace: they must not collide
// and every one needs text in all locales.
const allTextIds = [...allIds, ...upcomingIds];

describe('release-notes manifest', () => {
  it('has unique item ids (releases + upcoming share the i18n namespace)', () => {
    expect(new Set(allTextIds).size).toBe(allTextIds.length);
  });

  it('uses valid enum values and ISO dates', () => {
    for (const release of RELEASE_NOTES) {
      expect(release.version, `version ${release.version}`).toMatch(/^\d+\.\d+\.\d+$/);
      expect(release.date, `date for ${release.version}`).toMatch(ISO_DATE);
      expect(release.items.length, `items for ${release.version}`).toBeGreaterThan(0);
      for (const item of release.items) {
        expect(VALID_CATEGORIES.has(item.category), `category ${item.id}`).toBe(true);
        expect(item.apps.length, `apps ${item.id}`).toBeGreaterThan(0);
        for (const app of item.apps) expect(VALID_APPS.has(app), `app ${app} (${item.id})`).toBe(true);
        if (item.platforms !== 'all') {
          expect(item.platforms.length, `platforms ${item.id}`).toBeGreaterThan(0);
          for (const p of item.platforms) {
            expect(VALID_PLATFORMS.has(p), `platform ${p} (${item.id})`).toBe(true);
          }
        }
      }
    }
  });

  it('highlight is either true or absent (never false or another value)', () => {
    // The flag is an editorial opt-in: `false` would read like a decision while
    // meaning the same as no flag, and a typo ("yes", 1) must not slip through.
    for (const release of RELEASE_NOTES) {
      for (const item of release.items) {
        const raw = item as unknown as Record<string, unknown>;
        if ('highlight' in raw) {
          expect(raw.highlight, `highlight ${item.id}`).toBe(true);
        }
      }
    }
  });

  it('items carry only known fields', () => {
    // Catches a misspelt flag ("highlighted", "hightlight") that would silently
    // never open the dialog.
    const KNOWN = new Set(['id', 'category', 'apps', 'platforms', 'highlight']);
    for (const release of RELEASE_NOTES) {
      for (const item of release.items) {
        for (const key of Object.keys(item)) {
          expect(KNOWN.has(key), `unknown field "${key}" on ${item.id}`).toBe(true);
        }
      }
    }
  });

  it('is ordered newest first', () => {
    for (let i = 1; i < RELEASE_NOTES.length; i++) {
      expect(
        compareVersions(RELEASE_NOTES[i - 1].version, RELEASE_NOTES[i].version),
        `${RELEASE_NOTES[i - 1].version} should be newer than ${RELEASE_NOTES[i].version}`
      ).toBeGreaterThan(0);
    }
  });

  it('upcoming items use valid app/platform enums', () => {
    for (const item of UPCOMING) {
      expect(item.apps.length, `upcoming apps ${item.id}`).toBeGreaterThan(0);
      for (const app of item.apps) expect(VALID_APPS.has(app), `app ${app} (${item.id})`).toBe(true);
      if (item.platforms !== 'all') {
        expect(item.platforms.length, `upcoming platforms ${item.id}`).toBeGreaterThan(0);
        for (const p of item.platforms) {
          expect(VALID_PLATFORMS.has(p), `platform ${p} (${item.id})`).toBe(true);
        }
      }
    }
  });
});

describe('release-notes translations', () => {
  for (const locale of LOCALES) {
    it(`${locale}: every manifest id has a non-empty string (+ no orphan keys)`, () => {
      const text = readText(locale);
      for (const id of allTextIds) {
        expect(typeof text[id], `${locale} "${id}" must be a string`).toBe('string');
        expect(text[id].length, `${locale} "${id}" empty`).toBeGreaterThan(0);
      }
      for (const key of Object.keys(text)) {
        expect(allTextIds.includes(key), `${locale} orphan key "${key}"`).toBe(true);
      }
    });
  }
});

describe('selectReleases', () => {
  const enText = readText('en');

  it('filters by app', () => {
    const taskOnly = selectReleases(enText, { app: 'task', platform: 'web' });
    const flat = taskOnly.flatMap((r) => r.items);
    expect(flat.length).toBeGreaterThan(0);
    expect(flat.every((i) => i.apps.includes('task'))).toBe(true);
  });

  it('web/PWA shows the full catalog incl. native-only; native sees only its platform + all', () => {
    const web = selectReleases(enText, { app: 'notes', platform: 'web' }).flatMap((r) => r.items);
    const ios = selectReleases(enText, { app: 'notes', platform: 'ios' }).flatMap((r) => r.items);
    const android = selectReleases(enText, { app: 'notes', platform: 'android' }).flatMap((r) => r.items);
    // Web surfaces native-only items so PWA users discover the native apps exist.
    expect(web.some((i) => i.id === '0.33.0-native-folder-sync')).toBe(true);
    expect(web.some((i) => i.id === '0.33.0-ios-2fa')).toBe(true);
    expect(web.some((i) => i.id === '0.30.0-folder-sync-desktop')).toBe(true);
    // A native build still sees only its own platform + universal items.
    expect(ios.some((i) => i.id === '0.33.0-native-folder-sync')).toBe(true);
    expect(ios.some((i) => i.id === '0.30.0-folder-sync-desktop')).toBe(false); // web-only
    expect(android.some((i) => i.id === '0.33.0-ios-2fa')).toBe(false); // ios-only
  });

  it('post-update trigger stays per-platform: web is not signalled by a native-only release', () => {
    // 0.33.0 carries only native items for notes. A web user crossing it gets
    // neither the unread dot nor the dialog (they cannot act on native-only
    // changes) even though selectReleases shows those items once the dialog is
    // open. The same window does signal an iOS native user.
    const win = { app: 'notes' as const, lastSeenVersion: '0.32.1', currentVersion: '0.33.0' };
    expect(summarizeUnseenReleaseNotes({ ...win, platform: 'web' }).notable).toBe(false);
    expect(summarizeUnseenReleaseNotes({ ...win, platform: 'ios' }).notable).toBe(true);
  });

  it('a fix-only window stays quiet, a new/improved item lights the dot', () => {
    // 0.61.1 has only fixes for notes; 0.61.0 adds a new item.
    const fixesOnly = summarizeUnseenReleaseNotes({
      app: 'notes',
      platform: 'web',
      lastSeenVersion: '0.61.0',
      currentVersion: '0.61.1'
    });
    expect(fixesOnly).toEqual({ highlight: false, notable: false });

    const withNew = summarizeUnseenReleaseNotes({
      app: 'notes',
      platform: 'web',
      lastSeenVersion: '0.60.0',
      currentVersion: '0.61.1'
    });
    expect(withNew.notable).toBe(true);
  });

  it('caps at untilVersion (frozen native bundle never shows newer notes)', () => {
    const capped = selectReleases(enText, { app: 'notes', platform: 'web', untilVersion: '0.20.0' });
    expect(capped.every((r) => compareVersions(r.version, '0.20.0') <= 0)).toBe(true);
  });
});
