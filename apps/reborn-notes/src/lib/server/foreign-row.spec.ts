import { describe, it, expect, vi } from 'vitest';

/** One error the database package calls a refusal; everything else is not. */
const REFUSAL = new Error('new row violates row-level security policy');
vi.mock('@reborn/database', () => ({
  isRowSecurityDenied: (error: unknown) => error === REFUSAL
}));

import { isForeignIdCollision } from './foreign-row';

describe('isForeignIdCollision', () => {
  it('takes a refusal of the database for a collision when the write has no parent row', async () => {
    expect(await isForeignIdCollision(REFUSAL)).toBe(true);
  });

  it('takes a refusal for a collision when the parent row is still there', async () => {
    const parentStillOwned = vi.fn().mockResolvedValue(true);
    expect(await isForeignIdCollision(REFUSAL, parentStillOwned)).toBe(true);
    expect(parentStillOwned).toHaveBeenCalledOnce();
  });

  it('does not when the parent row is gone: the refusal was about the parent', async () => {
    expect(await isForeignIdCollision(REFUSAL, async () => false)).toBe(false);
  });

  it('never looks at the parent for an error that is not a refusal', async () => {
    const parentStillOwned = vi.fn().mockResolvedValue(true);
    expect(await isForeignIdCollision(new Error('boom'), parentStillOwned)).toBe(false);
    expect(await isForeignIdCollision({ code: 'P2002' }, parentStillOwned)).toBe(false);
    expect(parentStillOwned).not.toHaveBeenCalled();
  });
});
