package eu.reapps.notes;

import android.app.Activity;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * App Lock: keep the system from photographing the app's window.
 *
 * Android takes a picture of a window the moment the app starts to leave the
 * foreground. It is the card in the recents screen, and the system shows it
 * again while the app comes back, until the app has drawn its own first frame.
 * The picture is taken before the web layer can paint its App Lock curtain, so
 * with App Lock on it showed the notes: in the recents screen, and for a moment
 * in front of the lock screen (emulator test of re/task, 2026-12-18).
 *
 * The web layer calls this with App Lock's state (app-lock.service.ts through
 * setCapacitorRecentsPreviewHidden in @reborn/platform/native). Hidden, the
 * system draws a plain surface in the window's background colour instead of
 * the picture. Screenshots taken by the user keep working (no FLAG_SECURE).
 *
 * Android 13+ only (Activity.setRecentsScreenshotEnabled). Older versions have
 * no such switch: the call reports applied = false and nothing changes there.
 *
 * Registered app-local (not an npm package) via MainActivity.registerPlugin().
 * The re/task shell carries the same class.
 */
@CapacitorPlugin(name = "ScreenPrivacy")
public class ScreenPrivacyPlugin extends Plugin {

    @PluginMethod
    public void setRecentsPreviewHidden(PluginCall call) {
        final boolean hidden = Boolean.TRUE.equals(call.getBoolean("hidden", false));
        final Activity activity = getActivity();
        if (activity == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            resolve(call, false);
            return;
        }
        activity.runOnUiThread(() -> {
            activity.setRecentsScreenshotEnabled(!hidden);
            resolve(call, true);
        });
    }

    private static void resolve(PluginCall call, boolean applied) {
        JSObject result = new JSObject();
        result.put("applied", applied);
        call.resolve(result);
    }
}
