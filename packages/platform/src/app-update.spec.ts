import { describe, expect, it } from 'vitest';
import {
  defaultStoreUrl,
  desktopUpdatePlatform,
  evaluateUpdateSeverity,
  isTrustedStoreUrl,
  parseAppConfig,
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
    expect(parsed).toEqual({
      minBuild: 3,
      recommendedBuild: 5,
      storeUrl: 'https://play.google.com/store/apps/details?id=eu.reapps.task'
    });
  });

  it('picks the requested platform', () => {
    const parsed = parseAppConfig(
      body({ min_build: 3 }, { min_build: 7, recommended_build: 9, store_url: null }),
      'ios'
    );
    expect(parsed).toEqual({ minBuild: 7, recommendedBuild: 9, storeUrl: null });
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
    expect(parsed).toEqual({
      minBuild: 2,
      recommendedBuild: 4,
      storeUrl: 'macappstore://apps.apple.com/app/id1'
    });
  });

  it('fails open for a desktop app when the server has no macOS entry yet', () => {
    expect(parseAppConfig(body({ min_build: 3 }, { min_build: 7 }), 'macos')).toBeNull();
  });

  it('normalizes missing/invalid fields to "no enforcement"', () => {
    const parsed = parseAppConfig(
      body({ min_build: '3', recommended_build: -1, store_url: '' }),
      'android'
    );
    expect(parsed).toEqual({ minBuild: 0, recommendedBuild: 0, storeUrl: null });
  });

  it('drops a store_url outside the platform store, keeping the thresholds', () => {
    const parsed = parseAppConfig(
      body({ min_build: 3, store_url: 'https://reapps-update.example/app.apk' }),
      'android'
    );
    expect(parsed).toEqual({ minBuild: 3, recommendedBuild: 0, storeUrl: null });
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

describe('isTrustedStoreUrl', () => {
  it.each([
    ['android', 'https://play.google.com/store/apps/details?id=eu.reapps.notes'],
    ['ios', 'https://apps.apple.com/app/id6840377160'],
    ['macos', 'https://apps.apple.com/app/id6781237599?platform=mac'],
    ['macos', 'macappstore://apps.apple.com/app/id6781237599']
  ] as const)('accepts a %s store link %s', (platform, url) => {
    expect(isTrustedStoreUrl(platform, url)).toBe(true);
  });

  it.each([
    ['android', 'https://evil.example/store/apps/details?id=eu.reapps.notes', 'another host'],
    ['android', 'https://play.google.com.evil.example/store', 'a look-alike host'],
    ['android', 'http://play.google.com/store/apps/details?id=x', 'plain http'],
    ['android', 'https://apps.apple.com/app/id1', 'the store of another platform'],
    ['ios', 'https://play.google.com/store/apps/details?id=x', 'the store of another platform'],
    ['ios', 'macappstore://apps.apple.com/app/id1', 'the Mac scheme on iOS'],
    ['ios', 'https://apps.apple.com@evil.example/app/id1', 'credentials before the host'],
    ['ios', 'https://apps.apple.com:8443/app/id1', 'a port'],
    ['ios', 'javascript:alert(1)', 'a script URL'],
    ['ios', 'not a url', 'garbage']
  ] as const)('rejects %s %s (%s)', (platform, url) => {
    expect(isTrustedStoreUrl(platform, url)).toBe(false);
  });
});

describe('evaluateUpdateSeverity', () => {
  const config = (minBuild: number, recommendedBuild: number): NativeUpdateConfig => ({
    minBuild,
    recommendedBuild,
    storeUrl: null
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
    expect(defaultStoreUrl('ios', 'eu.reapps.task')).toBe('https://apps.apple.com/app/id6840377160');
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

  it('gives only links the store check accepts', () => {
    for (const [platform, appId] of [
      ['android', 'eu.reapps.task'],
      ['ios', 'eu.reapps.task'],
      ['ios', 'eu.reapps.notes'],
      ['macos', 'eu.reapps.notes']
    ] as const) {
      const url = defaultStoreUrl(platform, appId);
      expect(url && isTrustedStoreUrl(platform, url)).toBe(true);
    }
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
