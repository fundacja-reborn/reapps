import { describe, expect, it, vi } from 'vitest';
import { TransientRefreshError } from '../utils/auth-fetch';
import { reconcileOwnSession, type SessionsSnapshot } from '../utils/own-session';

const row = (id: string, label: string | null = 'iv:cipher') => ({
  id,
  device_info_encrypted: label
});

function deps(overrides: Partial<Parameters<typeof reconcileOwnSession>[1]> = {}) {
  return {
    refresh: vi.fn().mockResolvedValue('access-new'),
    reload: vi.fn().mockResolvedValue(null),
    canLabel: vi.fn().mockReturnValue(true),
    sendDeviceLabel: vi.fn().mockResolvedValue(undefined),
    ...overrides
  };
}

describe('reconcileOwnSession', () => {
  it('leaves a list that already holds the labelled device alone', async () => {
    const loaded: SessionsSnapshot = { sessions: [row('a'), row('b')], currentSessionId: 'a' };
    const d = deps();

    const result = await reconcileOwnSession(loaded, d);

    expect(result).toEqual({ status: 'listed', snapshot: loaded });
    expect(d.refresh).not.toHaveBeenCalled();
    expect(d.reload).not.toHaveBeenCalled();
    expect(d.sendDeviceLabel).not.toHaveBeenCalled();
  });

  it('reports expiry when the device is missing and the refresh token is gone', async () => {
    // Signed out from another device: the list (served to the last access
    // token) holds only the other devices, or nothing.
    const loaded: SessionsSnapshot = { sessions: [row('other')], currentSessionId: 'ended' };
    const d = deps({ refresh: vi.fn().mockResolvedValue(null) });

    const result = await reconcileOwnSession(loaded, d);

    expect(result).toEqual({ status: 'expired', snapshot: loaded });
    expect(d.reload).not.toHaveBeenCalled();
  });

  it('reports expiry for an empty list too', async () => {
    const loaded: SessionsSnapshot = { sessions: [], currentSessionId: null };
    const result = await reconcileOwnSession(loaded, deps({ refresh: vi.fn().mockResolvedValue(null) }));
    expect(result.status).toBe('expired');
  });

  it('reloads after a refresh that named the session, and labels it', async () => {
    // A token without a session got one at the refresh: the reload names it,
    // and it has no device label yet.
    const loaded: SessionsSnapshot = { sessions: [row('new', null)], currentSessionId: 'stale' };
    const named: SessionsSnapshot = { sessions: [row('new', null)], currentSessionId: 'new' };
    const labelled: SessionsSnapshot = { sessions: [row('new')], currentSessionId: 'new' };
    const reload = vi.fn().mockResolvedValueOnce(named).mockResolvedValueOnce(labelled);
    const d = deps({ reload });

    const result = await reconcileOwnSession(loaded, d);

    expect(d.refresh).toHaveBeenCalledTimes(1);
    expect(d.sendDeviceLabel).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ status: 'listed', snapshot: labelled });
  });

  it('labels a listed device that has no label, without refreshing', async () => {
    const loaded: SessionsSnapshot = { sessions: [row('a', null)], currentSessionId: 'a' };
    const labelled: SessionsSnapshot = { sessions: [row('a')], currentSessionId: 'a' };
    const d = deps({ reload: vi.fn().mockResolvedValue(labelled) });

    const result = await reconcileOwnSession(loaded, d);

    expect(d.refresh).not.toHaveBeenCalled();
    expect(d.sendDeviceLabel).toHaveBeenCalledTimes(1);
    expect(result.snapshot).toBe(labelled);
  });

  it('does not send a label while the key is locked', async () => {
    const loaded: SessionsSnapshot = { sessions: [row('a', null)], currentSessionId: 'a' };
    const d = deps({ canLabel: vi.fn().mockReturnValue(false) });

    const result = await reconcileOwnSession(loaded, d);

    expect(d.sendDeviceLabel).not.toHaveBeenCalled();
    expect(result).toEqual({ status: 'listed', snapshot: loaded });
  });

  it('gives no verdict when the server is unreachable', async () => {
    const loaded: SessionsSnapshot = { sessions: [row('other')], currentSessionId: null };
    const d = deps({ refresh: vi.fn().mockRejectedValue(new TransientRefreshError('502')) });

    const result = await reconcileOwnSession(loaded, d);

    expect(result).toEqual({ status: 'unknown', snapshot: loaded });
  });

  it('stays unknown when the refresh worked but no row matches, keeping the newest list', async () => {
    const loaded: SessionsSnapshot = { sessions: [row('other')], currentSessionId: null };
    const reloaded: SessionsSnapshot = { sessions: [row('other'), row('x')], currentSessionId: null };
    const d = deps({ reload: vi.fn().mockResolvedValue(reloaded) });

    const result = await reconcileOwnSession(loaded, d);

    expect(result).toEqual({ status: 'unknown', snapshot: reloaded });
    expect(d.sendDeviceLabel).not.toHaveBeenCalled();
  });

  it('keeps the loaded list when the reload fails', async () => {
    const loaded: SessionsSnapshot = { sessions: [row('a', null)], currentSessionId: 'a' };
    const result = await reconcileOwnSession(loaded, deps());
    expect(result).toEqual({ status: 'listed', snapshot: loaded });
  });

  it('rethrows an unexpected refresh error', async () => {
    const loaded: SessionsSnapshot = { sessions: [], currentSessionId: null };
    const d = deps({ refresh: vi.fn().mockRejectedValue(new Error('boom')) });
    await expect(reconcileOwnSession(loaded, d)).rejects.toThrow('boom');
  });
});
