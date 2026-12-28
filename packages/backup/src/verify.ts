/**
 * Post-write integrity self-test for the automated backup: read the bytes
 * back from disk and prove they decrypt with the recovery phrase. If they
 * don't, the runner deletes the file - a backup that cannot be restored is
 * worse than none, and detecting that the moment it is written (not years
 * later in a disaster) is the whole point.
 *
 * This package stays crypto-free, so the app injects the decryption
 * (`decryptWithPassword` of `@reborn/crypto`). Both apps write the same
 * password envelope fields (`salt`, `iv`, `data`) around their own payload.
 */

/** The password envelope fields every backup file carries. */
export interface BackupEnvelopeParts {
  salt: string;
  iv: string;
  data: string;
}

/** Narrow an arbitrary parsed object to the {salt, iv, data} envelope shape. */
function asEnvelopeParts(value: unknown): BackupEnvelopeParts {
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if (typeof v.salt === 'string' && typeof v.iv === 'string' && typeof v.data === 'string') {
      return { salt: v.salt, iv: v.iv, data: v.data };
    }
  }
  throw new Error('Backup self-test failed: file is not a recognised encrypted envelope.');
}

/**
 * Throw unless `writtenContent` is a valid backup envelope that decrypts with
 * `phrase` to valid JSON. Resolves silently on success.
 *
 * @param decrypt Must reject on a wrong phrase or tampered ciphertext (AES-GCM
 *   auth tag).
 */
export async function verifyBackupEnvelope(
  writtenContent: string,
  phrase: string,
  decrypt: (parts: BackupEnvelopeParts, phrase: string) => Promise<string>
): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(writtenContent);
  } catch {
    throw new Error('Backup self-test failed: written file is not valid JSON.');
  }

  const parts = asEnvelopeParts(parsed);
  const plaintext = await decrypt(parts, phrase);

  try {
    JSON.parse(plaintext);
  } catch {
    throw new Error('Backup self-test failed: decrypted payload is not valid JSON.');
  }
}
