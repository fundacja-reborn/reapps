import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as OTPAuth from 'otpauth';

/**
 * Deleting the account takes the password and, when 2FA is on, the second
 * factor (authenticator or recovery code). An account without 2FA stays on the
 * password alone.
 *
 * The check itself (`requireSecondFactor`) and the lockouts are the real ones:
 * codes here are real TOTP codes of a test secret.
 */

// ── Mocks ────────────────────────────────────────────────────────

const mockPrisma = {
  user: { findUnique: vi.fn(), delete: vi.fn() },
  recoveryCode: { updateMany: vi.fn() }
};

// The account is read, checked and deleted through the client scoped to it.
const forUser = vi.fn<(userId: string) => typeof mockPrisma>(() => mockPrisma);

vi.mock('@reborn/database', () => ({ forUser }));

vi.mock('@reborn/crypto', () => ({
  verifyPassword: vi.fn(async (password: string) => password === 'correct-password')
}));

vi.mock('$lib/server/auth', () => ({
  getUserFromToken: vi.fn(async (authorization: string | null) =>
    authorization === 'Bearer valid-token' ? USER_ID : null
  )
}));

vi.mock('@reborn/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@reborn/utils')>()),
  createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

// ── Helpers ──────────────────────────────────────────────────────

const USER_ID = '550e8400-e29b-41d4-a716-446655440000';
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

function totp() {
  return new OTPAuth.TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(SECRET)
  });
}

/** The code the authenticator app shows now. */
function validCode(): string {
  return totp().generate();
}

/** Six digits that are none of the codes accepted now. */
function wrongCode(): string {
  const now = Date.now();
  const accepted = new Set(
    [-1, 0, 1].map((step) => totp().generate({ timestamp: now + step * 30_000 }))
  );
  let candidate = 0;
  while (accepted.has(String(candidate).padStart(6, '0'))) candidate++;
  return String(candidate).padStart(6, '0');
}

function userWith(twoFactorAuth: { is_enabled: boolean; secret_server: string } | null) {
  return { id: USER_ID, password_hash: 'hash', twoFactorAuth };
}

async function lockouts() {
  return await import('$lib/server/rate-limit');
}

async function call(body: unknown, authorization = 'Bearer valid-token') {
  const { DELETE } = await import('./+server');
  const request = new Request('http://localhost/api/auth/delete-account', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', authorization },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const cookies = { delete: vi.fn() };
  const response = await (DELETE as unknown as (event: unknown) => Promise<Response>)({
    request,
    cookies
  });
  return { response, status: response.status, data: await response.json(), cookies };
}

// ── Setup ────────────────────────────────────────────────────────

beforeEach(async () => {
  vi.clearAllMocks();
  // A fixed clock, ten seconds into a 30 s period: a code cannot cross a
  // period boundary between being generated and being checked.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-25T12:00:10Z'));

  mockPrisma.user.findUnique.mockResolvedValue(
    userWith({ is_enabled: true, secret_server: SECRET })
  );
  mockPrisma.user.delete.mockResolvedValue({});
  mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 0 });

  const { deleteAccountLockout, twoFactorLockout } = await lockouts();
  deleteAccountLockout.reset(USER_ID);
  twoFactorLockout.reset(USER_ID);
});

afterEach(() => {
  vi.useRealTimers();
});

// ── Tests ────────────────────────────────────────────────────────

describe('DELETE /api/auth/delete-account (reborn-notes)', () => {
  it('rejects a request without a valid token', async () => {
    const { status } = await call({ password: 'correct-password' }, 'Bearer nope');

    expect(status).toBe(401);
    expect(forUser).not.toHaveBeenCalled();
    expect(mockPrisma.user.delete).not.toHaveBeenCalled();
  });

  it('asks for the password', async () => {
    const { status, data } = await call({ code: validCode() });

    expect(status).toBe(400);
    expect(data.error).toBe('Password is required');
    expect(mockPrisma.user.delete).not.toHaveBeenCalled();
  });

  it('a wrong password is refused before the code is looked at', async () => {
    const { deleteAccountLockout } = await lockouts();
    const passwordFailure = vi.spyOn(deleteAccountLockout, 'recordFailure');

    const { status, data } = await call({ password: 'wrong-password', code: 'ABCDE-FGHIJ' });

    expect(status).toBe(400);
    expect(data.error).toBe('Invalid password');
    expect(data.code).toBeUndefined();
    expect(passwordFailure).toHaveBeenCalledWith(USER_ID);
    // A recovery code sent with a wrong password is not used up.
    expect(mockPrisma.recoveryCode.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.user.delete).not.toHaveBeenCalled();
  });

  it('2FA on, password alone: 400 two_factor_required, the account stays', async () => {
    const { deleteAccountLockout, twoFactorLockout } = await lockouts();
    const passwordFailure = vi.spyOn(deleteAccountLockout, 'recordFailure');
    const codeFailure = vi.spyOn(twoFactorLockout, 'recordFailure');

    const { status, data, cookies } = await call({ password: 'correct-password' });

    expect(status).toBe(400);
    expect(data).toEqual({
      success: false,
      error: 'Two-factor code required',
      code: 'two_factor_required'
    });
    expect(mockPrisma.user.delete).not.toHaveBeenCalled();
    expect(cookies.delete).not.toHaveBeenCalled();
    // Being told to ask for a code is not a failed attempt.
    expect(passwordFailure).not.toHaveBeenCalled();
    expect(codeFailure).not.toHaveBeenCalled();
  });

  it('2FA on, wrong code: 400 two_factor_invalid, counted against the code lockout', async () => {
    const { deleteAccountLockout, twoFactorLockout } = await lockouts();
    const passwordFailure = vi.spyOn(deleteAccountLockout, 'recordFailure');
    const codeFailure = vi.spyOn(twoFactorLockout, 'recordFailure');

    const { status, data } = await call({ password: 'correct-password', code: wrongCode() });

    expect(status).toBe(400);
    expect(data.code).toBe('two_factor_invalid');
    expect(mockPrisma.user.delete).not.toHaveBeenCalled();
    expect(codeFailure).toHaveBeenCalledWith(USER_ID);
    expect(passwordFailure).not.toHaveBeenCalled();
  });

  it('2FA on, code from the app: the account is deleted and the cookies cleared', async () => {
    const { status, data, cookies } = await call({
      password: 'correct-password',
      code: validCode()
    });

    expect(status).toBe(200);
    expect(data.success).toBe(true);
    // Deleted as the account itself: no other context reaches the row.
    expect(forUser).toHaveBeenCalledWith(USER_ID);
    expect(forUser.mock.calls.every(([userId]) => userId === USER_ID)).toBe(true);
    expect(mockPrisma.user.delete).toHaveBeenCalledWith({ where: { id: USER_ID } });
    expect(cookies.delete).toHaveBeenCalledWith('refresh_token', { path: '/' });
    expect(cookies.delete).toHaveBeenCalledWith('session_id', { path: '/' });
  });

  it('2FA on, recovery code: accepted and marked used', async () => {
    mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 1 });

    const { status } = await call({ password: 'correct-password', code: 'abcde-fghij' });

    expect(status).toBe(200);
    expect(mockPrisma.recoveryCode.updateMany).toHaveBeenCalledWith({
      where: { user_id: USER_ID, code_hash: expect.any(String), is_used: false },
      data: { is_used: true, used_at: expect.any(Date) }
    });
    expect(mockPrisma.user.delete).toHaveBeenCalledWith({ where: { id: USER_ID } });
  });

  it('five wrong codes lock the code step, even for a right code', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data } = await call({ password: 'correct-password', code: wrongCode() });
      expect(data.code).toBe('two_factor_invalid');
    }

    const { status, response } = await call({ password: 'correct-password', code: validCode() });

    expect(status).toBe(429);
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(mockPrisma.user.delete).not.toHaveBeenCalled();
  });

  it('five wrong passwords lock the operation', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      await call({ password: 'wrong-password' });
    }

    const { status, response } = await call({ password: 'correct-password', code: validCode() });

    expect(status).toBe(429);
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(mockPrisma.user.delete).not.toHaveBeenCalled();
  });

  it('a right password clears earlier wrong ones, with or without a code', async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      await call({ password: 'wrong-password' });
    }
    await call({ password: 'correct-password' });
    await call({ password: 'wrong-password' });

    const { status } = await call({ password: 'correct-password' });

    // Not 429: the fifth wrong password started a new count.
    expect(status).toBe(400);
  });

  it('an account without 2FA is deleted on the password alone', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(userWith(null));

    const { status } = await call({ password: 'correct-password' });

    expect(status).toBe(200);
    expect(mockPrisma.user.delete).toHaveBeenCalledWith({ where: { id: USER_ID } });
    expect(mockPrisma.recoveryCode.updateMany).not.toHaveBeenCalled();
  });

  it('a 2FA setup that was never confirmed does not ask for a code', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(
      userWith({ is_enabled: false, secret_server: SECRET })
    );

    const { status } = await call({ password: 'correct-password' });

    expect(status).toBe(200);
    expect(mockPrisma.user.delete).toHaveBeenCalled();
  });
});
