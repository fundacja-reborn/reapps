import { describe, expect, it } from 'vitest';
import { provisionAppRole, runtimeRoleFromUrl } from './provision-role';

/**
 * The parts of the runtime role provisioning that need no database. The rest
 * (creating the role, grants, refusing a privileged role) is covered on a real
 * PostgreSQL in row-security/row-security.integration.spec.ts.
 */
describe('runtimeRoleFromUrl', () => {
  it('reads the role, the password and the default schema', () => {
    expect(
      runtimeRoleFromUrl('postgresql://reapps_app:secret@db:5432/reborn?sslmode=disable')
    ).toEqual({ role: 'reapps_app', password: 'secret', schema: 'public' });
  });

  it('decodes percent-encoded credentials and honours ?schema=', () => {
    expect(
      runtimeRoleFromUrl('postgresql://app%2Drole:p%40ss%2Fword@db/reborn?schema=tenant')
    ).toEqual({ role: 'app-role', password: 'p@ss/word', schema: 'tenant' });
  });
});

describe('provisionAppRole without a database', () => {
  it('is skipped when no owner URL is set, without connecting anywhere', async () => {
    const result = await provisionAppRole({
      ownerUrl: undefined,
      appUrl: 'postgresql://postgres:postgres@unreachable.invalid:5432/reborn'
    });
    expect(result.status).toBe('skipped');
  });

  it('is skipped when both URLs are the same', async () => {
    const url = 'postgresql://postgres:postgres@unreachable.invalid:5432/reborn';
    expect((await provisionAppRole({ ownerUrl: url, appUrl: url })).status).toBe('skipped');
  });

  it('refuses a runtime URL without a password before connecting', async () => {
    await expect(
      provisionAppRole({
        ownerUrl: 'postgresql://postgres:postgres@unreachable.invalid:5432/reborn',
        appUrl: 'postgresql://reapps_app@unreachable.invalid:5432/reborn'
      })
    ).rejects.toThrow(/runtime role and its password/);
  });
});
