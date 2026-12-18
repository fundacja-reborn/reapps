import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

/**
 * Regression: with App Lock on, Android still showed the app's content: on
 * the card in the recents screen, and for a moment in front of the lock screen
 * while the app came back (2026-12-18, seen by Michał on the emulator in
 * re/task after the App Lock curtain had landed).
 *
 * Android photographs a window the moment the app starts to leave the
 * foreground and shows that picture again while the app returns, until the
 * app has drawn its own first frame. The picture is taken before the web layer
 * can paint the curtain, so the curtain alone cannot hide the notes there.
 *
 * With App Lock on, the app now asks the system not to take the picture
 * (`Activity.setRecentsScreenshotEnabled(false)`, Android 13+) through the
 * app-local `ScreenPrivacy` plugin. Screenshots taken by the user keep
 * working: no `FLAG_SECURE`. The bridge is unit-tested in @reborn/platform
 * (native/screen-privacy.spec.ts); the service's native branches are compiled
 * out of these tests, and the Java runs on a device only, so the wiring is
 * pinned by source assertions.
 */
const service = readFileSync(resolve(__dirname, 'services/app-lock.service.ts'), 'utf-8');
const wrapper = readFileSync(resolve(__dirname, 'utils/native-screen-privacy.ts'), 'utf-8');
const javaDir = resolve(__dirname, '../../android/app/src/main/java/eu/reapps/notes');
const plugin = readFileSync(resolve(javaDir, 'ScreenPrivacyPlugin.java'), 'utf-8');
const activity = readFileSync(resolve(javaDir, 'MainActivity.java'), 'utf-8');
const bridge = readFileSync(
  resolve(__dirname, '../../../../packages/platform/src/native/screen-privacy.ts'),
  'utf-8'
);

/** `source` from `start` to the first `end` after it. */
function between(source: string, start: string, end: string): string {
  const from = source.indexOf(start);
  if (from === -1) return '';
  const to = source.indexOf(end, from + start.length);
  return to === -1 ? '' : source.slice(from, to);
}

/** What follows the first `marker` in `source`. */
function after(source: string, marker: string): string {
  const at = source.indexOf(marker);
  return at === -1 ? '' : source.slice(at + marker.length);
}

describe('re/notes App Lock: no system picture of the window (regression)', () => {
  it('follows the App Lock flag', () => {
    const sync = between(service, 'function syncRecentsPreview(): void {', '\n}');
    expect(sync).toContain('const hidden = cryptoManager.isAppLockEnabled();');
    expect(sync).toContain('void setRecentsPreviewHidden(hidden);');
  });

  it('syncs at boot and on every resume (sign-out clears the flag elsewhere)', () => {
    const init = between(service, 'export function initAppLock(): void {', '\n}');
    expect(init).toContain('platform.lifecycle.onResume(() => syncRecentsPreview());');
    // At boot: a cold start with App Lock on is covered before the unlock.
    expect(init.trimEnd().endsWith('syncRecentsPreview();')).toBe(true);
  });

  it('syncs when the user turns App Lock on or off', () => {
    const enable = between(service, 'export async function enableAppLock(', '\n}');
    expect(after(enable, 'cryptoManager.setAppLockEnabled(true);').trimStart()).toMatch(
      /^syncRecentsPreview\(\);/
    );
    const disable = between(service, 'export function disableAppLock(): void {', '\n}');
    expect(after(disable, 'cryptoManager.setAppLockEnabled(false);').trimStart()).toMatch(
      /^syncRecentsPreview\(\);/
    );
  });

  it('asks the phone shells only', () => {
    expect(wrapper).toContain('if (!__REBORN_NATIVE__ || __REBORN_DESKTOP__) return;');
    expect(wrapper).toContain('await setCapacitorRecentsPreviewHidden(hidden);');
  });

  it('turns the picture off natively, on Android 13+, without blocking screenshots', () => {
    expect(plugin).toContain('activity.setRecentsScreenshotEnabled(!hidden);');
    expect(plugin).toContain('Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU');
    // FLAG_SECURE would also block the user's own screenshots: a separate decision.
    expect(plugin).not.toContain('LayoutParams.FLAG_SECURE');
    expect(plugin).not.toContain('addFlags(');
  });

  it('names the plugin and its method as the bridge calls them', () => {
    expect(plugin).toContain('@CapacitorPlugin(name = "ScreenPrivacy")');
    expect(plugin).toContain('public void setRecentsPreviewHidden(PluginCall call)');
    expect(plugin).toContain('call.getBoolean("hidden", false)');
    expect(plugin).toContain('result.put("applied", applied);');
    expect(bridge).toContain("registerPlugin<RawScreenPrivacyPlugin>('ScreenPrivacy')");
    expect(bridge).toContain('rawPlugin.setRecentsPreviewHidden({ hidden })');
    expect(bridge).toContain('result?.applied === true');
  });

  it('registers the plugin before the bridge starts', () => {
    const register = activity.indexOf('registerPlugin(ScreenPrivacyPlugin.class);');
    expect(register).toBeGreaterThan(-1);
    expect(register).toBeLessThan(activity.indexOf('super.onCreate(savedInstanceState);'));
  });
});
