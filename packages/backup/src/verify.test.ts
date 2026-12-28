import { describe, expect, it, vi } from 'vitest';
import { verifyBackupEnvelope } from './verify';

const envelope = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 3, salt: 's', iv: 'i', data: 'd', ...extra });

describe('verifyBackupEnvelope', () => {
  it('passes when the written bytes decrypt to JSON with the phrase', async () => {
    const decrypt = vi.fn(async () => '{"data":{}}');
    await expect(verifyBackupEnvelope(envelope(), 'phrase', decrypt)).resolves.toBeUndefined();
    expect(decrypt).toHaveBeenCalledWith({ salt: 's', iv: 'i', data: 'd' }, 'phrase');
  });

  it('accepts the envelope of either app (extra fields are theirs)', async () => {
    const decrypt = vi.fn(async () => '{}');
    await expect(
      verifyBackupEnvelope(envelope({ app: 'reborn-task', portable: true }), 'p', decrypt)
    ).resolves.toBeUndefined();
  });

  it('fails on bytes that are not JSON', async () => {
    await expect(verifyBackupEnvelope('not json', 'p', vi.fn())).rejects.toThrow(
      'written file is not valid JSON'
    );
  });

  it('fails on JSON that is not an encrypted envelope, before any decryption', async () => {
    const decrypt = vi.fn();
    await expect(verifyBackupEnvelope('{"salt":"s"}', 'p', decrypt)).rejects.toThrow(
      'not a recognised encrypted envelope'
    );
    await expect(verifyBackupEnvelope('null', 'p', decrypt)).rejects.toThrow(
      'not a recognised encrypted envelope'
    );
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('fails when the phrase does not open the file', async () => {
    const decrypt = vi.fn(async () => {
      throw new Error('OperationError');
    });
    await expect(verifyBackupEnvelope(envelope(), 'wrong', decrypt)).rejects.toThrow(
      'OperationError'
    );
  });

  it('fails when the decrypted payload is not JSON', async () => {
    await expect(verifyBackupEnvelope(envelope(), 'p', async () => 'garbage')).rejects.toThrow(
      'decrypted payload is not valid JSON'
    );
  });
});
