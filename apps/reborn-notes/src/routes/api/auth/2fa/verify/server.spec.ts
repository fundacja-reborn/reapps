import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import * as OTPAuth from 'otpauth';

// ── Mocks ────────────────────────────────────────────────────────

const mockPrisma = {
	user: { findUnique: vi.fn(), update: vi.fn() },
	recoveryCode: { updateMany: vi.fn(), count: vi.fn() },
	refreshToken: { create: vi.fn(), updateMany: vi.fn() },
	userSession: { create: vi.fn() }
};

// The scope functions of @reborn/database. The route reads and writes as the
// account the challenge token names (`forUser`); `endDeviceSession` is handed
// all three.
const mockScopes = {
	forUser: vi.fn<(userId: string) => typeof mockPrisma>(() => mockPrisma),
	forLogin: vi.fn(() => mockPrisma),
	forRefreshToken: vi.fn(() => mockPrisma)
};

vi.mock('@reborn/database', () => mockScopes);

const mockLockout = {
	isLocked: vi.fn().mockReturnValue(false),
	recordFailure: vi.fn(),
	reset: vi.fn(),
	retryAfter: vi.fn().mockReturnValue(0)
};

vi.mock('$lib/server/rate-limit', () => ({ twoFactorLockout: mockLockout }));

const mockChallenge = {
	verifySingleUseToken: vi.fn(),
	consumeSingleUseToken: vi.fn()
};

// Device sessions (audit 015 N2): the route starts a new session and ends the
// one this device still holds - both from @reborn/auth, spied on here. The
// second factor check (`verifySecondFactor`) is the real one.
const mockSessions = {
	start: vi.fn(),
	end: vi.fn()
};

vi.mock('@reborn/auth/server', async (importOriginal) => ({
	...(await importOriginal<typeof import('@reborn/auth/server')>()),
	startDeviceSession: (...args: unknown[]) => mockSessions.start(...args),
	endDeviceSession: (...args: unknown[]) => mockSessions.end(...args),
	NATIVE_SESSION_HEADER: 'x-reborn-session-id',
	generateTokens: vi.fn().mockResolvedValue({
		accessToken: 'mock-access',
		refreshToken: 'mock-refresh'
	}),
	REFRESH_TOKEN_TTL_SECONDS: 60 * 60 * 24 * 30,
	refreshTokenExpiryDate: () => new Date(Date.now() + 60 * 60 * 24 * 30 * 1000),
	TWO_FACTOR_CHALLENGE_PURPOSE: '2fa_challenge',
	verifySingleUseToken: mockChallenge.verifySingleUseToken,
	consumeSingleUseToken: mockChallenge.consumeSingleUseToken,
	isNativeClient: (request: Request) => request.headers.get('x-reborn-client') === 'native'
}));

vi.mock('@reborn/utils', async (importOriginal) => ({
	...(await importOriginal<typeof import('@reborn/utils')>()),
	createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

vi.mock('uuid', () => ({ v4: () => 'mock-uuid' }));

// ── Helpers ──────────────────────────────────────────────────────

const MOCK_USER_ID = '550e8400-e29b-41d4-a716-446655440000';
/** Opaque challenge token from /login (audit 012 S4) - verified via the mocked verifySingleUseToken. */
const CHALLENGE = 'mock-challenge-token';
const CHALLENGE_JTI = 'mock-jti';
const SECRET = 'JBSWY3DPEHPK3PXP';

function totp() {
	return new OTPAuth.TOTP({
		algorithm: 'SHA1',
		digits: 6,
		period: 30,
		secret: OTPAuth.Secret.fromBase32(SECRET)
	});
}

/** The code the authenticator app shows now. */
function validTotp(): string {
	return totp().generate();
}

/** Six digits that are none of the codes accepted now. */
function wrongTotp(): string {
	const now = Date.now();
	const accepted = new Set(
		[-1, 0, 1].map((step) => totp().generate({ timestamp: now + step * 30_000 }))
	);
	let candidate = 0;
	while (accepted.has(String(candidate).padStart(6, '0'))) candidate++;
	return String(candidate).padStart(6, '0');
}

const mockUser = {
	id: MOCK_USER_ID,
	username: 'testuser',
	master_key_encrypted: 'enc-mk',
	master_key_salt: 'mk-salt',
	created_at: new Date('2025-01-01'),
	updated_at: new Date('2025-01-01'),
	twoFactorAuth: {
		is_enabled: true,
		secret_server: SECRET
	}
};

/** SHA256 of normalized code (strip dashes, uppercase) - same as production hashCode */
function expectedHash(code: string): string {
	const normalized = code.replace(/-/g, '').toUpperCase();
	return createHash('sha256').update(normalized).digest('hex');
}

function createMockEvent(
	body: unknown,
	extraHeaders?: Record<string, string>,
	initialCookies: Record<string, string> = {}
) {
	const cookieStore = new Map<string, string>(Object.entries(initialCookies));
	return {
		request: new Request('http://localhost/api/auth/2fa/verify', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...extraHeaders },
			body: JSON.stringify(body)
		}),
		cookies: {
			set: vi.fn((name: string, value: string) => cookieStore.set(name, value)),
			get: vi.fn((name: string) => cookieStore.get(name)),
			delete: vi.fn()
		}
	};
}

async function callEndpoint(
	body: unknown,
	extraHeaders?: Record<string, string>,
	initialCookies?: Record<string, string>
) {
	const { POST } = await import('./+server');
	const event = createMockEvent(body, extraHeaders, initialCookies);
	const response = await (POST as unknown as (event: unknown) => Promise<Response>)(event);
	const data = await response.json();
	return { response, data, status: response.status, event };
}

// ── Setup ────────────────────────────────────────────────────────

beforeEach(() => {
	vi.clearAllMocks();
	// A fixed clock, ten seconds into a 30 s period: a code cannot cross a
	// period boundary between being generated and being checked.
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-12-25T12:00:10Z'));

	mockPrisma.user.findUnique.mockResolvedValue(mockUser);
	mockPrisma.user.update.mockResolvedValue(mockUser);
	// No recovery code matches unless a test says so.
	mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 0 });
	mockPrisma.refreshToken.create.mockResolvedValue({});
	mockPrisma.refreshToken.updateMany.mockResolvedValue({});
	mockPrisma.userSession.create.mockResolvedValue({ id: 'session-1' });
	mockSessions.start.mockResolvedValue('session-new');
	mockSessions.end.mockResolvedValue(null);

	mockLockout.isLocked.mockReturnValue(false);
	mockLockout.retryAfter.mockReturnValue(0);

	// Default: valid, unconsumed challenge token resolving to MOCK_USER_ID
	mockChallenge.verifySingleUseToken.mockResolvedValue({
		userId: MOCK_USER_ID,
		jti: CHALLENGE_JTI,
		expiresAt: Math.floor(Date.now() / 1000) + 300
	});
});

afterEach(() => {
	vi.useRealTimers();
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/auth/2fa/verify (reborn-notes)', () => {
	// (a) Recovery code ABCDE-FGHIJ → 200, marked used by one conditional update
	it('should accept valid recovery code with dash (ABCDE-FGHIJ)', async () => {
		const code = 'ABCDE-FGHIJ';
		const hash = expectedHash(code);
		mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 1 });

		const { status, data } = await callEndpoint({ challengeToken: CHALLENGE, code });

		expect(status).toBe(200);
		expect(data.success).toBe(true);

		// Looked up by the normalized hash and marked used in the same statement,
		// so two requests racing with one code cannot both pass.
		expect(mockPrisma.recoveryCode.updateMany).toHaveBeenCalledWith({
			where: {
				user_id: MOCK_USER_ID,
				code_hash: hash,
				is_used: false
			},
			data: { is_used: true, used_at: expect.any(Date) }
		});

		expect(mockLockout.reset).toHaveBeenCalledWith(MOCK_USER_ID);
	});

	// (b) Lowercase abcde-fghij → 200, same hash (case-insensitivity)
	it('should accept lowercase recovery code (case-insensitive normalization)', async () => {
		const uppercaseHash = expectedHash('ABCDE-FGHIJ');
		const lowercaseHash = expectedHash('abcde-fghij');

		// Core N4 fix: both produce the same hash
		expect(lowercaseHash).toBe(uppercaseHash);

		mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 1 });

		const { status, data } = await callEndpoint({
			challengeToken: CHALLENGE,
			code: 'abcde-fghij'
		});

		expect(status).toBe(200);
		expect(data.success).toBe(true);
		expect(mockPrisma.recoveryCode.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: {
					user_id: MOCK_USER_ID,
					code_hash: uppercaseHash,
					is_used: false
				}
			})
		);
	});

	// (c) Without dash ABCDEFGHIJ → 200, treated as recovery code
	it('should accept recovery code without dash (10 chars detected as recovery)', async () => {
		const code = 'ABCDEFGHIJ';
		mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 1 });

		const { status, data } = await callEndpoint({ challengeToken: CHALLENGE, code });

		expect(status).toBe(200);
		expect(data.success).toBe(true);
		expect(mockPrisma.recoveryCode.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({
				where: expect.objectContaining({ code_hash: expectedHash('ABCDE-FGHIJ') })
			})
		);
	});

	// (d) Invalid recovery code (not in DB) → 400, recordFailure called
	it('should reject invalid recovery code not found in DB', async () => {
		const { status, data } = await callEndpoint({
			challengeToken: CHALLENGE,
			code: 'XXXXX-YYYYY'
		});

		expect(status).toBe(400);
		expect(data.success).toBe(false);
		expect(data.error).toBe('Invalid verification code');
		expect(mockLockout.recordFailure).toHaveBeenCalledWith(MOCK_USER_ID);
	});

	// (e) Already used code → 400: the update matches only unused codes
	it('should reject already-used recovery code', async () => {
		const { status, data } = await callEndpoint({
			challengeToken: CHALLENGE,
			code: 'USED1-CODE2'
		});

		expect(status).toBe(400);
		expect(data.success).toBe(false);
		expect(mockPrisma.recoveryCode.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: expect.objectContaining({ is_used: false }) })
		);
	});

	// (f) Empty code → 400
	it('should reject empty code', async () => {
		const { status, data } = await callEndpoint({ challengeToken: CHALLENGE, code: '' });

		expect(status).toBe(400);
		expect(data.error).toBe('Invalid verification code');
	});

	// (g) Code > 20 characters → 400
	it('should reject code exceeding 20 characters', async () => {
		const { status, data } = await callEndpoint({
			challengeToken: CHALLENGE,
			code: 'A'.repeat(21)
		});

		expect(status).toBe(400);
		expect(data.error).toBe('Invalid verification code');
	});

	// (h) Missing challenge token → 400 (audit 012 S4: raw userId no longer accepted)
	it('should reject request without challengeToken', async () => {
		const { status, data } = await callEndpoint({ code: validTotp() });

		expect(status).toBe(400);
		expect(data.error).toBe('Missing challenge token');
	});

	// (h2) Legacy body shape {userId, code} → 400 (contract hardening regression guard)
	it('should reject legacy userId-based request', async () => {
		const { status, data } = await callEndpoint({ userId: MOCK_USER_ID, code: validTotp() });

		expect(status).toBe(400);
		expect(data.error).toBe('Missing challenge token');
		expect(mockScopes.forUser).not.toHaveBeenCalled();
		expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
	});

	// (h3) Invalid / expired / consumed challenge → 401, no code evaluation
	it('should reject invalid or expired challenge token with 401', async () => {
		mockChallenge.verifySingleUseToken.mockResolvedValue(null);

		const { status, data } = await callEndpoint({ challengeToken: CHALLENGE, code: validTotp() });

		expect(status).toBe(401);
		expect(data.error).toBe('Invalid or expired challenge');
		expect(mockScopes.forUser).not.toHaveBeenCalled();
		expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
		expect(mockChallenge.consumeSingleUseToken).not.toHaveBeenCalled();
	});

	// (i) Locked user (rate limit) → 429
	it('should return 429 when user is locked out', async () => {
		mockLockout.isLocked.mockReturnValue(true);
		mockLockout.retryAfter.mockReturnValue(600);

		const { status, data, response } = await callEndpoint({
			challengeToken: CHALLENGE,
			code: validTotp()
		});

		expect(status).toBe(429);
		expect(data.success).toBe(false);
		expect(response.headers.get('Retry-After')).toBe('600');
	});

	// (j) TOTP 6-digit code → 200 (sanity, no regression)
	it('should accept valid 6-digit TOTP code', async () => {
		const { status, data } = await callEndpoint({ challengeToken: CHALLENGE, code: validTotp() });

		expect(status).toBe(200);
		expect(data.success).toBe(true);
		expect(data.data.access_token).toBe('mock-access');
		// Web client: refresh_token goes out ONLY as the httpOnly cookie, never in
		// the JSON body (byte-identical to before the native path was added).
		expect(data.data.refresh_token).toBeUndefined();
		expect(mockLockout.reset).toHaveBeenCalledWith(MOCK_USER_ID);
		// Challenge consumed exactly once, on success (single-use)
		expect(mockChallenge.consumeSingleUseToken).toHaveBeenCalledWith(
			CHALLENGE_JTI,
			expect.any(Number)
		);
	});

	// (j2) Failed TOTP keeps the challenge unconsumed (typo must not burn it)
	it('should NOT consume the challenge on a failed TOTP attempt', async () => {
		const { status } = await callEndpoint({ challengeToken: CHALLENGE, code: wrongTotp() });

		expect(status).toBe(400);
		expect(mockChallenge.consumeSingleUseToken).not.toHaveBeenCalled();
		expect(mockLockout.recordFailure).toHaveBeenCalledWith(MOCK_USER_ID);
	});

	// (m) Native client (x-reborn-client: native) → refresh_token ALSO in body so
	//     the native shell can persist it in secure storage. The httpOnly cookie is
	//     still set too; native simply ignores it.
	it('returns refresh_token in the body for the native client', async () => {
		const { status, data } = await callEndpoint(
			{ challengeToken: CHALLENGE, code: validTotp() },
			{ 'x-reborn-client': 'native' }
		);

		expect(status).toBe(200);
		expect(data.success).toBe(true);
		expect(data.data.access_token).toBe('mock-access');
		expect(data.data.refresh_token).toBe('mock-refresh');
	});

	// (k) challengeToken > 2048 characters → 400 (bound the JWT-shaped input)
	it('should reject challengeToken exceeding 2048 characters', async () => {
		const { status, data } = await callEndpoint({
			challengeToken: 'x'.repeat(2049),
			code: validTotp()
		});

		expect(status).toBe(400);
		expect(data.error).toBe('Missing challenge token');
	});

	// (l) Five digits are neither a TOTP code nor a recovery code → 400, counted
	it('should reject TOTP code that is not exactly 6 digits', async () => {
		const { status, data } = await callEndpoint({ challengeToken: CHALLENGE, code: '12345' });

		expect(status).toBe(400);
		expect(data.error).toBe('Invalid verification code');
		expect(mockLockout.recordFailure).toHaveBeenCalledWith(MOCK_USER_ID);
	});
});

describe(`POST /api/auth/2fa/verify - device session (reborn-notes)`, () => {
	it('starts a session for the new token and names it in the cookie', async () => {
		const { status, event } = await callEndpoint({ challengeToken: CHALLENGE, code: validTotp() });

		expect(status).toBe(200);
		expect(mockScopes.forUser).toHaveBeenCalledWith(MOCK_USER_ID);
		expect(mockScopes.forUser.mock.calls.every(([userId]) => userId === MOCK_USER_ID)).toBe(true);
		expect(mockSessions.start).toHaveBeenCalledWith(mockPrisma, MOCK_USER_ID, 'mock-refresh');
		expect(event.cookies.set).toHaveBeenCalledWith(
			'session_id',
			'session-new',
			expect.objectContaining({ httpOnly: true, path: '/' })
		);
	});

	it('web: replaces the session named by the cookies it held before this login', async () => {
		const { status } = await callEndpoint({ challengeToken: CHALLENGE, code: validTotp() }, undefined, {
			refresh_token: 'old-refresh',
			session_id: 'old-session'
		});

		expect(status).toBe(200);
		// Read before the new cookies overwrite them, scoped to the signed-in user.
		expect(mockSessions.end).toHaveBeenCalledWith(mockScopes, MOCK_USER_ID, {
			refreshToken: 'old-refresh',
			sessionId: 'old-session'
		});
	});

	it('native: replaces the session named by the header and returns the new one', async () => {
		const { status, data } = await callEndpoint(
			{ challengeToken: CHALLENGE, code: validTotp() },
			{ 'x-reborn-client': 'native', 'x-reborn-session-id': 'old-native-session' }
		);

		expect(status).toBe(200);
		expect(mockSessions.end).toHaveBeenCalledWith(expect.anything(), MOCK_USER_ID, {
			refreshToken: undefined,
			sessionId: 'old-native-session'
		});
		expect(data.data.session_id).toBe('session-new');
	});

	it('does not end any session before the second factor is verified', async () => {
		await callEndpoint({ challengeToken: CHALLENGE, code: wrongTotp() }, undefined, {
			refresh_token: 'old-refresh'
		});

		expect(mockSessions.end).not.toHaveBeenCalled();
	});

	it('still signs in when ending the previous session fails', async () => {
		mockSessions.end.mockRejectedValue(new Error('db hiccup'));

		const { status, data } = await callEndpoint({ challengeToken: CHALLENGE, code: validTotp() });

		expect(status).toBe(200);
		expect(data.success).toBe(true);
	});
});

describe('POST /api/auth/2fa/verify - which factor signed in (reborn-notes)', () => {
	it('authenticator code: says so and counts no recovery codes', async () => {
		const { data } = await callEndpoint({ challengeToken: CHALLENGE, code: validTotp() });

		expect(data.data.secondFactorMethod).toBe('totp');
		expect(data.data).not.toHaveProperty('recoveryCodesRemaining');
		expect(mockPrisma.recoveryCode.count).not.toHaveBeenCalled();
	});

	it('recovery code: says so and how many unused codes are left', async () => {
		mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 1 });
		mockPrisma.recoveryCode.count.mockResolvedValue(6);

		const { status, data } = await callEndpoint({ challengeToken: CHALLENGE, code: 'ABCDE-FGHIJ' });

		expect(status).toBe(200);
		expect(data.data.secondFactorMethod).toBe('recovery_code');
		expect(data.data.recoveryCodesRemaining).toBe(6);
		expect(mockPrisma.recoveryCode.count).toHaveBeenCalledWith({
			where: { user_id: MOCK_USER_ID, is_used: false }
		});
		// Counted after the code was marked used, so the code just spent is not in it.
		expect(mockPrisma.recoveryCode.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
			mockPrisma.recoveryCode.count.mock.invocationCallOrder[0]
		);
	});

	it('recovery code, count fails: the sign-in still succeeds, without the number', async () => {
		mockPrisma.recoveryCode.updateMany.mockResolvedValue({ count: 1 });
		mockPrisma.recoveryCode.count.mockRejectedValue(new Error('db down'));

		const { status, data } = await callEndpoint({ challengeToken: CHALLENGE, code: 'ABCDE-FGHIJ' });

		expect(status).toBe(200);
		expect(data.data.access_token).toBe('mock-access');
		expect(data.data.secondFactorMethod).toBe('recovery_code');
		expect(data.data).not.toHaveProperty('recoveryCodesRemaining');
	});
});
