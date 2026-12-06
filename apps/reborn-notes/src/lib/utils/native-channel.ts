import { env } from '$env/dynamic/public';
import { parseNativeChannel, type NativeChannel } from '@reborn/platform';

/**
 * Distribution channel of this native build, from `PUBLIC_NATIVE_CHANNEL`:
 * `foss` in the APK published outside Google Play (`build-native-foss*`
 * targets), `store` everywhere else (unset in the web build). The shipped
 * value sits in `_app/env.js`, where the release checks read it.
 *
 * A function, not a constant: modules on the native update path must stay
 * free of top-level calls so the web bundle can drop them.
 */
export function nativeChannel(): NativeChannel {
  return parseNativeChannel(env.PUBLIC_NATIVE_CHANNEL);
}
