/**
 * Secure storage for the desktop (Tauri) shell: the OS credential store
 * (macOS Keychain, Windows Credential Manager) behind the shell's
 * `secure_storage_*` commands (`packages/desktop-shell/src/secure_storage.rs`).
 *
 * Same contract as the Capacitor facade (`createCapacitorSecureStorage` in
 * `@reborn/platform/native`), which the app's secure-storage wrapper hands out
 * on the phones - so the refresh token (`readRefreshToken` and friends) and
 * the master-key vault work unchanged on desktop builds.
 *
 * No timeout, unlike the Capacitor path: the first access from a freshly
 * built, unsigned binary makes macOS ask the user for permission, and that
 * dialog can stay open for as long as the user needs.
 */

import type { NativeSecureStorage } from '../types';
import { invokeDesktop } from './bridge';

export function createDesktopSecureStorage(): NativeSecureStorage {
  return {
    async setItem(key: string, value: string): Promise<void> {
      await invokeDesktop<null>('secure_storage_set', { key, value });
    },

    async getItem(key: string): Promise<string | null> {
      const value = await invokeDesktop<string | null>('secure_storage_get', { key });
      return value ?? null;
    },

    async removeItem(key: string): Promise<void> {
      await invokeDesktop<null>('secure_storage_remove', { key });
    }
  };
}
