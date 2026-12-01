import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClient } from '../core/client';

/**
 * In the native shells Capacitor's `fetch` sends writes to its native HTTP
 * plugin without the abort signal, so the client's timeout never ended them
 * (a VPN with no upstream kept sync spinning for good, 2026-12-01). A fetch
 * that ignores the signal stands in for it here.
 */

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

describe('ApiClient - timeout with a fetch that ignores the abort signal', () => {
  beforeEach(() => ensureBrowserGlobals());
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('settles after the timeout instead of hanging', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>(() => {
            /* never settles */
          })
      )
    );
    const client = new ApiClient({ baseUrl: '/api', timeout: 50, retries: 0 });
    const outcome = await Promise.race([
      client.post('/notes', { id: 'n1' }).then(
        () => 'settled',
        () => 'settled'
      ),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1000))
    ]);
    expect(outcome).toBe('settled');
  });
});
