import { describe, it, expect, vi } from 'vitest';
import {
  extractShadowIndexes,
  CryptoNotReadyError,
  isCiphertextRejection,
  type ShadowIndexCryptoBackend
} from './shadow-index-extractor';

function makeCrypto(opts: {
  ready: boolean;
  decrypt?: () => Promise<unknown>;
}): ShadowIndexCryptoBackend {
  return {
    isInitialized: () => opts.ready,
    decryptObject: opts.decrypt
      ? (vi.fn(opts.decrypt) as ShadowIndexCryptoBackend['decryptObject'])
      : vi.fn().mockRejectedValue(new Error('unexpected decryptObject call'))
  };
}

describe('extractShadowIndexes', () => {
  it('throws CryptoNotReadyError when crypto manager is not initialized', async () => {
    const crypto = makeCrypto({ ready: false });
    await expect(extractShadowIndexes('iv:cipher', crypto)).rejects.toBeInstanceOf(
      CryptoNotReadyError
    );
  });

  it('propagates the error thrown by decryptObject', async () => {
    const crypto = makeCrypto({
      ready: true,
      decrypt: async () => {
        throw new Error('OperationError');
      }
    });
    await expect(extractShadowIndexes('iv:cipher', crypto)).rejects.toThrow('OperationError');
  });

  it('returns defaults only when metadata_encrypted is null/empty (backward-compat)', async () => {
    const crypto = makeCrypto({ ready: true });
    for (const empty of [null, undefined, '']) {
      const result = await extractShadowIndexes(empty as string | null | undefined, crypto);
      expect(result).toEqual({ is_pinned: false, is_starred: false, tagIds: [] });
    }
    expect(crypto.decryptObject).not.toHaveBeenCalled();
  });

  it('returns decoded fields with sensible defaults for missing keys', async () => {
    const crypto = makeCrypto({
      ready: true,
      decrypt: async () => ({ is_pinned: true, is_starred: false, tags: ['t1', 't2'] })
    });
    const result = await extractShadowIndexes('iv:cipher', crypto);
    expect(result).toEqual({ is_pinned: true, is_starred: false, tagIds: ['t1', 't2'] });

    const cryptoNoTags = makeCrypto({
      ready: true,
      decrypt: async () => ({})
    });
    const empty = await extractShadowIndexes('iv:cipher', cryptoNoTags);
    expect(empty).toEqual({ is_pinned: false, is_starred: false, tagIds: [] });
  });
});

describe('isCiphertextRejection', () => {
  /** A real AES-GCM tag failure: encrypted under one key, decrypted under another. */
  async function wrongKeyError(): Promise<unknown> {
    const algo = { name: 'AES-GCM', length: 256 } as const;
    const keyA = await crypto.subtle.generateKey(algo, false, ['encrypt', 'decrypt']);
    const keyB = await crypto.subtle.generateKey(algo, false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      keyA,
      new TextEncoder().encode('{"is_pinned":false}')
    );
    try {
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, keyB, ciphertext);
    } catch (e) {
      return e;
    }
    throw new Error('decrypt under the wrong key unexpectedly succeeded');
  }

  it('recognises an AES-GCM rejection wrapped the way CryptoManager wraps it', async () => {
    const platformError = await wrongKeyError();
    // encryption.ts decryptData wraps it, CryptoManager.decrypt wraps that again.
    const wrapped = new Error('Failed to decrypt data', {
      cause: new Error('Failed to decrypt data', { cause: platformError })
    });
    expect(isCiphertextRejection(wrapped)).toBe(true);
  });

  it('recognises decrypted bytes that are not JSON and a value that is not iv:ciphertext', () => {
    const notJson = new Error('Failed to decrypt data', {
      cause: new Error('Failed to parse decrypted data as JSON', { cause: new SyntaxError('x') })
    });
    expect(isCiphertextRejection(notJson)).toBe(true);
    expect(isCiphertextRejection(new Error('Invalid encrypted value format'))).toBe(true);
  });

  it('treats a missing key as transient - it says nothing about the note', () => {
    expect(
      isCiphertextRejection(new Error('CryptoManager not initialized with a master key'))
    ).toBe(false);
    expect(isCiphertextRejection(new CryptoNotReadyError())).toBe(false);
    // Key cleared between the check and WebCrypto: a TypeError, not a rejection.
    expect(
      isCiphertextRejection(new Error('Failed to decrypt data', { cause: new TypeError('key') }))
    ).toBe(false);
  });

  it('handles non-errors and stops on a cause cycle', () => {
    expect(isCiphertextRejection(undefined)).toBe(false);
    expect(isCiphertextRejection('OperationError')).toBe(false);
    const a: { name: string; cause?: unknown } = { name: 'Error' };
    a.cause = a;
    expect(isCiphertextRejection(a)).toBe(false);
  });
});
