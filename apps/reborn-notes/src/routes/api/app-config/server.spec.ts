import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveNativeUpdate } from '@reborn/platform';

const env: Record<string, string | undefined> = {};
vi.mock('$env/dynamic/private', () => ({ env }));
// Defined by the app's vite config, which this spec runs without.
vi.stubGlobal('__APP_VERSION__', '0.0.0-test');

async function getConfig(): Promise<{ success: boolean; data: Record<string, unknown> }> {
  const { GET } = await import('./+server');
  const response = await (GET as unknown as () => Response)();
  return response.json();
}

afterEach(() => {
  for (const key of Object.keys(env)) delete env[key];
});

describe('GET /api/app-config (reborn-notes)', () => {
  it('enforces nothing when no NATIVE_* variable is set', async () => {
    const body = await getConfig();
    expect(body.success).toBe(true);
    expect(body.data.native).toEqual({
      android: { min_build: 0, recommended_build: 0, store_url: null },
      ios: { min_build: 0, recommended_build: 0, store_url: null },
      macos: { min_build: 0, recommended_build: 0, store_url: null }
    });
    expect(body.data.version).toBe('0.0.0-test');
  });

  it('reads the unprefixed thresholds, not the re/task ones', async () => {
    env.TASK_NATIVE_MIN_BUILD_ANDROID = '99';
    env.NATIVE_MIN_BUILD_ANDROID = '3';
    env.NATIVE_RECOMMENDED_BUILD_MACOS = '7';
    const body = await getConfig();
    expect(
      resolveNativeUpdate(body, { platform: 'android', build: 2, appId: 'eu.reapps.notes' })
    ).toEqual({
      severity: 'required',
      storeUrl: 'https://play.google.com/store/apps/details?id=eu.reapps.notes'
    });
    expect(
      resolveNativeUpdate(body, { platform: 'macos', build: 6, appId: 'eu.reapps.notes' })
    ).toEqual({
      severity: 'recommended',
      storeUrl: 'macappstore://apps.apple.com/app/id6781237599'
    });
  });

  // Builds up to re/notes 1.1.2 still open the server's link; newer ones
  // ignore it and open their own listing.
  it('still serves NATIVE_STORE_URL_* for older builds, which new builds ignore', async () => {
    env.NATIVE_MIN_BUILD_IOS = '9';
    env.NATIVE_STORE_URL_IOS = 'https://apps.apple.com/app/id1';
    const body = await getConfig();
    expect((body.data.native as Record<string, unknown>).ios).toEqual({
      min_build: 9,
      recommended_build: 0,
      store_url: 'https://apps.apple.com/app/id1'
    });
    expect(
      resolveNativeUpdate(body, { platform: 'ios', build: 5, appId: 'eu.reapps.notes' })?.storeUrl
    ).toBe('https://apps.apple.com/app/id6781237599');
  });
});
