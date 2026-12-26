import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// Changing the password signs every other device out and keeps this one
// (audit 015 N2): the new refresh token goes into this device's session, the
// other sessions end. `findDeviceSession` runs for real against the stubs.

const mockPrisma = {
  user: { findUnique: vi.fn(), update: vi.fn() },
  refreshToken: { findUnique: vi.fn(), deleteMany: vi.fn(), create: vi.fn() },
  userSession: { findFirst: vi.fn(), updateMany: vi.fn() }
};

// Every read and write goes through the client scoped to the signed-in account.
const forUser = vi.fn<(userId: string) => typeof mockPrisma>(() => mockPrisma);

vi.mock('@reborn/database', () => ({ forUser }));

vi.mock('@reborn/utils', () => ({
  createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

vi.mock('@reborn/crypto', () => ({
  verifyPassword: vi.fn().mockResolvedValue(true),
  hashPassword: vi.fn().mockResolvedValue('new-hash')
}));

vi.mock('$lib/server/rate-limit', () => ({
  changePasswordLockout: {
    retryAfter: vi.fn().mockReturnValue(0),
    reset: vi.fn(),
    recordFailure: vi.fn()
  }
}));

vi.mock('@reborn/auth/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@reborn/auth/server')>()),
  verifyToken: vi.fn().mockResolvedValue({ userId: 'user-1' }),
  blacklistAccessToken: vi.fn().mockResolvedValue(undefined),
  generateTokens: vi.fn().mockResolvedValue({
    accessToken: 'new-access',
    refreshToken: 'new-refresh'
  })
}));

// ── Helpers ──────────────────────────────────────────────────────

async function callChangePassword(
  cookieJar: Record<string, string> = {},
  headers: Record<string, string> = {}
) {
  const { POST } = await import('./+server');
  const event = {
    request: new Request('http://localhost/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer access', ...headers },
      body: JSON.stringify({
        currentPassword: 'old password',
        newPassword: 'new password 123',
        newEncryptedMasterKey: 'new-mk',
        newMasterKeySalt: 'new-salt'
      })
    }),
    cookies: {
      get: vi.fn((name: string) => cookieJar[name]),
      set: vi.fn(),
      delete: vi.fn()
    }
  };
  const response = await (POST as unknown as (event: unknown) => Promise<Response>)(event);
  return { status: response.status, body: await response.json(), event };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1', password_hash: 'old-hash' });
  mockPrisma.user.update.mockResolvedValue({});
  mockPrisma.refreshToken.findUnique.mockResolvedValue(null);
  mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 3 });
  mockPrisma.refreshToken.create.mockResolvedValue({});
  mockPrisma.userSession.findFirst.mockResolvedValue(null);
  mockPrisma.userSession.updateMany.mockResolvedValue({ count: 2 });
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/auth/change-password - device sessions (reborn-notes)', () => {
  it('web: keeps the session of this browser and ends every other one', async () => {
    mockPrisma.refreshToken.findUnique.mockResolvedValue({
      user_id: 'user-1',
      session_id: 'session-web'
    });
    mockPrisma.userSession.findFirst.mockResolvedValue({ id: 'session-web' });

    const { status, event } = await callChangePassword({
      refresh_token: 'web-refresh',
      session_id: 'session-web'
    });

    expect(status).toBe(200);
    expect(forUser).toHaveBeenCalledWith('user-1');
    expect(forUser.mock.calls.every(([userId]) => userId === 'user-1')).toBe(true);
    expect(mockPrisma.refreshToken.deleteMany).toHaveBeenCalledWith({
      where: { user_id: 'user-1' }
    });
    expect(mockPrisma.userSession.updateMany).toHaveBeenCalledWith({
      where: { user_id: 'user-1', is_active: true, NOT: { id: 'session-web' } },
      data: { is_active: false }
    });
    expect(mockPrisma.refreshToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ token: 'new-refresh', session_id: 'session-web' })
    });
    // This session slides with its new token, and the cookie is renewed.
    expect(mockPrisma.userSession.updateMany).toHaveBeenCalledWith({
      where: { id: 'session-web', user_id: 'user-1' },
      data: { expires_at: expect.any(Date) }
    });
    expect(event.cookies.set).toHaveBeenCalledWith(
      'session_id',
      'session-web',
      expect.objectContaining({ httpOnly: true })
    );
  });

  it('native: the session header names the session to keep', async () => {
    mockPrisma.userSession.findFirst.mockResolvedValue({ id: 'session-native' });

    const { status, body } = await callChangePassword(
      {},
      { 'x-reborn-client': 'native', 'x-reborn-session-id': 'session-native' }
    );

    expect(status).toBe(200);
    expect(mockPrisma.userSession.findFirst).toHaveBeenCalledWith({
      where: { id: 'session-native', user_id: 'user-1', is_active: true },
      select: { id: true }
    });
    expect(body.data.refresh_token).toBe('new-refresh');
    expect(body.data.session_id).toBe('session-native');
  });

  it('ends every session, and starts none, when nothing names this device', async () => {
    const { status, body, event } = await callChangePassword();

    expect(status).toBe(200);
    expect(mockPrisma.userSession.updateMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.userSession.updateMany).toHaveBeenCalledWith({
      where: { user_id: 'user-1', is_active: true },
      data: { is_active: false }
    });
    expect(mockPrisma.refreshToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ token: 'new-refresh', session_id: undefined })
    });
    expect(event.cookies.set).not.toHaveBeenCalledWith(
      'session_id',
      expect.anything(),
      expect.anything()
    );
    expect(body.data).not.toHaveProperty('session_id');
  });

  it('never keeps a session the device names but does not own', async () => {
    // The refresh cookie is another account's; the session id is not active for this user.
    mockPrisma.refreshToken.findUnique.mockResolvedValue({
      user_id: 'user-2',
      session_id: 'session-of-user-2'
    });

    await callChangePassword({ refresh_token: 'foreign', session_id: 'session-of-user-2' });

    expect(mockPrisma.userSession.findFirst).toHaveBeenCalledTimes(1);
    expect(mockPrisma.userSession.updateMany).toHaveBeenCalledWith({
      where: { user_id: 'user-1', is_active: true },
      data: { is_active: false }
    });
  });
});
