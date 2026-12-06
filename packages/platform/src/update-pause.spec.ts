/**
 * The "update required" pause: which requests it refuses, how callers see the
 * refusal, and the memory that pauses the next launch from its first request.
 * A request that slips past it lets an outdated build talk to the server; a
 * request it refuses wrongly (app-config) leaves the app paused for good.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createPauseMemory,
  installUpdatePause,
  isPausedRequest,
  UPDATE_PAUSE_ERROR_MESSAGE
} from './update-pause';

const NOTES_API = 'https://reapps.eu/notes/api';
const TASK_API = 'https://reapps.eu/task/api';
const IOS_PAGE = 'capacitor://localhost/';
const ANDROID_PAGE = 'https://localhost/';

describe('isPausedRequest', () => {
  it.each([
    `${NOTES_API}/notes`,
    `${NOTES_API}/auth/refresh-native`,
    `${NOTES_API}/health`,
    `${NOTES_API}/shares`,
    // The other app on the same origin: still the server.
    `${TASK_API}/tasks`,
    'https://reapps.eu/notes/s/abc'
  ])('refuses %s', (url) => {
    expect(isPausedRequest(url, NOTES_API, IOS_PAGE)).toBe(true);
  });

  it('lets the app-config check through, the way the pause gets lifted', () => {
    expect(isPausedRequest(`${NOTES_API}/app-config`, NOTES_API, IOS_PAGE)).toBe(false);
    expect(isPausedRequest(`${TASK_API}/app-config`, TASK_API, ANDROID_PAGE)).toBe(false);
    expect(isPausedRequest(`${NOTES_API}/app-config`, `${NOTES_API}/`, IOS_PAGE)).toBe(false);
  });

  it('refuses the other app-config and look-alike paths', () => {
    expect(isPausedRequest(`${TASK_API}/app-config`, NOTES_API, IOS_PAGE)).toBe(true);
    expect(isPausedRequest(`${NOTES_API}/app-config/x`, NOTES_API, IOS_PAGE)).toBe(true);
    expect(isPausedRequest(`${NOTES_API}/app-configs`, NOTES_API, IOS_PAGE)).toBe(true);
  });

  it('leaves bundled assets and other origins alone', () => {
    expect(isPausedRequest('/_app/env.js', NOTES_API, IOS_PAGE)).toBe(false);
    expect(isPausedRequest('https://localhost/_app/env.js', NOTES_API, ANDROID_PAGE)).toBe(false);
    expect(isPausedRequest('https://apps.apple.com/app/id1', NOTES_API, IOS_PAGE)).toBe(false);
    expect(isPausedRequest('blob:capacitor://localhost/1', NOTES_API, IOS_PAGE)).toBe(false);
    expect(isPausedRequest('data:text/plain,x', NOTES_API, IOS_PAGE)).toBe(false);
  });

  it('refuses a relative API base on the page origin (web layout, for completeness)', () => {
    expect(isPausedRequest('/notes/api/notes', '/notes/api', 'https://reapps.eu/notes/')).toBe(
      true
    );
    expect(isPausedRequest('/notes/api/app-config', '/notes/api', 'https://reapps.eu/notes/')).toBe(
      false
    );
  });

  it('leaves unparsable input to fetch', () => {
    expect(isPausedRequest('http://[broken', NOTES_API, IOS_PAGE)).toBe(false);
  });
});

describe('installUpdatePause', () => {
  const originalFetch = globalThis.fetch;
  const globals = globalThis as { location?: unknown };
  const originalLocation = globals.location;

  let shellFetch: ReturnType<typeof vi.fn>;
  let paused: boolean;

  beforeEach(() => {
    shellFetch = vi.fn(async () => new Response('server'));
    globalThis.fetch = shellFetch as unknown as typeof fetch;
    globals.location = { href: IOS_PAGE, origin: 'capacitor://localhost' };
    paused = false;
    installUpdatePause({ apiBase: NOTES_API, isPaused: () => paused });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globals.location = originalLocation;
  });

  it('passes everything through while not paused, arguments untouched', async () => {
    const init = { method: 'POST', body: '{}' };
    const response = await fetch(`${NOTES_API}/notes`, init);
    expect(await response.text()).toBe('server');
    expect(shellFetch).toHaveBeenCalledWith(`${NOTES_API}/notes`, init);
  });

  it('refuses API requests while paused, as a network error', async () => {
    paused = true;
    const request = fetch(new Request(`${NOTES_API}/notes`, { method: 'POST' }));
    await expect(request).rejects.toBeInstanceOf(TypeError);
    await expect(fetch(`${NOTES_API}/health`)).rejects.toThrow(/^Failed to fetch/);
    expect(shellFetch).not.toHaveBeenCalled();
    expect(UPDATE_PAUSE_ERROR_MESSAGE.toLowerCase()).toContain('failed to fetch');
  });

  it('keeps the app-config check and local assets working while paused', async () => {
    paused = true;
    await fetch(`${NOTES_API}/app-config`);
    await fetch('/_app/env.js');
    expect(shellFetch).toHaveBeenCalledTimes(2);
  });

  it('follows the pause as it changes, request by request', async () => {
    paused = true;
    await expect(fetch(`${NOTES_API}/notes`)).rejects.toThrow();
    paused = false;
    await fetch(`${NOTES_API}/notes`);
    expect(shellFetch).toHaveBeenCalledTimes(1);
  });
});

describe('createPauseMemory', () => {
  function fakeStorage() {
    const items = new Map<string, string>();
    return {
      items,
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key)
    };
  }

  it('remembers a pause for the same app version', () => {
    const storage = fakeStorage();
    createPauseMemory(storage, 'k', '0.63.0').write(true);
    expect(createPauseMemory(storage, 'k', '0.63.0').read()).toBe(true);
  });

  it('forgets it after a store update (another version) or a check that lifts it', () => {
    const storage = fakeStorage();
    createPauseMemory(storage, 'k', '0.63.0').write(true);
    expect(createPauseMemory(storage, 'k', '0.64.0').read()).toBe(false);
    createPauseMemory(storage, 'k', '0.63.0').write(false);
    expect(storage.items.size).toBe(0);
  });

  it('reads as not paused without storage, version or on storage errors', () => {
    expect(createPauseMemory(undefined, 'k', '0.63.0').read()).toBe(false);
    const storage = fakeStorage();
    storage.setItem('k', '');
    expect(createPauseMemory(storage, 'k', '').read()).toBe(false);
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      }
    };
    const memory = createPauseMemory(broken, 'k', '0.63.0');
    expect(memory.read()).toBe(false);
    expect(() => memory.write(true)).not.toThrow();
  });
});
