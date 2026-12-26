import { describe, expect, it, vi } from 'vitest';
import { handleLogout, handleRefreshToken } from './handlers';
import { REFRESH_TOKEN_REUSE_GRACE_SECONDS } from '../config/token-ttl';
import { generateTokens } from '../utils/jwt';

/**
 * Regression coverage for the "false 'Session expired' banner after local
 * server rebuild" bug (see docs/development/planning/session-expiry-server-rebuild-resilience.md).
 *
 * Auth-level failures (validation, missing/revoked/expired token) must resolve
 * with `{ success: false }` so the route maps them to 401 (definitive expiry).
 * Infrastructure failures (Prisma cold-start, DB unreachable, JWT signing
 * exception) must **propagate** so the route maps them to 500 - client then
 * classifies as transient and stays in offline mode instead of flashing the
 * session-expired banner.
 */

function makeStoredToken(overrides: Partial<Record<string, unknown>> = {}) {
  const now = new Date();
  const future = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return {
    id: 'token-row-1',
    token: 'valid-refresh-token',
    user_id: 'user-1',
    family_id: 'family-1',
    is_revoked: false,
    expires_at: future,
    created_at: new Date(now.getTime() - 20 * 60 * 1000),
    session_id: null,
    ...overrides
  };
}

/** The account row of `makeStoredToken`, read on its own (as that account). */
function makeAccount() {
  const now = new Date();
  return {
    id: 'user-1',
    username: 'alice',
    master_key_encrypted: 'mk-enc',
    master_key_salt: 'mk-salt',
    created_at: now,
    updated_at: now
  };
}

type Mock = (args: unknown) => Promise<unknown>;

function makeDbClient(overrides: Partial<{
  findUnique: Mock;
  findFirst: Mock;
  deleteMany: Mock;
  updateMany: Mock;
  create: Mock;
  userSession: { create: Mock; updateMany: Mock };
}> = {}) {
  // One set of delegates behind every context, so a test can swap a delegate
  // on the returned object; the `for*` spies record which context was asked for.
  const delegates = {
    user: {
      findUnique: vi.fn().mockResolvedValue(makeAccount()),
      create: vi.fn(),
      update: vi.fn()
    },
    refreshToken: {
      findUnique: overrides.findUnique ?? vi.fn(),
      findFirst: overrides.findFirst ?? vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: overrides.create ?? vi.fn().mockResolvedValue({}),
      delete: vi.fn(),
      deleteMany: overrides.deleteMany ?? vi.fn().mockResolvedValue({ count: 0 }),
      updateMany: overrides.updateMany ?? vi.fn().mockResolvedValue({ count: 1 })
    },
    ...(overrides.userSession ? { userSession: overrides.userSession } : {})
  };
  return Object.assign(delegates, {
    forUser: vi.fn(() => delegates),
    forLogin: vi.fn(() => delegates),
    forRefreshToken: vi.fn(() => delegates)
  }) as never;
}

/** The token that replaced the presented one in its family. */
function makeSuccessor(overrides: Partial<Record<string, unknown>> = {}) {
  const now = Date.now();
  return {
    id: 'token-row-2',
    token: 'current-refresh-token',
    user_id: 'user-1',
    family_id: 'family-1',
    is_revoked: false,
    expires_at: new Date(now + 24 * 60 * 60 * 1000),
    created_at: new Date(now - 5_000),
    session_id: 'session-1',
    ...overrides
  };
}

const tokens = () =>
  vi.fn().mockResolvedValue({ accessToken: 'new-access', refreshToken: 'new-refresh' });

describe('handleRefreshToken - auth vs infrastructure failure classification', () => {
  it('returns { success: false } when the token is not in the database (definitive 401)', async () => {
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(null)
    });

    const result = await handleRefreshToken(
      { refresh_token: 'unknown-token' },
      { db: dbClient }
    );

    expect(result.success).toBe(false);
    expect(result.error).toBe('Invalid or expired refresh token');
  });

  it('revokes the family and returns { success: false } on token reuse (definitive 401)', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 });
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken({ is_revoked: true })),
      // The successor is long past the grace window: this is a replay.
      findFirst: vi.fn().mockResolvedValue(
        makeSuccessor({ created_at: new Date(Date.now() - 10 * 60 * 1000) })
      ),
      deleteMany
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient }
    );

    expect(result.success).toBe(false);
    expect(result.error).toBe('Token reuse detected. Please log in again.');
    expect(deleteMany).toHaveBeenCalledWith({
      where: { family_id: 'family-1' }
    });
  });

  it('returns { success: false } when the token has expired (definitive 401)', async () => {
    const past = new Date(Date.now() - 60_000);
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken({ expires_at: past }))
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient }
    );

    expect(result.success).toBe(false);
    expect(result.error).toBe('Invalid or expired refresh token');
  });

  it('propagates Prisma errors instead of swallowing them (route should map to 5xx)', async () => {
    // Simulates Prisma cold-start / connection error after a docker rebuild.
    // Before the fix, the handler's inner try/catch returned `{ success: false }`,
    // the route mapped to 401, and the client flashed the session-expired banner.
    const dbError = new Error('Can\'t reach database server');
    dbError.name = 'PrismaClientInitializationError';
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockRejectedValue(dbError)
    });

    await expect(
      handleRefreshToken({ refresh_token: 'valid-refresh-token' }, { db: dbClient })
    ).rejects.toThrow('Can\'t reach database server');
  });

  it('propagates JWT signing errors instead of swallowing them', async () => {
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken())
    });
    const generateTokens = vi.fn().mockRejectedValue(new Error('JWT_SECRET missing'));

    await expect(
      handleRefreshToken(
        { refresh_token: 'valid-refresh-token' },
        { db: dbClient, generateTokens }
      )
    ).rejects.toThrow('JWT_SECRET missing');
  });

  it('happy path: rotates the token within the same family', async () => {
    const findUnique = vi.fn().mockResolvedValue(makeStoredToken());
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const create = vi.fn().mockResolvedValue({});
    const dbClient = makeDbClient({ findUnique, updateMany, create });
    const generateTokens = vi.fn().mockResolvedValue({
      accessToken: 'new-access',
      refreshToken: 'new-refresh'
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens }
    );

    expect(result.success).toBe(true);
    expect(result.data?.accessToken).toBe('new-access');
    expect(result.data?.refreshToken).toBe('new-refresh');
    // Conditional: only an unrevoked token is rotated (audit 015 O69).
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'token-row-1', is_revoked: false },
      data: { is_revoked: true }
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        token: 'new-refresh',
        family_id: 'family-1',
        user_id: 'user-1'
      })
    });
    // The successor is stored before the presented token is revoked.
    expect(create.mock.invocationCallOrder[0]).toBeLessThan(
      updateMany.mock.invocationCallOrder[0]
    );
  });

  it('reads the token by its value and everything else as the account it names', async () => {
    const findUnique = vi.fn().mockResolvedValue(makeStoredToken());
    const dbClient = makeDbClient({ findUnique });
    const scopes = dbClient as unknown as {
      forUser: ReturnType<typeof vi.fn>;
      forLogin: ReturnType<typeof vi.fn>;
      forRefreshToken: ReturnType<typeof vi.fn>;
      user: { findUnique: ReturnType<typeof vi.fn> };
    };

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result.success).toBe(true);
    expect(scopes.forRefreshToken).toHaveBeenCalledTimes(1);
    expect(scopes.forRefreshToken).toHaveBeenCalledWith('valid-refresh-token');
    // No join to the account in the token context: it would come back empty.
    expect(findUnique).toHaveBeenCalledWith({ where: { token: 'valid-refresh-token' } });
    expect(scopes.forUser).toHaveBeenCalledWith('user-1');
    expect(scopes.forUser.mock.calls.every(([userId]) => userId === 'user-1')).toBe(true);
    expect(scopes.user.findUnique).toHaveBeenCalledWith({ where: { id: 'user-1' } });
    expect(scopes.forLogin).not.toHaveBeenCalled();
    expect(result.data?.user).toMatchObject({ id: 'user-1', username: 'alice' });
  });

  it('answers account_deleted when the account went between the token read and its own read', async () => {
    const create = vi.fn().mockResolvedValue({});
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken()),
      create
    });
    (dbClient as { user: { findUnique: Mock } }).user.findUnique = vi.fn().mockResolvedValue(null);

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result).toEqual({ success: false, error: 'Account deleted', code: 'account_deleted' });
    expect(create).not.toHaveBeenCalled();
  });

  it('propagates a failed revoke instead of keeping two live tokens', async () => {
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken()),
      updateMany: vi.fn().mockRejectedValue(new Error('connection reset'))
    });

    await expect(
      handleRefreshToken(
        { refresh_token: 'valid-refresh-token' },
        { db: dbClient, generateTokens: tokens() }
      )
    ).rejects.toThrow('connection reset');
  });
});

/**
 * Audit 015 O69: of two requests with the same token only one may rotate it, and
 * a repeat shortly after the rotation (a race, a lost response after the client's
 * 15-second timeout) must not end the family. Later repeats are still reuse.
 */
describe('handleRefreshToken - token of a deleted account', () => {
  /** A database where the presented token has no row (as after the cascade). */
  function dbWithoutTheToken(account: unknown) {
    const dbClient = makeDbClient({ findUnique: vi.fn().mockResolvedValue(null) });
    const findUser = vi.fn().mockResolvedValue(account);
    (dbClient as { user: { findUnique: Mock } }).user.findUnique = findUser;
    return { dbClient, findUser };
  }

  it('says so when the token is one we signed and its account is gone', async () => {
    const { refreshToken } = await generateTokens('user-deleted');
    const { dbClient, findUser } = dbWithoutTheToken(null);

    const result = await handleRefreshToken({ refresh_token: refreshToken }, { db: dbClient });

    expect(result).toEqual({ success: false, error: 'Account deleted', code: 'account_deleted' });
    expect(findUser).toHaveBeenCalledWith({ where: { id: 'user-deleted' }, select: { id: true } });
  });

  it('stays a plain refusal while the account exists (session ended, token revoked)', async () => {
    const { refreshToken } = await generateTokens('user-1');
    const { dbClient } = dbWithoutTheToken({ id: 'user-1' });

    const result = await handleRefreshToken({ refresh_token: refreshToken }, { db: dbClient });

    expect(result).toEqual({ success: false, error: 'Invalid or expired refresh token' });
  });

  it('never asks about an account for a token we did not sign', async () => {
    const { dbClient, findUser } = dbWithoutTheToken(null);

    const result = await handleRefreshToken({ refresh_token: 'not-a-jwt' }, { db: dbClient });

    expect(result).toEqual({ success: false, error: 'Invalid or expired refresh token' });
    expect(findUser).not.toHaveBeenCalled();
  });

  it('does not take an access token as proof', async () => {
    const { accessToken } = await generateTokens('user-deleted');
    const { dbClient, findUser } = dbWithoutTheToken(null);

    const result = await handleRefreshToken({ refresh_token: accessToken }, { db: dbClient });

    expect(result.code).toBeUndefined();
    expect(findUser).not.toHaveBeenCalled();
  });

  it('propagates a database error from the account lookup (route maps it to 5xx)', async () => {
    const { refreshToken } = await generateTokens('user-deleted');
    const dbClient = makeDbClient({ findUnique: vi.fn().mockResolvedValue(null) });
    (dbClient as { user: { findUnique: Mock } }).user.findUnique = vi
      .fn()
      .mockRejectedValue(new Error('connection refused'));

    await expect(
      handleRefreshToken({ refresh_token: refreshToken }, { db: dbClient })
    ).rejects.toThrow('connection refused');
  });
});

describe('handleRefreshToken - conditional rotation and reuse grace window', () => {
  it('gives the loser of a race the family current token, without revoking the family', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const findFirst = vi.fn().mockResolvedValue(makeSuccessor());
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken()),
      // Another request revoked the token between our read and our update.
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findFirst,
      deleteMany
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result.success).toBe(true);
    expect(result.data?.refreshToken).toBe('current-refresh-token');
    expect(result.data?.accessToken).toBe('new-access');
    expect(result.sessionId).toBe('session-1');
    // Only our own successor goes, never the family.
    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(deleteMany).toHaveBeenCalledWith({ where: { token: 'new-refresh' } });
    expect(findFirst).toHaveBeenCalledWith({
      where: { family_id: 'family-1', created_at: { gt: expect.any(Date) } },
      orderBy: { created_at: 'asc' }
    });
  });

  it('treats a lost race as reuse when no current token is within the window', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken()),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      findFirst: vi.fn().mockResolvedValue(null),
      deleteMany
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result.success).toBe(false);
    expect(result.error).toBe('Token reuse detected. Please log in again.');
    expect(deleteMany).toHaveBeenCalledWith({ where: { family_id: 'family-1' } });
  });

  it('answers a repeat of a just-rotated token with the current token (lost response)', async () => {
    const deleteMany = vi.fn();
    const create = vi.fn();
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken({ is_revoked: true })),
      findFirst: vi.fn().mockResolvedValue(
        makeSuccessor({
          created_at: new Date(Date.now() - (REFRESH_TOKEN_REUSE_GRACE_SECONDS - 10) * 1000)
        })
      ),
      deleteMany,
      create
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result.success).toBe(true);
    expect(result.data?.refreshToken).toBe('current-refresh-token');
    expect(deleteMany).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('keeps the window above the 15-second client refresh timeout', () => {
    expect(REFRESH_TOKEN_REUSE_GRACE_SECONDS).toBeGreaterThan(15);
  });

  it('treats a repeat outside the window as reuse', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 });
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken({ is_revoked: true })),
      findFirst: vi.fn().mockResolvedValue(
        makeSuccessor({
          created_at: new Date(Date.now() - (REFRESH_TOKEN_REUSE_GRACE_SECONDS + 5) * 1000)
        })
      ),
      deleteMany
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result.success).toBe(false);
    expect(deleteMany).toHaveBeenCalledWith({ where: { family_id: 'family-1' } });
  });

  it('treats a repeat as reuse once the successor itself was rotated', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 3 });
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken({ is_revoked: true })),
      findFirst: vi.fn().mockResolvedValue(makeSuccessor({ is_revoked: true })),
      deleteMany
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result.success).toBe(false);
    expect(deleteMany).toHaveBeenCalledWith({ where: { family_id: 'family-1' } });
  });

  it('has no grace without findFirst on the database client', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 });
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken({ is_revoked: true })),
      deleteMany
    });
    (dbClient as { refreshToken: { findFirst?: unknown } }).refreshToken.findFirst = undefined;

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result.success).toBe(false);
    expect(deleteMany).toHaveBeenCalledWith({ where: { family_id: 'family-1' } });
  });
});

/**
 * Audit 015 N2: the device's session follows its refresh token, so a device in
 * daily use stays in Settings -> Sessions and can be revoked on its own.
 */
describe('handleRefreshToken - device session', () => {
  function sessions(updateCount = 1) {
    return {
      create: vi.fn().mockResolvedValue({ id: 'session-new' }),
      updateMany: vi.fn().mockResolvedValue({ count: updateCount })
    };
  }

  it('slides the session expiry with the token and returns the session id', async () => {
    const userSession = sessions();
    const create = vi.fn().mockResolvedValue({});
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken({ session_id: 'session-1' })),
      create,
      userSession
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result.success).toBe(true);
    expect(result.sessionId).toBe('session-1');
    expect(userSession.updateMany).toHaveBeenCalledWith({
      where: { id: 'session-1', user_id: 'user-1', is_active: true },
      data: { expires_at: expect.any(Date) }
    });
    const slidTo = userSession.updateMany.mock.calls[0][0].data.expires_at as Date;
    const tokenExpiry = create.mock.calls[0][0].data.expires_at as Date;
    expect(slidTo.getTime()).toBe(tokenExpiry.getTime());
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({ session_id: 'session-1' })
    });
    expect(userSession.create).not.toHaveBeenCalled();
    // The session id stays out of `data`, which routes spread into the body.
    expect(result.data).not.toHaveProperty('sessionId');
  });

  it('refuses a token whose session has ended, and drops its family', async () => {
    const userSession = sessions(0);
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const generateTokens = tokens();
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken({ session_id: 'session-revoked' })),
      deleteMany,
      userSession
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens }
    );

    expect(result.success).toBe(false);
    expect(result.error).toBe('Invalid or expired refresh token');
    expect(deleteMany).toHaveBeenCalledWith({ where: { family_id: 'family-1' } });
    expect(generateTokens).not.toHaveBeenCalled();
  });

  it('gives a token without a session one, linked to the new token', async () => {
    const userSession = sessions();
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken({ session_id: null })),
      updateMany,
      userSession
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result.success).toBe(true);
    expect(result.sessionId).toBe('session-new');
    expect(userSession.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ user_id: 'user-1', is_active: true })
    });
    expect(updateMany).toHaveBeenCalledWith({
      where: { token: 'new-refresh', user_id: 'user-1' },
      data: { session_id: 'session-new' }
    });
  });

  it('still refreshes when starting the missing session fails', async () => {
    const userSession = {
      create: vi.fn().mockRejectedValue(new Error('db hiccup')),
      updateMany: vi.fn()
    };
    const dbClient = makeDbClient({
      findUnique: vi.fn().mockResolvedValue(makeStoredToken({ session_id: null })),
      userSession
    });

    const result = await handleRefreshToken(
      { refresh_token: 'valid-refresh-token' },
      { db: dbClient, generateTokens: tokens() }
    );

    expect(result.success).toBe(true);
    expect(result.data?.refreshToken).toBe('new-refresh');
    expect(result.sessionId).toBeUndefined();
  });
});

/**
 * Logout ends the session of the device that logs out, never the user's other
 * devices. It used to delete every refresh token of the user, so signing out on
 * one device (e.g. the macOS app) expired the session on the phone as soon as its
 * 15-minute access token ran out. "Log out everywhere" is `/logout-all`.
 */
describe('handleLogout - ends only the current device', () => {
  it('revokes the family of the presented refresh token and its session, scoped to the user', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValue({ user_id: 'user-1', family_id: 'family-1', session_id: 'session-1' });
    const deleteMany = vi.fn().mockResolvedValue({ count: 2 });
    const dbClient = makeDbClient({ findUnique, deleteMany });

    const result = await handleLogout('user-1', { db: dbClient }, undefined, {
      refreshToken: 'device-refresh-token'
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ userId: 'user-1', sessionIds: ['session-1'] });
    expect(findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { token: 'device-refresh-token' } })
    );
    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        user_id: 'user-1',
        OR: [{ family_id: 'family-1' }, { session_id: { in: ['session-1'] } }]
      }
    });
  });

  it('revokes by session id alone when no refresh token is presented', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const dbClient = makeDbClient({ deleteMany });

    const result = await handleLogout('user-1', { db: dbClient }, undefined, {
      sessionId: 'session-1'
    });

    expect(result.success).toBe(true);
    expect(result.data?.sessionIds).toEqual(['session-1']);
    expect(deleteMany).toHaveBeenCalledWith({
      where: { user_id: 'user-1', OR: [{ session_id: { in: ['session-1'] } }] }
    });
  });

  it('revokes no refresh token when nothing names the device (never all of the user)', async () => {
    const deleteMany = vi.fn();
    const dbClient = makeDbClient({ deleteMany });

    const result = await handleLogout('user-1', { db: dbClient });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ userId: 'user-1', sessionIds: [] });
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it("ignores a refresh token of another user than the access token's", async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValue({ user_id: 'user-2', family_id: 'family-2', session_id: 'session-2' });
    const deleteMany = vi.fn();
    const dbClient = makeDbClient({ findUnique, deleteMany });

    const result = await handleLogout('user-1', { db: dbClient }, undefined, {
      refreshToken: 'someone-elses-token'
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ userId: 'user-1', sessionIds: [] });
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('names the user from the refresh token when the access token has expired', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValue({ user_id: 'user-1', family_id: 'family-1', session_id: null });
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const dbClient = makeDbClient({ findUnique, deleteMany });

    const result = await handleLogout(undefined, { db: dbClient }, undefined, {
      refreshToken: 'device-refresh-token'
    });

    expect(result.success).toBe(true);
    expect(result.data).toEqual({ userId: 'user-1', sessionIds: [] });
    expect(deleteMany).toHaveBeenCalledWith({
      where: { user_id: 'user-1', OR: [{ family_id: 'family-1' }] }
    });
  });

  it('deactivates the named sessions of the user when the client has userSession', async () => {
    const findUnique = vi
      .fn()
      .mockResolvedValue({ user_id: 'user-1', family_id: 'family-1', session_id: 'session-1' });
    const userSession = {
      create: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 })
    };
    const dbClient = makeDbClient({ findUnique, userSession });

    const result = await handleLogout('user-1', { db: dbClient }, undefined, {
      refreshToken: 'device-refresh-token'
    });

    expect(result.success).toBe(true);
    expect(userSession.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['session-1'] }, user_id: 'user-1' },
      data: { is_active: false }
    });
  });

  it('fails without touching the database when neither a user nor a known token is given', async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const deleteMany = vi.fn();
    const dbClient = makeDbClient({ findUnique, deleteMany });

    const result = await handleLogout(undefined, { db: dbClient }, undefined, {
      refreshToken: 'unknown-token',
      sessionId: 'session-1'
    });

    expect(result.success).toBe(false);
    expect(deleteMany).not.toHaveBeenCalled();
  });
});
