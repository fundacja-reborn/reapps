/**
 * Post-write integrity self-test for the automated backup: the shared check
 * of `@reborn/backup` (`verifyBackupEnvelope`: the written bytes must be a
 * password envelope that decrypts with the recovery phrase to JSON), with
 * the decryption of `@reborn/crypto`. `runAutoBackup` stays crypto-free, so
 * the app injects this.
 */

import { verifyBackupEnvelope } from '@reborn/backup';
import { decryptWithPassword } from '@reborn/crypto';

/** Throws unless `writtenContent` decrypts with `phrase`. Resolves silently on success. */
export function verifyBackup(writtenContent: string, phrase: string): Promise<void> {
  return verifyBackupEnvelope(writtenContent, phrase, decryptWithPassword);
}
