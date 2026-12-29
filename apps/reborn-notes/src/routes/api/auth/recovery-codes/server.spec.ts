import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as OTPAuth from 'otpauth';
import { hashRecoveryCode } from '@reborn/auth/server';

/**
 * New recovery codes are returned in plain text, and each is a second factor.
 * With 2FA on a new set needs a second factor, or whoever holds the session
 * could mint one and use it to turn 2FA off or delete the account. The one
 * exception is the first set in the minutes after 2FA was turned on, which
 * older app versions ask for here (the current ones get it from
 * `PUT /api/auth/2fa`).
 *
 * The check itself (`requireSecondFactor`) and the lockout are the real ones:
 * codes here are real TOTP codes of a test secret.
 */

// ── Mocks ────────────────────────────────────────────────────────

// What `db.transaction(fn)` hands to `fn`. Its own spies, so a statement inside
// the transaction can be told from one made outside it.
const mockTx = {
  // The advisory lock of `replaceRecoveryCodes`: one replacement at a time.
  $queryRaw: vi.fn(),
  recoveryCode: { deleteMany: vi.fn(), createMany: vi.fn() }
};

// The client scoped to the account (`forUser(userId)`).
const mockPrisma = {
  twoFactorAuth: { findUnique: vi.fn() },
  recoveryCode: {
    findMany: vi.fn(),
    count: vi.fn(),
    updateMany: vi.fn(),
    deleteMany: vi.fn(),
    createMany: vi.fn()
  },
  transaction: vi.fn(async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx))
};

const forUser = vi.fn(() => mockPrisma);

vi.mock('@reborn/database', () => ({ forUser }));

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
const CODE_SHAPE = /^[A-HJKMNP-Z2-9]{5}-[A-HJKMNP-Z2-9]{5}$/;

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

/**
 * The account: 2FA on or off, how many recovery codes it has and how long ago
 * 2FA was turned on (the last write to its row; a day ago unless said).
 */
function account(state: {
  twoFactor: 'on' | 'pending' | 'none';
  codes: number;
  enabledMinutesAgo?: number;
}) {
  mockPrisma.twoFactorAuth.findUnique.mockResolvedValue(
    state.twoFactor === 'none'
      ? null
      : {
          user_id: USER_ID,
          is_enabled: state.twoFactor === 'on',
          secret_server: SECRET,
          updated_at: new Date(Date.now() - (state.enabledMinutesAgo ?? 24 * 60) * 60_000)
        }
  );
  mockPrisma.recoveryCode.count.mockResolvedValue(state.codes);
  mockPrisma.recoveryCode.findMany.mockResolvedValue(
    Array.from({ length: state.codes }, (_, i) => ({
      id: `code-${i}`,
      is_used: i === 0,
      created_at: new Date('2026-12-01T00:00:00Z')
    }))
  );
}

async function twoFactorLockout() {
  return (await import('$lib/server/rate-limit')).twoFactorLockout;
}

async function call(method: 'GET' | 'POST', body?: unknown, authorization = 'Bearer valid-token') {
  const handlers = await import('./+server');
  const request = new Request('http://localhost/api/auth/recovery-codes', {
    method,
    headers:
      body === undefined ? { authorization } : { 'Content-Type': 'application/json', authorization },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const response = await (handlers[method] as unknown as (event: unknown) => Promise<Response>)({
    request
  });
  return { response, status: response.status, data: await response.json() };
}

/** The rows the last POST stored. */
function storedRows(): { user_id: string; code_hash: string; is_used: boolean }[] {
  return mockTx.recoveryCode.createMany.mock.calls[0][0].data;
}

// ── Setup ────────────────────────────────────────────────────────

beforeEach(async () => {
  vi.clearAllMocks();
  // A fixed clock, ten seconds into a 30 s period: a code cannot cross a
  // period boundary between being generated and being checked.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-25T12:00:10Z'));

  account({ twoFactor: 'on', codes: 8 });
  mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 0 });
  mockTx.$queryRaw.mockResolvedValue([{ locked: true }]);
  mockTx.recoveryCode.deleteMany.mockResolvedValue({ count: 8 });
  mockTx.recoveryCode.createMany.mockResolvedValue({ count: 8 });

  (await twoFactorLockout()).reset(USER_ID);
});

afterEach(() => {
  vi.useRealTimers();
});

// ── Tests ────────────────────────────────────────────────────────

describe('GET /api/auth/recovery-codes (reborn-notes)', () => {
  it('rejects a request without a valid token', async () => {
    const { status } = await call('GET', undefined, 'Bearer nope');

    expect(status).toBe(401);
  });

  it('counts the codes and says that new ones need a second factor', async () => {
    const { status, data } = await call('GET');

    expect(status).toBe(200);
    expect(data.data).toMatchObject({
      hasCodesGenerated: true,
      totalCount: 8,
      usedCount: 1,
      availableCount: 7,
      secondFactorRequired: true
    });
  });

  it.each([
    { twoFactor: 'on', codes: 0, enabledMinutesAgo: 1 },
    { twoFactor: 'none', codes: 8 },
    { twoFactor: 'pending', codes: 8 },
    { twoFactor: 'none', codes: 0 }
  ] as const)('2FA $twoFactor with $codes codes: no second factor needed', async (state) => {
    account(state);

    const { data } = await call('GET');

    expect(data.data.secondFactorRequired).toBe(false);
  });

  it('2FA on for a while and no codes: new ones need a second factor', async () => {
    account({ twoFactor: 'on', codes: 0, enabledMinutesAgo: 11 });

    const { data } = await call('GET');

    expect(data.data.secondFactorRequired).toBe(true);
  });
});

describe('POST /api/auth/recovery-codes (reborn-notes)', () => {
  it('rejects a request without a valid token', async () => {
    const { status } = await call('POST', undefined, 'Bearer nope');

    expect(status).toBe(401);
    expect(forUser).not.toHaveBeenCalled();
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
  });

  it('2FA on with codes, no body (how older app versions ask): 400 two_factor_required', async () => {
    const lockout = await twoFactorLockout();
    const codeFailure = vi.spyOn(lockout, 'recordFailure');

    const { status, data } = await call('POST');

    expect(status).toBe(400);
    expect(data).toEqual({
      success: false,
      error: 'Two-factor code required',
      code: 'two_factor_required'
    });
    // The codes that guard the account stay as they are, and nothing is counted.
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
    expect(mockTx.recoveryCode.createMany).not.toHaveBeenCalled();
    expect(codeFailure).not.toHaveBeenCalled();
  });

  it('2FA on with codes, wrong code: 400 two_factor_invalid, counted, codes untouched', async () => {
    const lockout = await twoFactorLockout();
    const codeFailure = vi.spyOn(lockout, 'recordFailure');

    const { status, data } = await call('POST', { code: wrongCode() });

    expect(status).toBe(400);
    expect(data.code).toBe('two_factor_invalid');
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
    expect(codeFailure).toHaveBeenCalledWith(USER_ID);
  });

  it('2FA on with codes, code from the app: the old set is replaced in one step', async () => {
    const { status, data } = await call('POST', { code: validCode() });

    expect(status).toBe(200);
    expect(data.data.count).toBe(8);
    expect(data.data.codes).toHaveLength(8);
    for (const code of data.data.codes) expect(code).toMatch(CODE_SHAPE);
    expect(new Set(data.data.codes).size).toBe(8);

    expect(forUser).toHaveBeenCalledWith(USER_ID);
    // Old set out, new set in: inside one transaction, in this order, none outside it.
    expect(mockPrisma.transaction).toHaveBeenCalledTimes(1);
    expect(mockTx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      mockTx.recoveryCode.deleteMany.mock.invocationCallOrder[0]
    );
    expect(mockTx.recoveryCode.deleteMany).toHaveBeenCalledWith({ where: { user_id: USER_ID } });
    expect(mockTx.recoveryCode.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
      mockTx.recoveryCode.createMany.mock.invocationCallOrder[0]
    );
    expect(mockPrisma.recoveryCode.deleteMany).not.toHaveBeenCalled();
    expect(mockPrisma.recoveryCode.createMany).not.toHaveBeenCalled();
    // Only hashes are stored, and they are the hashes of the codes returned.
    expect(storedRows()).toEqual(
      data.data.codes.map((code: string) => ({
        user_id: USER_ID,
        code_hash: hashRecoveryCode(code),
        is_used: false
      }))
    );
    expect(JSON.stringify(storedRows())).not.toContain(data.data.codes[0]);
  });

  it('2FA on with codes, one of the current recovery codes: accepted', async () => {
    mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 1 });

    const { status } = await call('POST', { code: 'ABCDE-FGHIJ' });

    expect(status).toBe(200);
    expect(mockPrisma.recoveryCode.updateMany).toHaveBeenCalledWith({
      where: { user_id: USER_ID, code_hash: hashRecoveryCode('ABCDE-FGHIJ'), is_used: false },
      data: { is_used: true, used_at: expect.any(Date) }
    });
    expect(mockPrisma.transaction).toHaveBeenCalled();
  });

  it('five wrong codes lock the code step, even for a right code', async () => {
    for (let attempt = 0; attempt < 5; attempt++) {
      await call('POST', { code: wrongCode() });
    }

    const { status, response } = await call('POST', { code: validCode() });

    expect(status).toBe(429);
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
  });

  it('2FA just turned on, no codes yet: the first set of an older app needs no code', async () => {
    account({ twoFactor: 'on', codes: 0, enabledMinutesAgo: 9 });

    const { status, data } = await call('POST');

    expect(status).toBe(200);
    expect(data.data.codes).toHaveLength(8);
    expect(mockPrisma.recoveryCode.updateMany).not.toHaveBeenCalled();
  });

  it('2FA on for a while, no codes: the session alone no longer mints a set', async () => {
    account({ twoFactor: 'on', codes: 0, enabledMinutesAgo: 11 });

    const { status, data } = await call('POST');

    expect(status).toBe(400);
    expect(data.code).toBe('two_factor_required');
    expect(mockPrisma.transaction).not.toHaveBeenCalled();
  });

  it('2FA on for a while, no codes, code from the app: a set is made', async () => {
    account({ twoFactor: 'on', codes: 0, enabledMinutesAgo: 11 });

    const { status, data } = await call('POST', { code: validCode() });

    expect(status).toBe(200);
    expect(data.data.codes).toHaveLength(8);
  });

  it('another replacement in flight: 409, nothing deleted or stored', async () => {
    mockTx.$queryRaw.mockResolvedValue([{ locked: false }]);

    const { status, data } = await call('POST', { code: validCode() });

    expect(status).toBe(409);
    expect(data.success).toBe(false);
    expect(mockTx.recoveryCode.deleteMany).not.toHaveBeenCalled();
    expect(mockTx.recoveryCode.createMany).not.toHaveBeenCalled();
  });

  it.each([
    { twoFactor: 'none', codes: 8 },
    { twoFactor: 'pending', codes: 8 },
    { twoFactor: 'none', codes: 0 }
  ] as const)('2FA $twoFactor with $codes codes: no code needed', async (state) => {
    account(state);

    const { status, data } = await call('POST');

    expect(status).toBe(200);
    expect(data.data.codes).toHaveLength(8);
  });
});

describe('DELETE /api/auth/recovery-codes (reborn-notes)', () => {
  it('is gone: no page called it, and it removed the codes on the session alone', async () => {
    const handlers: Record<string, unknown> = await import('./+server');

    expect(handlers.DELETE).toBeUndefined();
  });
});
