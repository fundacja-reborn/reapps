/**
 * The shared part of the desktop menu: the texts the page sends and the
 * events it listens to. The keys and events of each app (and their match with
 * the Rust side and the translations) are checked by the app's
 * `desktop-menu.spec.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  COMMON_DESKTOP_MENU_KEYS,
  DESKTOP_MENU_SETTINGS_EVENT,
  desktopMenuMessageId,
  desktopMenuTexts,
  localizeDesktopMenu,
  onDesktopMenuEvent,
  onDesktopMenuSettings
} from './menu';

describe('desktopMenuTexts', () => {
  it('translates every key it is given', () => {
    const texts = desktopMenuTexts(['quit', ...COMMON_DESKTOP_MENU_KEYS], (id) => `T(${id})`);
    expect(Object.keys(texts)).toEqual(['quit', ...COMMON_DESKTOP_MENU_KEYS]);
    expect(texts.quit).toBe('T(desktop.menu.quit)');
  });

  it('leaves out a key without a translation', () => {
    const texts = desktopMenuTexts(COMMON_DESKTOP_MENU_KEYS, (id) =>
      id === desktopMenuMessageId('zoom') ? id : 'x'
    );
    expect(texts).not.toHaveProperty('zoom');
    expect(texts.copy).toBe('x');
  });
});

describe('shell calls', () => {
  const globals = globalThis as { __TAURI__?: unknown };
  let invoke: ReturnType<typeof vi.fn>;
  let listen: ReturnType<typeof vi.fn>;
  let unlisten: ReturnType<typeof vi.fn>;
  let emit: ((event: { payload: unknown }) => void) | undefined;

  beforeEach(() => {
    invoke = vi.fn(async () => null);
    unlisten = vi.fn();
    emit = undefined;
    listen = vi.fn(async (_event: string, handler: (event: { payload: unknown }) => void) => {
      emit = handler;
      return unlisten;
    });
    globals.__TAURI__ = { core: { invoke }, event: { listen } };
  });

  afterEach(() => {
    delete globals.__TAURI__;
  });

  it('sends the translated texts through desktop_menu_localize', async () => {
    await localizeDesktopMenu(['copy', 'paste'], (id) =>
      id === 'desktop.menu.copy' ? 'Kopiuj' : id
    );
    expect(invoke).toHaveBeenCalledWith('desktop_menu_localize', { texts: { copy: 'Kopiuj' } });
  });

  it('does not reject when the shell refuses', async () => {
    invoke.mockRejectedValueOnce('unknown command');
    await expect(localizeDesktopMenu(['copy'], () => 'x')).resolves.toBeUndefined();
  });

  it('calls the handler on the Settings event and stops on unsubscribe', async () => {
    const handler = vi.fn();
    const off = onDesktopMenuSettings(handler);
    expect(listen).toHaveBeenCalledWith(DESKTOP_MENU_SETTINGS_EVENT, expect.any(Function));
    await Promise.resolve();

    emit?.({ payload: null });
    expect(handler).toHaveBeenCalledTimes(1);

    off();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it('listens to any event of the app', async () => {
    const handler = vi.fn();
    const off = onDesktopMenuEvent('desktop-menu:new-item', handler);
    expect(listen).toHaveBeenCalledWith('desktop-menu:new-item', expect.any(Function));
    await Promise.resolve();

    emit?.({ payload: null });
    expect(handler).toHaveBeenCalledTimes(1);
    off();
  });

  it('drops a listener that arrives after the unsubscribe', async () => {
    const off = onDesktopMenuSettings(vi.fn());
    off();
    await Promise.resolve();
    await Promise.resolve();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it('is a no-op outside the shell', () => {
    delete globals.__TAURI__;
    const off = onDesktopMenuSettings(vi.fn());
    expect(() => off()).not.toThrow();
  });
});
