import { describe, expect, it, vi } from 'vitest';
import {
  activeSessionsWhere,
  findDeviceSession,
  staleSessionsWhere,
  startDeviceSession
} from './device-sessions';
import { REFRESH_TOKEN_TTL_SECONDS } from '../config/token-ttl';

/**
 * Audit 015 N2: every signed-in device has a session in Settings -> Sessions, the
 * list shows exactly the devices that can still reach the account, and the
 * cleanup never unlinks a device's tokens from its session.
 */

const NOW = new Date('2026-12-08T12:00:00Z');

describe('startDeviceSession', () => {
  it('creates an active session expiring with the token and links the token to it', async () => {
    const db = {
      userSession: { create: vi.fn().mockResolvedValue({ id: 'session-1' }) },
      refreshToken: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) }
    };

    const before = Date.now();
    const id = await startDeviceSession(db, 'user-1', 'refresh-1');

    expect(id).toBe('session-1');
    const data = db.userSession.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ user_id: 'user-1', is_active: true, device_info_encrypted: null });
    expect((data.expires_at as Date).getTime()).toBeGreaterThanOrEqual(
      before + REFRESH_TOKEN_TTL_SECONDS * 1000
    );
    // Scoped to the user: a token of another account is never linked.
    expect(db.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { token: 'refresh-1', user_id: 'user-1' },
      data: { session_id: 'session-1' }
    });
  });
});

describe('findDeviceSession', () => {
  function db(token: unknown, activeSessions: string[]) {
    return {
      refreshToken: { findUnique: vi.fn().mockResolvedValue(token) },
      userSession: {
        findFirst: vi.fn(async (args: { where: { id: string; user_id: string } }) =>
          args.where.user_id === 'user-1' && activeSessions.includes(args.where.id)
            ? { id: args.where.id }
            : null
        )
      }
    };
  }

  it("takes the session of the device's refresh token first", async () => {
    const client = db({ user_id: 'user-1', session_id: 'session-token' }, [
      'session-token',
      'session-cookie'
    ]);

    const id = await findDeviceSession(client, 'user-1', {
      refreshToken: 'refresh-1',
      sessionId: 'session-cookie'
    });

    expect(id).toBe('session-token');
  });

  it('ignores the refresh token of another user and falls back to the session id', async () => {
    const client = db({ user_id: 'user-2', session_id: 'session-other' }, ['session-cookie']);

    const id = await findDeviceSession(client, 'user-1', {
      refreshToken: 'refresh-of-user-2',
      sessionId: 'session-cookie'
    });

    expect(id).toBe('session-cookie');
  });

  it('takes a session id only when it is an active session of the same user', async () => {
    const client = db(null, []);

    const id = await findDeviceSession(client, 'user-1', { sessionId: 'session-of-someone' });

    expect(id).toBeNull();
    expect(client.userSession.findFirst).toHaveBeenCalledWith({
      where: { id: 'session-of-someone', user_id: 'user-1', is_active: true },
      select: { id: true }
    });
  });

  it('returns null when the device names nothing', async () => {
    const client = db(null, []);

    expect(await findDeviceSession(client, 'user-1', {})).toBeNull();
    expect(client.refreshToken.findUnique).not.toHaveBeenCalled();
  });
});

describe('session list and cleanup filters', () => {
  const usable = { is_revoked: false, expires_at: { gt: NOW } };

  it('lists active sessions that hold a usable refresh token, whatever their expires_at', () => {
    expect(activeSessionsWhere('user-1', NOW)).toEqual({
      user_id: 'user-1',
      is_active: true,
      refreshTokens: { some: usable }
    });
  });

  it('never cleans up a session that holds a usable refresh token', () => {
    const where = staleSessionsWhere('user-1', NOW);

    expect(where.user_id).toBe('user-1');
    expect(where.refreshTokens).toEqual({ none: usable });
    expect(where.OR).toEqual([
      { is_active: false, expires_at: { lt: NOW } },
      { expires_at: { lt: new Date('2026-11-08T12:00:00Z') } }
    ]);
  });
});
