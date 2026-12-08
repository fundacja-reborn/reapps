import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// A login on a device that still holds a session replaces it (audit 015 N2):
// the device gets a new refresh token and no longer has the old one, so the old
// session would linger in the list - e.g. registration followed by the client's
// automatic login. `handleLogin` and the session helpers are stubbed here.

const mockPrisma = {
  user: {},
  refreshToken: { deleteMany: vi.fn() },
  userSession: { deleteMany: vi.fn() },
  twoFactorAuth: { findUnique: vi.fn() }
};

vi.mock('@reborn/database', () => ({ prisma: mockPrisma }));

vi.mock('@reborn/utils', () => ({
  createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

vi.mock('$lib/server/rate-limit', () => ({
  loginLockout: {
    isLocked: vi.fn().mockReturnValue(false),
    retryAfter: vi.fn().mockReturnValue(0),
    reset: vi.fn(),
    recordFailure: vi.fn()
  }
}));

const handleLogin = vi.fn();
const startDeviceSession = vi.fn();
const endDeviceSession = vi.fn();
vi.mock('@reborn/auth/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@reborn/auth/server')>()),
  handleLogin: (...args: unknown[]) => handleLogin(...args),
  startDeviceSession: (...args: unknown[]) => startDeviceSession(...args),
  endDeviceSession: (...args: unknown[]) => endDeviceSession(...args),
  generateSingleUseToken: vi.fn().mockResolvedValue('challenge-token')
}));

// ── Helpers ──────────────────────────────────────────────────────

async function callLogin(
  cookieJar: Record<string, string> = {},
  headers: Record<string, string> = {}
) {
  const { POST } = await import('./+server');
  const jar = { ...cookieJar };
  const event = {
    request: new Request('http://localhost/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ username: 'alice', password: 'correct horse' })
    }),
    cookies: {
      get: vi.fn((name: string) => jar[name]),
      set: vi.fn((name: string, value: string) => {
        jar[name] = value;
      }),
      delete: vi.fn()
    }
  };
  const response = await (POST as unknown as (event: unknown) => Promise<Response>)(event);
  return { status: response.status, body: await response.json(), event };
}

beforeEach(() => {
  vi.clearAllMocks();
  handleLogin.mockResolvedValue({
    success: true,
    data: {
      success: true,
      user: { id: 'user-1', username: 'alice' },
      encryptedMasterKey: 'mk',
      masterKeySalt: 'salt',
      accessToken: 'new-access',
      refreshToken: 'new-refresh'
    }
  });
  mockPrisma.twoFactorAuth.findUnique.mockResolvedValue(null);
  mockPrisma.userSession.deleteMany.mockResolvedValue({ count: 0 });
  startDeviceSession.mockResolvedValue('session-new');
  endDeviceSession.mockResolvedValue(null);
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/auth/login - device session (reborn-notes)', () => {
  it('web: ends the session named by the cookies the browser held, then starts a new one', async () => {
    const { status } = await callLogin({ refresh_token: 'old-refresh', session_id: 'old-session' });

    expect(status).toBe(200);
    // The cookies are read before the new ones overwrite them.
    expect(endDeviceSession).toHaveBeenCalledWith(expect.anything(), 'user-1', {
      refreshToken: 'old-refresh',
      sessionId: 'old-session'
    });
    expect(startDeviceSession).toHaveBeenCalledWith(mockPrisma, 'user-1', 'new-refresh');
    expect(endDeviceSession.mock.invocationCallOrder[0]).toBeLessThan(
      startDeviceSession.mock.invocationCallOrder[0]
    );
  });

  it('native: the session header names the session to replace; the new id is in the body', async () => {
    const { status, body } = await callLogin(
      {},
      { 'x-reborn-client': 'native', 'x-reborn-session-id': 'old-native-session' }
    );

    expect(status).toBe(200);
    expect(endDeviceSession).toHaveBeenCalledWith(expect.anything(), 'user-1', {
      refreshToken: undefined,
      sessionId: 'old-native-session'
    });
    expect(body.data.session_id).toBe('session-new');
    expect(body.data.refresh_token).toBe('new-refresh');
  });

  it('ends nothing before the second factor when 2FA is on', async () => {
    mockPrisma.twoFactorAuth.findUnique.mockResolvedValue({ is_enabled: true });
    mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 1 });

    const { status, body } = await callLogin({ refresh_token: 'old-refresh' });

    expect(status).toBe(200);
    expect(body.data.twoFactorRequired).toBe(true);
    expect(endDeviceSession).not.toHaveBeenCalled();
    expect(startDeviceSession).not.toHaveBeenCalled();
  });

  it('still logs in when ending the previous session fails', async () => {
    endDeviceSession.mockRejectedValue(new Error('db hiccup'));

    const { status, body } = await callLogin({ refresh_token: 'old-refresh' });

    expect(status).toBe(200);
    expect(body.data.access_token).toBe('new-access');
    expect(startDeviceSession).toHaveBeenCalled();
  });
});
