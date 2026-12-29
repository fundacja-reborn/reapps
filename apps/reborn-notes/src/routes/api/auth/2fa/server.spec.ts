import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as OTPAuth from 'otpauth';
import { hashRecoveryCode } from '@reborn/auth/server';

/**
 * Turning 2FA off takes the password and, when 2FA is on, the second factor
 * (authenticator or recovery code). The password alone used to be enough, so
 * whoever held it and a session could remove the second factor.
 *
 * The check itself (`requireSecondFactor`) and the lockouts are the real ones:
 * codes here are real TOTP codes of a test secret.
 */

// ── Mocks ────────────────────────────────────────────────────────

// What `db.transaction(fn)` hands to `fn`. Its own spies, so a statement inside
// the transaction can be told from one made outside it.
const mockTx = {
  // The advisory lock of `replaceRecoveryCodes`: one replacement at a time.
  $queryRaw: vi.fn(),
  twoFactorAuth: { update: vi.fn(), deleteMany: vi.fn() },
  recoveryCode: { deleteMany: vi.fn(), createMany: vi.fn() }
};

// The client scoped to the account (`forUser(userId)`).
const mockPrisma = {
  user: { findUnique: vi.fn() },
  twoFactorAuth: { findUnique: vi.fn(), update: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() },
  recoveryCode: { updateMany: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn() },
  transaction: vi.fn(async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx))
};

const forUser = vi.fn(() => mockPrisma);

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

async function call(
  method: 'GET' | 'POST' | 'DELETE' | 'PUT',
  body: unknown,
  authorization = 'Bearer valid-token'
) {
  const handlers = await import('./+server');
  const request = new Request('http://localhost/api/auth/2fa', {
    method,
    headers: { 'Content-Type': 'application/json', authorization },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const response = await (handlers[method] as unknown as (event: unknown) => Promise<Response>)({
    request
  });
  return { response, status: response.status, data: await response.json() };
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
  mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 0 });
  mockTx.twoFactorAuth.deleteMany.mockResolvedValue({ count: 1 });
  mockTx.recoveryCode.deleteMany.mockResolvedValue({ count: 0 });
  mockTx.twoFactorAuth.update.mockResolvedValue({});
  mockTx.$queryRaw.mockResolvedValue([{ locked: true }]);
  mockTx.recoveryCode.createMany.mockResolvedValue({ count: 8 });

  const { twoFactorDisableLockout, twoFactorLockout } = await lockouts();
  twoFactorDisableLockout.reset(USER_ID);
  twoFactorLockout.reset(USER_ID);
});

afterEach(() => {
  vi.useRealTimers();
});

// ── Tests ────────────────────────────────────────────────────────

describe('DELETE /api/auth/2fa (reborn-notes)', () => {
  it('rejects a request without a valid token', async () => {
    const { status } = await call('DELETE', { password: 'correct-password' }, 'Bearer nope');

    expect(status).toBe(401);
    expect(forUser).not.toHaveBeenCalled();
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
  });

  it('asks for the password', async () => {
    const { status, data } = await call('DELETE', { code: validCode() });

    expect(status).toBe(400);
    expect(data.error).toBe('Password is required');
  });

  it('a wrong password is refused before the code is looked at', async () => {
    const { status, data } = await call('DELETE', {
      password: 'wrong-password',
      code: 'ABCDE-FGHIJ'
    });

    expect(status).toBe(400);
    expect(data.error).toBe('Invalid password');
    expect(data.code).toBeUndefined();
    // A recovery code sent with a wrong password is not used up.
    expect(mockPrisma.recoveryCode.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
  });

  it('2FA on, password alone: 400 two_factor_required, 2FA stays on', async () => {
    const { twoFactorDisableLockout, twoFactorLockout } = await lockouts();
    const disableFailure = vi.spyOn(twoFactorDisableLockout, 'recordFailure');
    const codeFailure = vi.spyOn(twoFactorLockout, 'recordFailure');

    const { status, data } = await call('DELETE', { password: 'correct-password' });

    expect(status).toBe(400);
    expect(data).toEqual({
      success: false,
      error: 'Two-factor code required',
      code: 'two_factor_required'
    });
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
    // Being told to ask for a code is not a failed attempt.
    expect(disableFailure).not.toHaveBeenCalled();
    expect(codeFailure).not.toHaveBeenCalled();
  });

  it('2FA on, wrong code: 400 two_factor_invalid, counted against the code lockout', async () => {
    const { twoFactorDisableLockout, twoFactorLockout } = await lockouts();
    const disableFailure = vi.spyOn(twoFactorDisableLockout, 'recordFailure');
    const codeFailure = vi.spyOn(twoFactorLockout, 'recordFailure');

    const { status, data } = await call('DELETE', {
      password: 'correct-password',
      code: wrongCode()
    });

    expect(status).toBe(400);
    expect(data.code).toBe('two_factor_invalid');
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
    expect(codeFailure).toHaveBeenCalledWith(USER_ID);
    expect(disableFailure).not.toHaveBeenCalled();
  });

  it('2FA on, code from the app: 2FA and its recovery codes are deleted together', async () => {
    const { status, data } = await call('DELETE', {
      password: 'correct-password',
      code: validCode()
    });

    expect(status).toBe(200);
    expect(data.success).toBe(true);
    expect(forUser).toHaveBeenCalledWith(USER_ID);
    // Both deletes inside one transaction, in this order, none outside it.
    expect(mockPrisma.transaction).toHaveBeenCalledTimes(1);
    expect(mockTx.twoFactorAuth.deleteMany).toHaveBeenCalledWith({ where: { user_id: USER_ID } });
    expect(mockTx.recoveryCode.deleteMany).toHaveBeenCalledWith({ where: { user_id: USER_ID } });
    expect(mockTx.twoFactorAuth.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
      mockTx.recoveryCode.deleteMany.mock.invocationCallOrder[0]
    );
    expect(mockPrisma.twoFactorAuth.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.recoveryCode.deleteMany).not.toHaveBeenCalled();
  });

  it('2FA on, recovery code: accepted and marked used', async () => {
    mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 1 });

    const { status } = await call('DELETE', { password: 'correct-password', code: 'abcde-fghij' });

    expect(status).toBe(200);
    expect(mockPrisma.recoveryCode.updateMany).toHaveBeenCalledWith({
      where: { user_id: USER_ID, code_hash: expect.any(String), is_used: false },
      data: { is_used: true, used_at: expect.any(Date) }
    });
    expect(mockPrisma.transaction).toHaveBeenCalled();
  });

  it('five wrong codes lock the code step, even for a right code', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const { data } = await call('DELETE', { password: 'correct-password', code: wrongCode() });
      expect(data.code).toBe('two_factor_invalid');
    }

    const { status, response } = await call('DELETE', {
      password: 'correct-password',
      code: validCode()
    });

    expect(status).toBe(429);
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
  });

  it('the code lockout is the one the 2FA step of login uses', async () => {
    const { twoFactorLockout } = await lockouts();
    for (let attempt = 0; attempt < 5; attempt++) {
      await call('DELETE', { password: 'correct-password', code: wrongCode() });
    }

    expect(twoFactorLockout.isLocked(USER_ID)).toBe(true);
  });

  it('five wrong passwords lock the operation', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      await call('DELETE', { password: 'wrong-password' });
    }

    const { status, response } = await call('DELETE', {
      password: 'correct-password',
      code: validCode()
    });

    expect(status).toBe(429);
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
  });

  it('a setup that was never confirmed is removed on the password alone', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(
      userWith({ is_enabled: false, secret_server: SECRET })
    );

    const { status } = await call('DELETE', { password: 'correct-password' });

    expect(status).toBe(200);
    expect(mockPrisma.transaction).toHaveBeenCalled();
  });

  it('an account without 2FA stays on the password alone', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(userWith(null));

    const { status } = await call('DELETE', { password: 'correct-password' });

    expect(status).toBe(200);
    expect(mockPrisma.recoveryCode.updateMany).not.toHaveBeenCalled();
  });

  it('a body that is not JSON asks for the password', async () => {
    const { DELETE } = await import('./+server');
    const request = new Request('http://localhost/api/auth/2fa', {
      method: 'DELETE',
      headers: { authorization: 'Bearer valid-token' }
    });

    const response = await (DELETE as unknown as (event: unknown) => Promise<Response>)({
      request
    });

    expect(response.status).toBe(400);
  });
});

describe('PUT /api/auth/2fa (reborn-notes)', () => {
  it('turning 2FA on removes recovery codes left from an earlier setup', async () => {
    mockPrisma.twoFactorAuth.findUnique.mockResolvedValue({
      user_id: USER_ID,
      is_enabled: false,
      secret_server: SECRET
    });

    const { status } = await call('PUT', { code: validCode(), secretEncrypted: '' });

    expect(status).toBe(200);
    expect(forUser).toHaveBeenCalledWith(USER_ID);
    // Enabled and cleaned up inside one transaction, in this order, none outside it.
    expect(mockPrisma.transaction).toHaveBeenCalledTimes(1);
    expect(mockTx.twoFactorAuth.update).toHaveBeenCalledWith({
      where: { user_id: USER_ID },
      data: { is_enabled: true, secret_encrypted: '' }
    });
    expect(mockTx.recoveryCode.deleteMany).toHaveBeenCalledWith({ where: { user_id: USER_ID } });
    expect(mockTx.twoFactorAuth.update.mock.invocationCallOrder[0]).toBeLessThan(
      mockTx.recoveryCode.deleteMany.mock.invocationCallOrder[0]
    );
    expect(mockPrisma.twoFactorAuth.update).not.toHaveBeenCalled();
    expect(mockPrisma.recoveryCode.deleteMany).not.toHaveBeenCalled();
  });

  it('a wrong setup code turns nothing on and deletes nothing', async () => {
    mockPrisma.twoFactorAuth.findUnique.mockResolvedValue({
      user_id: USER_ID,
      is_enabled: false,
      secret_server: SECRET
    });

    const { status } = await call('PUT', { code: wrongCode(), secretEncrypted: '' });

    expect(status).toBe(400);
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
  });

  it('a client that asks for it gets the first recovery codes with turning 2FA on', async () => {
    mockPrisma.twoFactorAuth.findUnique.mockResolvedValue({
      user_id: USER_ID,
      is_enabled: false,
      secret_server: SECRET
    });

    const { status, data } = await call('PUT', {
      code: validCode(),
      secretEncrypted: '',
      withRecoveryCodes: true
    });

    expect(status).toBe(200);
    expect(data.data.recoveryCodes).toHaveLength(8);
    for (const code of data.data.recoveryCodes) {
      expect(code).toMatch(/^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/);
    }
    // 2FA on, old codes out, new set in: one transaction, in this order.
    expect(mockPrisma.transaction).toHaveBeenCalledTimes(1);
    const order = [
      mockTx.twoFactorAuth.update,
      mockTx.recoveryCode.deleteMany,
      mockTx.recoveryCode.createMany
    ].map((spy) => spy.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // Only hashes are stored, and they are the hashes of the codes returned.
    expect(mockTx.recoveryCode.createMany).toHaveBeenCalledWith({
      data: data.data.recoveryCodes.map((code: string) => ({
        user_id: USER_ID,
        code_hash: hashRecoveryCode(code),
        is_used: false
      }))
    });
  });

  it('an older app version (no flag) gets no codes in the answer and none are made', async () => {
    mockPrisma.twoFactorAuth.findUnique.mockResolvedValue({
      user_id: USER_ID,
      is_enabled: false,
      secret_server: SECRET
    });

    const { status, data } = await call('PUT', { code: validCode(), secretEncrypted: '' });

    expect(status).toBe(200);
    expect(data).toEqual({ success: true });
    expect(mockTx.recoveryCode.createMany).not.toHaveBeenCalled();
  });

  it('2FA already on: asking again makes no new codes', async () => {
    mockPrisma.twoFactorAuth.findUnique.mockResolvedValue({
      user_id: USER_ID,
      is_enabled: true,
      secret_server: SECRET
    });

    const { status } = await call('PUT', {
      code: validCode(),
      secretEncrypted: '',
      withRecoveryCodes: true
    });

    expect(status).toBe(400);
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
  });

  it('codes being replaced by another request: 409', async () => {
    mockPrisma.twoFactorAuth.findUnique.mockResolvedValue({
      user_id: USER_ID,
      is_enabled: false,
      secret_server: SECRET
    });
    mockTx.$queryRaw.mockResolvedValue([{ locked: false }]);

    const { status } = await call('PUT', {
      code: validCode(),
      secretEncrypted: '',
      withRecoveryCodes: true
    });

    expect(status).toBe(409);
    expect(mockTx.recoveryCode.createMany).not.toHaveBeenCalled();
  });
});

describe('POST /api/auth/2fa (reborn-notes)', () => {
  it('starts a setup with a secret the authenticator app can use', async () => {
    mockPrisma.twoFactorAuth.findUnique.mockResolvedValue(null);
    mockPrisma.user.findUnique.mockResolvedValue({ username: 'anna' });
    mockPrisma.twoFactorAuth.upsert.mockResolvedValue({});

    const { status, data } = await call('POST', undefined);

    expect(status).toBe(200);
    expect(data.data.issuer).toBe('Reborn Apps');
    expect(data.data.username).toBe('anna');
    const parsed = OTPAuth.URI.parse(data.data.otpauthUri) as OTPAuth.TOTP;
    expect(parsed.secret.base32).toBe(data.data.secret);
    expect([parsed.label, parsed.algorithm, parsed.digits, parsed.period]).toEqual([
      'anna',
      'SHA1',
      6,
      30
    ]);
    // Stored, but not on until a code of the app confirms it.
    expect(mockPrisma.twoFactorAuth.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ secret_server: data.data.secret, is_enabled: false })
      })
    );
  });
});

describe('GET /api/auth/2fa (reborn-notes)', () => {
  it('2FA on: reports the recovery codes of the setup', async () => {
    mockPrisma.twoFactorAuth.findUnique.mockResolvedValue({
      user_id: USER_ID,
      is_enabled: true,
      created_at: new Date('2026-12-01T09:00:00Z')
    });
    mockPrisma.recoveryCode.findMany.mockResolvedValue([
      { is_used: false, created_at: new Date('2026-12-01T10:00:00Z'), used_at: null },
      {
        is_used: true,
        created_at: new Date('2026-12-01T10:00:00Z'),
        used_at: new Date('2026-12-20T08:00:00Z')
      }
    ]);

    const { status, data } = await call('GET', undefined);

    expect(status).toBe(200);
    expect(data.data).toEqual({
      isEnabled: true,
      createdAt: '2026-12-01T09:00:00.000Z',
      recoveryCodes: {
        total: 2,
        available: 1,
        generatedAt: '2026-12-01T10:00:00.000Z',
        lastUsedAt: '2026-12-20T08:00:00.000Z'
      }
    });
    // The answer carries counts and times, never a code or its hash.
    expect(mockPrisma.recoveryCode.findMany).toHaveBeenCalledWith({
      where: { user_id: USER_ID },
      select: { is_used: true, created_at: true, used_at: true }
    });
  });

  it.each([
    ['no setup', null],
    [
      'a setup that was never confirmed',
      { user_id: USER_ID, is_enabled: false, created_at: new Date() }
    ]
  ])('%s: off, and no recovery codes to show', async (_name, row) => {
    mockPrisma.twoFactorAuth.findUnique.mockResolvedValue(row);

    const { data } = await call('GET', undefined);

    expect(data.data.isEnabled).toBe(false);
    expect(data.data.recoveryCodes).toBeNull();
    // Codes left by an account without 2FA are not even read.
    expect(mockPrisma.recoveryCode.findMany).not.toHaveBeenCalled();
  });
});
