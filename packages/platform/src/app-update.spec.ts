import { describe, expect, it } from 'vitest';
import {
  createUpdateCheckSchedule,
  defaultStoreUrl,
  desktopUpdatePlatform,
  evaluateUpdateSeverity,
  parseAppConfig,
  parseNativeChannel,
  resolveNativeUpdate,
  type NativeShell,
  type NativeUpdateConfig
} from './app-update';

const body = (android: Record<string, unknown>, ios: Record<string, unknown> = {}) => ({
  success: true,
  data: { native: { android, ios } }
});

describe('parseAppConfig', () => {
  it('parses a well-formed platform entry', () => {
    const parsed = parseAppConfig(
      body({
        min_build: 3,
        recommended_build: 5,
        store_url: 'https://play.google.com/store/apps/details?id=eu.reapps.task'
      }),
      'android'
    );
    expect(parsed).toEqual({ minBuild: 3, recommendedBuild: 5 });
  });

  it('picks the requested platform', () => {
    const parsed = parseAppConfig(
      body({ min_build: 3 }, { min_build: 7, recommended_build: 9, store_url: null }),
      'ios'
    );
    expect(parsed).toEqual({ minBuild: 7, recommendedBuild: 9 });
  });

  it('reads the macOS entry of the desktop app', () => {
    const parsed = parseAppConfig(
      {
        success: true,
        data: {
          native: {
            android: {},
            ios: {},
            macos: {
              min_build: 2,
              recommended_build: 4,
              store_url: 'macappstore://apps.apple.com/app/id1'
            }
          }
        }
      },
      'macos'
    );
    expect(parsed).toEqual({ minBuild: 2, recommendedBuild: 4 });
  });

  it('fails open for a desktop app when the server has no macOS entry yet', () => {
    expect(parseAppConfig(body({ min_build: 3 }, { min_build: 7 }), 'macos')).toBeNull();
  });

  it('normalizes missing/invalid fields to "no enforcement"', () => {
    const parsed = parseAppConfig(
      body({ min_build: '3', recommended_build: -1, store_url: '' }),
      'android'
    );
    expect(parsed).toEqual({ minBuild: 0, recommendedBuild: 0 });
  });

  it.each([
    ['null body', null],
    ['non-object body', 'nope'],
    ['missing data', { success: true }],
    ['missing native', { data: {} }],
    ['missing platform entry', { data: { native: { ios: {} } } }]
  ])('returns null (fail-open) for %s', (_label, malformed) => {
    expect(parseAppConfig(malformed, 'android')).toBeNull();
  });
});

describe('evaluateUpdateSeverity', () => {
  const config = (minBuild: number, recommendedBuild: number): NativeUpdateConfig => ({
    minBuild,
    recommendedBuild
  });

  it('returns required below min_build', () => {
    expect(evaluateUpdateSeverity(2, config(3, 0))).toBe('required');
  });

  it('returns ok at exactly min_build', () => {
    expect(evaluateUpdateSeverity(3, config(3, 0))).toBe('ok');
  });

  it('returns recommended below recommended_build (and above min)', () => {
    expect(evaluateUpdateSeverity(4, config(3, 5))).toBe('recommended');
  });

  it('required wins over recommended', () => {
    expect(evaluateUpdateSeverity(2, config(3, 5))).toBe('required');
  });

  it('returns ok when nothing is enforced (0/0)', () => {
    expect(evaluateUpdateSeverity(1, config(0, 0))).toBe('ok');
  });

  it.each([0, -1, Number.NaN, 1.5])('fails open for unusable current build %s', (build) => {
    expect(evaluateUpdateSeverity(build, config(99, 99))).toBe('ok');
  });
});

describe('defaultStoreUrl', () => {
  it('derives the Play listing from the package id on android', () => {
    expect(defaultStoreUrl('android', 'eu.reapps.notes')).toBe(
      'https://play.google.com/store/apps/details?id=eu.reapps.notes'
    );
  });

  it('uses the built-in App Store id on ios', () => {
    expect(defaultStoreUrl('ios', 'eu.reapps.task')).toBe(
      'https://apps.apple.com/app/id6840377160'
    );
    expect(defaultStoreUrl('ios', 'eu.reapps.notes')).toBe(
      'https://apps.apple.com/app/id6781237599'
    );
  });

  it('opens the Mac App Store app on macos', () => {
    expect(defaultStoreUrl('macos', 'eu.reapps.notes')).toBe(
      'macappstore://apps.apple.com/app/id6781237599'
    );
  });

  it('returns null for an app id without an App Store record', () => {
    expect(defaultStoreUrl('ios', 'eu.reapps.notes.dev')).toBeNull();
    expect(defaultStoreUrl('ios', 'constructor')).toBeNull();
  });

  it('returns null for an empty app id', () => {
    expect(defaultStoreUrl('android', '')).toBeNull();
    expect(defaultStoreUrl('ios', '')).toBeNull();
  });

  it('knows the Mac listing of re/task (the same record as iOS)', () => {
    expect(defaultStoreUrl('macos', 'eu.reapps.task')).toBe(
      'macappstore://apps.apple.com/app/id6840377160'
    );
  });

  // The FOSS APK is installed by F-Droid clients, Obtainium or a browser: no
  // single link fits them all, and Play's build (another signature) cannot
  // update it.
  it('has no listing for a foss build', () => {
    expect(defaultStoreUrl('android', 'eu.reapps.notes', 'foss')).toBeNull();
    expect(defaultStoreUrl('android', 'eu.reapps.task', 'foss')).toBeNull();
  });

  it('treats the store channel like no channel', () => {
    expect(defaultStoreUrl('android', 'eu.reapps.notes', 'store')).toBe(
      'https://play.google.com/store/apps/details?id=eu.reapps.notes'
    );
  });
});

describe('parseNativeChannel', () => {
  it('reads the foss channel', () => {
    expect(parseNativeChannel('foss')).toBe('foss');
  });

  // Unset in the web build and in every store build; a typo must not hide the
  // store button of a Play build.
  it.each([undefined, null, '', 'store', 'FOSS', ' foss', 'fdroid', 1])(
    'falls back to store for %j',
    (value) => {
      expect(parseNativeChannel(value)).toBe('store');
    }
  );
});

describe('resolveNativeUpdate', () => {
  const shell = (platform: NativeShell['platform'], build: number, appId: string): NativeShell => ({
    platform,
    build,
    appId
  });
  const withEntry = (platform: NativeShell['platform'], entry: Record<string, unknown>) => ({
    success: true,
    data: { native: { [platform]: entry } }
  });

  it('gives the severity and the store link the app carries itself', () => {
    expect(
      resolveNativeUpdate(withEntry('ios', { min_build: 3 }), shell('ios', 2, 'eu.reapps.notes'))
    ).toEqual({ severity: 'required', storeUrl: 'https://apps.apple.com/app/id6781237599' });
  });

  // The server decides when to ask for an update, never where to get it: a
  // server taken over must not send users to a look-alike app, not even one in
  // the same store.
  it.each([
    [
      'android',
      'eu.reapps.notes',
      'https://play.google.com/store/apps/details?id=com.lookalike.notes',
      'https://play.google.com/store/apps/details?id=eu.reapps.notes'
    ],
    [
      'ios',
      'eu.reapps.task',
      'https://apps.apple.com/app/id1',
      'https://apps.apple.com/app/id6840377160'
    ],
    [
      'macos',
      'eu.reapps.notes',
      'macappstore://apps.apple.com/app/id1',
      'macappstore://apps.apple.com/app/id6781237599'
    ],
    [
      'ios',
      'eu.reapps.notes',
      'https://reapps-update.example/notes',
      'https://apps.apple.com/app/id6781237599'
    ]
  ] as const)('ignores the server link on %s (%s)', (platform, appId, serverUrl, ownUrl) => {
    const state = resolveNativeUpdate(
      withEntry(platform, { min_build: 9, store_url: serverUrl }),
      shell(platform, 2, appId)
    );
    expect(state).toEqual({ severity: 'required', storeUrl: ownUrl });
  });

  it('shows no store button for an app without a listing, even with a server link', () => {
    const state = resolveNativeUpdate(
      withEntry('ios', { min_build: 9, store_url: 'https://apps.apple.com/app/id6781237599' }),
      shell('ios', 2, 'eu.reapps.notes.dev')
    );
    expect(state).toEqual({ severity: 'required', storeUrl: null });
  });

  it('keeps the link when nothing is enforced (the recommended toast uses it too)', () => {
    expect(
      resolveNativeUpdate(
        withEntry('android', { recommended_build: 5 }),
        shell('android', 4, 'eu.reapps.task')
      )
    ).toEqual({
      severity: 'recommended',
      storeUrl: 'https://play.google.com/store/apps/details?id=eu.reapps.task'
    });
  });

  it('fails open (null) when the server has no entry for the platform', () => {
    expect(
      resolveNativeUpdate(withEntry('ios', { min_build: 9 }), shell('macos', 2, 'eu.reapps.notes'))
    ).toBeNull();
  });

  it('gives a foss build the severity without a store link, whatever the server sends', () => {
    const state = resolveNativeUpdate(
      withEntry('android', {
        min_build: 9,
        store_url: 'https://play.google.com/store/apps/details?id=eu.reapps.notes'
      }),
      { ...shell('android', 2, 'eu.reapps.notes'), channel: 'foss' }
    );
    expect(state).toEqual({ severity: 'required', storeUrl: null });
  });
});

describe('desktopUpdatePlatform', () => {
  it('gates the macOS app only', () => {
    expect(desktopUpdatePlatform('macos')).toBe('macos');
    expect(desktopUpdatePlatform('windows')).toBeNull();
    expect(desktopUpdatePlatform('linux')).toBeNull();
    expect(desktopUpdatePlatform(null)).toBeNull();
  });
});

describe('createUpdateCheckSchedule', () => {
  const MINUTE = 60 * 1000;
  const START = 1_800_000_000_000;

  it('lets the first check start', () => {
    expect(createUpdateCheckSchedule().begin(START)).toBe(true);
  });

  it('holds an answered check for 15 minutes', () => {
    const schedule = createUpdateCheckSchedule();
    expect(schedule.begin(START)).toBe(true);
    schedule.answered(START);
    expect(schedule.begin(START + 14 * MINUTE)).toBe(false);
    expect(schedule.begin(START + 15 * MINUTE)).toBe(true);
  });

  // A remembered pause must not outlive the requirement by the whole
  // interval when the launch check found no network.
  it('retries a check without an answer on a later resume, at most once a minute', () => {
    const schedule = createUpdateCheckSchedule();
    expect(schedule.begin(START)).toBe(true);
    // A burst of resumes (window focus on desktop) starts no second request.
    expect(schedule.begin(START + 1000)).toBe(false);
    expect(schedule.begin(START + MINUTE - 1)).toBe(false);
    expect(schedule.begin(START + MINUTE)).toBe(true);
    // The refused calls in between were not attempts: the minute is not pushed back.
    expect(schedule.begin(START + MINUTE + 1000)).toBe(false);
    expect(schedule.begin(START + 2 * MINUTE)).toBe(true);
  });

  it('counts the 15 minutes from the start of the answered check', () => {
    const schedule = createUpdateCheckSchedule();
    schedule.begin(START);
    // The answer came 8 s later; the check is dated by its start.
    schedule.answered(START);
    expect(schedule.begin(START + 8000)).toBe(false);
    expect(schedule.begin(START + 15 * MINUTE)).toBe(true);
  });

  it('takes its intervals as arguments', () => {
    const schedule = createUpdateCheckSchedule(1000, 100);
    schedule.begin(0);
    expect(schedule.begin(99)).toBe(false);
    expect(schedule.begin(100)).toBe(true);
    schedule.answered(100);
    expect(schedule.begin(1099)).toBe(false);
    expect(schedule.begin(1100)).toBe(true);
  });
});
