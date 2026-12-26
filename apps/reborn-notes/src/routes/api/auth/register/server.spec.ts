import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// Audit 015 N2: registration signs the new account in on this device, so it
// starts a session like a login does - the device then shows in the sessions
// list and can be revoked on its own. The handler itself is stubbed here.

const mockPrisma = {
  user: {},
  refreshToken: {},
  taskList: {},
  userSession: {}
};

// The scope functions of @reborn/database. The route hands all three to the
// handler (which creates the account by its name through `forLogin`) and
// itself acts only as the account that came back (`forUser`).
const mockScopes = {
  forUser: vi.fn<(userId: string) => typeof mockPrisma>(() => mockPrisma),
  forLogin: vi.fn(() => mockPrisma),
  forRefreshToken: vi.fn(() => mockPrisma)
};

vi.mock('@reborn/database', () => mockScopes);

vi.mock('@reborn/utils', () => ({
  createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

const handleE2ERegister = vi.fn();
const startDeviceSession = vi.fn();
vi.mock('@reborn/auth/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@reborn/auth/server')>()),
  handleE2ERegister: (...args: unknown[]) => handleE2ERegister(...args),
  startDeviceSession: (...args: unknown[]) => startDeviceSession(...args)
}));

// ── Helpers ──────────────────────────────────────────────────────

async function callRegister(headers: Record<string, string> = {}) {
  const { POST } = await import('./+server');
  const event = {
    request: new Request('http://localhost/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ username: 'alice' })
    }),
    cookies: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }
  };
  const response = await (POST as unknown as (event: unknown) => Promise<Response>)(event);
  return { status: response.status, body: await response.json(), event };
}

beforeEach(() => {
  vi.clearAllMocks();
  handleE2ERegister.mockResolvedValue({
    success: true,
    data: {
      success: true,
      user: { id: 'user-1', username: 'alice' },
      encryptedMasterKey: 'mk',
      masterKeySalt: 'salt',
      accessToken: 'reg-access',
      refreshToken: 'reg-refresh'
    }
  });
  startDeviceSession.mockResolvedValue('session-reg');
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/auth/register - device session (reborn-notes)', () => {
  it('web: starts a session for the new token and names it in the httpOnly cookie', async () => {
    const { status, body, event } = await callRegister();

    expect(status).toBe(201);
    expect(handleE2ERegister).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'alice' }),
      expect.objectContaining({ db: mockScopes })
    );
    // The session is started as the new account; the route names no other.
    expect(mockScopes.forUser).toHaveBeenCalledWith('user-1');
    expect(mockScopes.forUser.mock.calls.every(([userId]) => userId === 'user-1')).toBe(true);
    expect(mockScopes.forLogin).not.toHaveBeenCalled();
    expect(mockScopes.forRefreshToken).not.toHaveBeenCalled();
    expect(startDeviceSession).toHaveBeenCalledWith(mockPrisma, 'user-1', 'reg-refresh');
    expect(event.cookies.set).toHaveBeenCalledWith(
      'session_id',
      'session-reg',
      expect.objectContaining({ httpOnly: true, path: '/' })
    );
    // Web body unchanged: no refresh token, no session id.
    expect(body.data).not.toHaveProperty('refresh_token');
    expect(body.data).not.toHaveProperty('session_id');
  });

  it('native: returns the refresh token and the session id in the body', async () => {
    const { status, body } = await callRegister({ 'x-reborn-client': 'native' });

    expect(status).toBe(201);
    expect(body.data.refresh_token).toBe('reg-refresh');
    expect(body.data.session_id).toBe('session-reg');
  });

  it('still registers when the session cannot be started', async () => {
    startDeviceSession.mockRejectedValue(new Error('db hiccup'));

    const { status, body, event } = await callRegister({ 'x-reborn-client': 'native' });

    expect(status).toBe(201);
    expect(body.data.access_token).toBe('reg-access');
    expect(body.data).not.toHaveProperty('session_id');
    expect(event.cookies.set).not.toHaveBeenCalledWith(
      'session_id',
      expect.anything(),
      expect.anything()
    );
  });
});
