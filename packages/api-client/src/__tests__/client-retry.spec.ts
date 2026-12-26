import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../core/client';

/**
 * A request that failed at the network level was repeated through
 * `request()` itself, and that repeat retried on its own: every failure
 * started a new round at once, without the backoff delay, until the server
 * answered. Seen in Chrome against a stopped proxy on 2026-12-26: about
 * 21 000 `GET /tasklists` in ten seconds from one tap on the sync indicator.
 */

/** Calls after which the fake network gives up, so a regression fails the count instead of the heap. */
const RUNAWAY_LIMIT = 40;

function ensureBrowserGlobals() {
  const g = globalThis as Record<string, unknown>;
  if (typeof g.navigator === 'undefined') g.navigator = { onLine: true };
  else (g.navigator as { onLine?: boolean }).onLine = true;
  if (typeof g.localStorage === 'undefined') {
    const store = new Map<string, string>();
    g.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0
    };
  }
  if (typeof g.window === 'undefined') {
    g.window = {
      localStorage: g.localStorage,
      addEventListener: () => {
        /* no-op test stub */
      },
      removeEventListener: () => {
        /* no-op test stub */
      }
    };
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

/** A network that fails `failures` times ("Failed to fetch", as Chrome reports it) and then answers. */
function flakyFetch(failures: number) {
  const mock = vi.fn<(input: unknown, init?: RequestInit) => Promise<Response>>(async () => {
    const call = mock.mock.calls.length;
    if (call > RUNAWAY_LIMIT) throw new Error('runaway');
    if (call <= failures) throw new TypeError('Failed to fetch');
    return jsonResponse({ success: true, data: { ok: true } });
  });
  return mock;
}

function idempotencyKeys(mock: ReturnType<typeof flakyFetch>): Array<string | undefined> {
  return mock.mock.calls.map(([, init]) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    return headers['Idempotency-Key'];
  });
}

describe('ApiClient - retries after a network failure', () => {
  beforeEach(() => ensureBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('gives up after the first request and four repeats when the server stays unreachable', async () => {
    const fetchMock = flakyFetch(Number.POSITIVE_INFINITY);
    vi.stubGlobal('fetch', fetchMock);
    const client = new ApiClient({ baseUrl: '/api', retries: 3, retryDelay: 1 });

    await expect(client.get('/tasklists')).rejects.toMatchObject({ status: 0 });

    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('waits between the repeats', async () => {
    const fetchMock = flakyFetch(Number.POSITIVE_INFINITY);
    vi.stubGlobal('fetch', fetchMock);
    const client = new ApiClient({ baseUrl: '/api', retries: 3, retryDelay: 20 });

    const startedAt = Date.now();
    await expect(client.get('/tasklists')).rejects.toMatchObject({ status: 0 });

    // 20 + 40 + 80 ms of backoff at the least.
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(130);
  });

  it('returns the answer once the server is back', async () => {
    const fetchMock = flakyFetch(2);
    vi.stubGlobal('fetch', fetchMock);
    const client = new ApiClient({ baseUrl: '/api', retries: 3, retryDelay: 1 });

    const result = await client.get<{ ok: boolean }>('/tasklists');

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('repeats a write under the same Idempotency-Key', async () => {
    const fetchMock = flakyFetch(2);
    vi.stubGlobal('fetch', fetchMock);
    const client = new ApiClient({ baseUrl: '/api', retries: 3, retryDelay: 1 });

    await client.post('/tasks', { id: 't1' });

    const keys = idempotencyKeys(fetchMock);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
  });

  it('sends a request once when the caller turned retries off', async () => {
    const fetchMock = flakyFetch(Number.POSITIVE_INFINITY);
    vi.stubGlobal('fetch', fetchMock);
    const client = new ApiClient({ baseUrl: '/api', retries: 3, retryDelay: 1 });

    await expect(
      client.post('/tasks', { id: 't1' }, { retries: 0, headers: { 'Idempotency-Key': 'op-1' } })
    ).rejects.toMatchObject({ status: 0 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(idempotencyKeys(fetchMock)).toEqual(['op-1']);
  });
});
