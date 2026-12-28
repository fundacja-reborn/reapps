import { describe, expect, it } from 'vitest';
import { createRecoveryPhraseVault, type PhraseVaultStorage } from './recovery-phrase-vault';

const PHRASE = 'able baker charlie dog easy fox george how item jig king love';
const OTHER = 'mike nan oboe peter queen roger sugar tare uncle victor will xray';

function memoryStorage(seed: Record<string, string> = {}): PhraseVaultStorage & {
  dump(): Record<string, string>;
} {
  const map = new Map(Object.entries(seed));
  return {
    getItem: async (k) => map.get(k) ?? null,
    setItem: async (k, v) => void map.set(k, v),
    removeItem: async (k) => void map.delete(k),
    dump: () => Object.fromEntries(map)
  };
}

const brokenStorage: PhraseVaultStorage = {
  getItem: async () => {
    throw new Error('keychain locked');
  },
  setItem: async () => {
    throw new Error('keychain locked');
  },
  removeItem: async () => {
    throw new Error('keychain locked');
  }
};

function makeVault(storage: PhraseVaultStorage, scope: string | null, legacyKey?: string) {
  return createRecoveryPhraseVault({
    getStorage: async () => storage,
    scopeId: () => scope,
    legacyKey
  });
}

describe('createRecoveryPhraseVault', () => {
  it('keeps the phrase under a key of the current user, apart from the master key', async () => {
    const storage = memoryStorage({ master_key: 'k' });
    await makeVault(storage, 'user-a').save(PHRASE);
    expect(storage.dump()).toEqual({ master_key: 'k', 'recovery_phrase_user-a': PHRASE });
  });

  it("gives each user their own phrase and never the other one's", async () => {
    const storage = memoryStorage();
    await makeVault(storage, 'user-a').save(PHRASE);
    await expect(makeVault(storage, 'user-b').load()).resolves.toBeNull();
    await expect(makeVault(storage, 'user-a').load()).resolves.toBe(PHRASE);
  });

  it('refuses to save without a session and reads null without one', async () => {
    const storage = memoryStorage();
    await expect(makeVault(storage, null).save(PHRASE)).rejects.toThrow('No session');
    await expect(makeVault(storage, null).load()).resolves.toBeNull();
    expect(storage.dump()).toEqual({});
  });

  it('lets a failed save reach the caller but reads and clears quietly', async () => {
    const vault = makeVault(brokenStorage, 'user-a');
    await expect(vault.save(PHRASE)).rejects.toThrow('keychain locked');
    await expect(vault.load()).resolves.toBeNull();
    await expect(vault.clear()).resolves.toBeUndefined();
    await expect(vault.migrateScope('local', 'user-a')).resolves.toBeUndefined();
  });

  it('moves the phrase to the account scope on upgrade', async () => {
    const storage = memoryStorage({ recovery_phrase_local: PHRASE });
    await makeVault(storage, 'user-a').migrateScope('local', 'user-a');
    expect(storage.dump()).toEqual({ 'recovery_phrase_user-a': PHRASE });
  });

  it('never overwrites a phrase the target scope already has, and vacates the source', async () => {
    const storage = memoryStorage({
      recovery_phrase_local: PHRASE,
      'recovery_phrase_user-a': OTHER
    });
    await makeVault(storage, 'user-a').migrateScope('local', 'user-a');
    expect(storage.dump()).toEqual({ 'recovery_phrase_user-a': OTHER });
  });

  it("clears the current user's phrase only", async () => {
    const storage = memoryStorage({
      master_key: 'k',
      'recovery_phrase_user-a': PHRASE,
      'recovery_phrase_user-b': OTHER
    });
    await makeVault(storage, 'user-a').clear();
    expect(storage.dump()).toEqual({ master_key: 'k', 'recovery_phrase_user-b': OTHER });
  });

  it('sweeps the pre-scoping key only where an app had one', async () => {
    const withLegacy = memoryStorage({ recovery_phrase: PHRASE });
    await makeVault(withLegacy, 'user-a', 'recovery_phrase').clear();
    expect(withLegacy.dump()).toEqual({});

    const withoutLegacy = memoryStorage({ recovery_phrase: PHRASE });
    await makeVault(withoutLegacy, 'user-a').clear();
    expect(withoutLegacy.dump()).toEqual({ recovery_phrase: PHRASE });
  });
});
