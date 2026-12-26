// @vitest-environment node
// (A server route: JWT signing with jose needs Node's own Uint8Array, not jsdom's.)
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ────────────────────────────────────────────────────────
//
// Same approach as ../refresh/server.spec.ts: `handleRefreshToken` runs for
// real, we stub `@reborn/database` so `refreshToken.findUnique` is a `vi.fn()`.
// findUnique -> null makes the handler short-circuit to a failure (401), so no
// JWT signing path needs mocking. We assert on WHAT reached findUnique to prove
// the token is read from the BODY (never a cookie).

const mockPrisma = {
	user: { findUnique: vi.fn() },
	refreshToken: {
		findUnique: vi.fn(),
		create: vi.fn(),
		updateMany: vi.fn(),
		deleteMany: vi.fn()
	},
	userSession: {
		create: vi.fn(),
		updateMany: vi.fn()
	}
};

// The scope functions of @reborn/database, each handing out the same stubs:
// the specs assert on which context `handleRefreshToken` asked for.
const mockScopes = {
	forUser: vi.fn<(userId: string) => typeof mockPrisma>(() => mockPrisma),
	forLogin: vi.fn(() => mockPrisma),
	forRefreshToken: vi.fn(() => mockPrisma)
};

vi.mock('@reborn/database', () => mockScopes);

vi.mock('@reborn/utils', () => ({
	createLogger: () => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() })
}));

// ── Helpers ──────────────────────────────────────────────────────

function createMockEvent(init: { body?: string; cookie?: string }) {
	const headers: Record<string, string> = { 'Content-Type': 'application/json' };
	if (init.cookie) headers['Cookie'] = init.cookie;
	return {
		request: new Request('http://localhost/api/auth/refresh-native', {
			method: 'POST',
			headers,
			body: init.body
		})
	};
}

async function callRefreshNative(init: { body?: string; cookie?: string }) {
	const { POST } = await import('./+server');
	const event = createMockEvent(init);
	const response = await (POST as unknown as (event: unknown) => Promise<Response>)(event);
	const data = await response.json();
	return { response, data, status: response.status };
}

// ── Setup ────────────────────────────────────────────────────────

beforeEach(() => {
	vi.clearAllMocks();
	// findUnique -> null: handler short-circuits to a refresh failure (401).
	mockPrisma.refreshToken.findUnique.mockResolvedValue(null);
});

// ── Tests ────────────────────────────────────────────────────────

describe('POST /api/auth/refresh-native (reborn-task)', () => {
	it('reads the refresh token from the request BODY and looks it up', async () => {
		const value = 'native-refresh-token-abc';
		const { status } = await callRefreshNative({ body: JSON.stringify({ refresh_token: value }) });

		expect(mockPrisma.refreshToken.findUnique).toHaveBeenCalledTimes(1);
		expect(mockPrisma.refreshToken.findUnique).toHaveBeenCalledWith(
			expect.objectContaining({ where: { token: value } })
		);
		// The body token is all the request presented: the lookup runs in the
		// context of that token, and an unknown token names no account.
		expect(mockScopes.forRefreshToken).toHaveBeenCalledWith(value);
		expect(mockScopes.forUser).not.toHaveBeenCalled();
		expect(mockScopes.forLogin).not.toHaveBeenCalled();
		expect(status).toBe(401); // findUnique -> null -> 401, expected
	});

	it('returns 401 and does not hit the DB when the body has no token', async () => {
		const { status, data } = await callRefreshNative({ body: JSON.stringify({}) });

		expect(status).toBe(401);
		expect(data.success).toBe(false);
		expect(mockScopes.forRefreshToken).not.toHaveBeenCalled();
		expect(mockPrisma.refreshToken.findUnique).not.toHaveBeenCalled();
	});

	it('returns 400 on an invalid (non-JSON) body', async () => {
		const { status, data } = await callRefreshNative({ body: 'not-json' });

		expect(status).toBe(400);
		expect(data.success).toBe(false);
		expect(mockPrisma.refreshToken.findUnique).not.toHaveBeenCalled();
	});

	it('ignores a refresh_token COOKIE - body-only contract (web XSS cannot abuse it)', async () => {
		// A cookie token must NOT be honored here: the endpoint only reads the body.
		const { status } = await callRefreshNative({
			body: JSON.stringify({}),
			cookie: 'refresh_token=cookie-token-should-be-ignored'
		});

		expect(status).toBe(401);
		expect(mockScopes.forRefreshToken).not.toHaveBeenCalled();
		expect(mockPrisma.refreshToken.findUnique).not.toHaveBeenCalled();
	});
});

/**
 * The shell cannot read the `session_id` cookie, so the session of the returned
 * token comes back in the body. Without it a session attached at this refresh
 * (a token that had none) showed in Settings -> Sessions as an unknown device
 * among the others, never as "This session".
 */
describe('POST /api/auth/refresh-native - device session', () => {
	const now = new Date();
	function storedToken(sessionId: string | null) {
		return {
			id: 'row-1',
			token: 'native-refresh',
			user_id: 'user-1',
			family_id: 'family-1',
			is_revoked: false,
			expires_at: new Date(now.getTime() + 60_000),
			created_at: new Date(now.getTime() - 60_000),
			session_id: sessionId
		};
	}

	beforeEach(() => {
		// The account row is read on its own, as the account the token names.
		mockPrisma.user.findUnique.mockResolvedValue({
			id: 'user-1',
			username: 'alice',
			master_key_encrypted: 'mk',
			master_key_salt: 'salt',
			created_at: now,
			updated_at: now
		});
		mockPrisma.userSession.updateMany.mockResolvedValue({ count: 1 });
		mockPrisma.refreshToken.create.mockResolvedValue({});
		mockPrisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
		mockPrisma.refreshToken.deleteMany.mockResolvedValue({ count: 0 });
	});

	it('returns the session of the token it rotated', async () => {
		mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken('session-1'));

		const { status, data } = await callRefreshNative({
			body: JSON.stringify({ refresh_token: 'native-refresh' })
		});

		expect(status).toBe(200);
		expect(mockScopes.forRefreshToken).toHaveBeenCalledWith('native-refresh');
		expect(mockScopes.forUser).toHaveBeenCalledWith('user-1');
		expect(mockScopes.forUser.mock.calls.every(([userId]) => userId === 'user-1')).toBe(true);
		expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({ where: { id: 'user-1' } });
		expect(data.data.session_id).toBe('session-1');
		expect(typeof data.data.refresh_token).toBe('string');
		expect(data.data).not.toHaveProperty('sessionId');
	});

	it('returns the session it started for a token that had none', async () => {
		mockPrisma.refreshToken.findUnique.mockResolvedValue(storedToken(null));
		mockPrisma.userSession.create.mockResolvedValue({ id: 'session-new' });

		const { status, data } = await callRefreshNative({
			body: JSON.stringify({ refresh_token: 'native-refresh' })
		});

		expect(status).toBe(200);
		expect(mockPrisma.userSession.create).toHaveBeenCalledTimes(1);
		expect(data.data.session_id).toBe('session-new');
	});
});
