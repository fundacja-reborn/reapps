import type { NoteSensitiveMetadata } from '@reborn/types';

export interface ShadowIndexes {
  is_pinned: boolean;
  is_starred: boolean;
  tagIds: string[];
}

/**
 * Minimal crypto surface used by the shadow-index extractor. Keeping this
 * narrow lets the extractor be unit-tested without pulling in the full
 * `@reborn/crypto` package (WASM, IDB key store, key event subsystem).
 */
export interface ShadowIndexCryptoBackend {
  isInitialized(): boolean;
  decryptObject<T>(value: string): Promise<T>;
}

export class CryptoNotReadyError extends Error {
  constructor() {
    super('crypto-not-ready');
    this.name = 'CryptoNotReadyError';
  }
}

/**
 * True when a decryption error says the CIPHERTEXT was rejected: AES-GCM failed
 * its authentication tag (`OperationError` - written under another key, or
 * damaged), the decrypted bytes are not the expected JSON, or the value is not
 * `iv:ciphertext` at all. Retrying such a value with the same key always fails
 * the same way.
 *
 * Anything else - above all "CryptoManager not initialized" when the key was
 * cleared mid-pull (lock, sign-out) - says nothing about the note and stays a
 * transient failure for the caller. Walks the `cause` chain, since
 * CryptoManager wraps the platform error in "Failed to decrypt data".
 */
export function isCiphertextRejection(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current; depth++) {
    if (typeof current !== 'object') return false;
    const { name, message, cause } = current as { name?: unknown; message?: unknown; cause?: unknown };
    if (name === 'OperationError') return true;
    if (
      typeof message === 'string' &&
      (message.startsWith('Failed to parse decrypted data as JSON') ||
        message === 'Invalid encrypted value format')
    ) {
      return true;
    }
    current = cause;
  }
  return false;
}

/**
 * Decrypt the metadata_encrypted bundle into shadow indexes (is_pinned,
 * is_starred, tag ids). Throws on the two transient failure modes:
 *
 *   1. `cryptoManager` not yet initialized when the call lands (race during
 *      login/unlock or cross-app key event), and
 *   2. AES-GCM rejecting the ciphertext (wrong key, corrupted IV).
 *
 * Callers MUST catch and skip the IDB write. Silently writing defaults of
 * `false/false` here would lock the shadow indexes into a corrupted state:
 * the `sync_version` guard in `pullNotes` skips re-decrypt on subsequent
 * pulls, so only a full logout+login (which clears IDB) would recover.
 *
 * The single non-throwing branch is `metadata_encrypted == null/empty` -
 * backward-compat for very old notes created before the bundle existed.
 */
export async function extractShadowIndexes(
  metadata_encrypted: string | undefined | null,
  crypto: ShadowIndexCryptoBackend
): Promise<ShadowIndexes> {
  if (!metadata_encrypted) {
    return { is_pinned: false, is_starred: false, tagIds: [] };
  }
  if (!crypto.isInitialized()) {
    throw new CryptoNotReadyError();
  }
  const meta = await crypto.decryptObject<NoteSensitiveMetadata>(metadata_encrypted);
  return {
    is_pinned: meta.is_pinned ?? false,
    is_starred: meta.is_starred ?? false,
    tagIds: meta.tags ?? []
  };
}
