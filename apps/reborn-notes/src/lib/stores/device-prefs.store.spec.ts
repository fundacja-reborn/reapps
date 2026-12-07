// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { get } from 'svelte/store';
import { PHONE_LAYOUT_QUERY } from '$lib/utils/phone-layout';

/**
 * Per-device prefs (localStorage, never synced, validated on load): text size
 * from issue #511 (interface scale + note text size, written onto <html> by
 * `applyTextSize`), the start page and the note font (#546).
 */

vi.mock('$app/environment', () => ({ browser: true }));

const STORAGE_KEY = 'reborn-notes-device-prefs';

async function loadStore() {
  vi.resetModules();
  return import('./device-prefs.store');
}

function stored(): Record<string, unknown> {
  return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  // jsdom has no matchMedia; tests that need a layout stub it (mockLayout).
  Reflect.deleteProperty(window, 'matchMedia');
});

describe('device prefs: docked side panel', () => {
  it('docks nothing by default', async () => {
    const { dockedPanel } = await loadStore();
    expect(get(dockedPanel)).toBeNull();
  });

  it('reads the outline-only flag saved before the linked notes could dock', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ tocPinned: true, uiScale: 125 }));
    const { devicePrefs } = await loadStore();
    expect(get(devicePrefs).dockedPanel).toBe('outline');
    // The next write drops the old flag.
    devicePrefs.setUiScale(110);
    expect(stored()).toMatchObject({ dockedPanel: 'outline', uiScale: 110 });
    expect(stored()).not.toHaveProperty('tocPinned');
  });

  it('reads an unpinned old flag as nothing docked', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ tocPinned: false }));
    const { dockedPanel } = await loadStore();
    expect(get(dockedPanel)).toBeNull();
  });

  it('lets a saved choice win over the old flag, an undocked one too', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ tocPinned: true, dockedPanel: null }));
    const first = await loadStore();
    expect(get(first.dockedPanel)).toBeNull();

    localStorage.setItem(STORAGE_KEY, JSON.stringify({ tocPinned: true, dockedPanel: 'linked' }));
    const second = await loadStore();
    expect(get(second.dockedPanel)).toBe('linked');
  });

  it.each([
    ['an unknown panel', 'history'],
    ['a boolean', true],
    ['a number', 1]
  ])('docks nothing for a stored %s', async (_label, value) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ dockedPanel: value, uiScale: 125 }));
    const { devicePrefs } = await loadStore();
    expect(get(devicePrefs).dockedPanel).toBeNull();
    // A bad panel does not cost the other prefs.
    expect(get(devicePrefs).uiScale).toBe(125);
  });

  it('switches the docked panel, undocks and ignores an unknown one', async () => {
    const first = await loadStore();
    first.devicePrefs.setDockedPanel('outline');
    first.devicePrefs.setDockedPanel('linked');
    expect(get(first.dockedPanel)).toBe('linked');
    first.devicePrefs.setDockedPanel('history' as never);
    expect(get(first.dockedPanel)).toBe('linked');
    expect(stored()).toMatchObject({ dockedPanel: 'linked' });

    const second = await loadStore();
    expect(get(second.dockedPanel)).toBe('linked');
    second.devicePrefs.setDockedPanel(null);
    expect(stored()).toMatchObject({ dockedPanel: null });
    const third = await loadStore();
    expect(get(third.dockedPanel)).toBeNull();
  });
});

describe('device prefs: text size', () => {
  it('defaults both scales to 100% and keeps the existing prefs', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ noteOpenMode: 'edit', noteListCollapsed: true, dockedPanel: 'outline' })
    );
    const { devicePrefs } = await loadStore();
    expect(get(devicePrefs)).toEqual({
      noteOpenMode: 'edit',
      noteListCollapsed: true,
      dockedPanel: 'outline',
      uiScale: 100,
      noteTextScale: 100,
      noteLineSpacing: 100,
      noteFont: 'default',
      noteArabicFont: 'default',
      startPage: 'all',
      noteListLayout: 'list',
      newNoteFab: true
    });
  });

  it('reads saved steps back', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ uiScale: 125, noteTextScale: 175 }));
    const { uiScale, noteTextScale } = await loadStore();
    expect(get(uiScale)).toBe(125);
    expect(get(noteTextScale)).toBe(175);
  });

  it.each([
    ['below the range', 90, 50],
    ['above the range', 175, 300],
    ['not a step', 120, 130],
    ['a numeric string', '125', '150'],
    ['null', null, null]
  ])('falls back to 100%% for a stored value %s', async (_label, ui, note) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ uiScale: ui, noteTextScale: note }));
    const { devicePrefs } = await loadStore();
    expect(get(devicePrefs).uiScale).toBe(100);
    expect(get(devicePrefs).noteTextScale).toBe(100);
  });

  it('keeps the interface at most 150% and the note text at most 200%', async () => {
    const { UI_SCALE_STEPS, NOTE_TEXT_SCALE_STEPS } = await loadStore();
    expect(UI_SCALE_STEPS).toEqual([100, 110, 125, 150]);
    expect(NOTE_TEXT_SCALE_STEPS).toEqual([100, 110, 125, 150, 175, 200]);
  });

  it('persists a change and resets both scales without touching other prefs', async () => {
    const { devicePrefs } = await loadStore();
    devicePrefs.setDockedPanel('outline');
    devicePrefs.setUiScale(150);
    devicePrefs.setNoteTextScale(200);
    expect(stored()).toMatchObject({ dockedPanel: 'outline', uiScale: 150, noteTextScale: 200 });

    devicePrefs.resetTextSize();
    expect(stored()).toMatchObject({ dockedPanel: 'outline', uiScale: 100, noteTextScale: 100 });
    expect(get(devicePrefs).dockedPanel).toBe('outline');
  });

  it('ignores a value that is not a step', async () => {
    const { devicePrefs } = await loadStore();
    devicePrefs.setUiScale(125);
    devicePrefs.setUiScale(175 as never);
    devicePrefs.setNoteTextScale(90 as never);
    expect(get(devicePrefs).uiScale).toBe(125);
    expect(get(devicePrefs).noteTextScale).toBe(100);
  });
});

describe('device prefs: line spacing (#546)', () => {
  it('offers one step below the default and reads a saved step back', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ noteLineSpacing: 85 }));
    const { NOTE_LINE_SPACING_STEPS, noteLineSpacing } = await loadStore();
    expect(NOTE_LINE_SPACING_STEPS).toEqual([85, 100, 115, 130, 150]);
    expect(get(noteLineSpacing)).toBe(85);
  });

  it.each([
    ['not a step', 110],
    ['out of range', 200],
    ['a numeric string', '115'],
    ['null', null]
  ])('falls back to 100%% for a stored value %s', async (_label, value) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ noteLineSpacing: value }));
    const { devicePrefs } = await loadStore();
    expect(get(devicePrefs).noteLineSpacing).toBe(100);
  });

  it('persists a change, ignores a non-step and resets with the text size', async () => {
    const { devicePrefs } = await loadStore();
    devicePrefs.setNoteLineSpacing(130);
    devicePrefs.setNoteLineSpacing(120 as never);
    expect(stored()).toMatchObject({ noteLineSpacing: 130 });

    devicePrefs.resetTextSize();
    expect(stored()).toMatchObject({ noteLineSpacing: 100 });
  });

  it('steps down below the default and stops at both ends', async () => {
    const { stepTextScale, NOTE_LINE_SPACING_STEPS } = await loadStore();
    expect(stepTextScale(NOTE_LINE_SPACING_STEPS, 100, -1)).toBe(85);
    expect(stepTextScale(NOTE_LINE_SPACING_STEPS, 85, -1)).toBe(85);
    expect(stepTextScale(NOTE_LINE_SPACING_STEPS, 150, 1)).toBe(150);
  });

  it('snaps a value that is not a step to the default, not to the lowest step', async () => {
    const { stepTextScale, NOTE_LINE_SPACING_STEPS } = await loadStore();
    expect(stepTextScale(NOTE_LINE_SPACING_STEPS, 120 as never, 1)).toBe(100);
  });
});

describe('noteLeading / applyNoteLeading (#546)', () => {
  const DEFAULT_FONTS = { noteFont: 'default', noteArabicFont: 'default' } as const;

  it('is 1 at the defaults and nothing is written', async () => {
    const { noteLeading, applyNoteLeading } = await loadStore();
    const prefs = { noteLineSpacing: 100, ...DEFAULT_FONTS } as const;
    expect(noteLeading(prefs)).toBe(1);
    applyNoteLeading(document.documentElement, prefs);
    expect(document.documentElement.style.getPropertyValue('--rn-note-leading')).toBe('');
  });

  it('follows the line spacing of this device', async () => {
    const { noteLeading } = await loadStore();
    expect(noteLeading({ noteLineSpacing: 85, ...DEFAULT_FONTS })).toBe(0.85);
    expect(noteLeading({ noteLineSpacing: 150, ...DEFAULT_FONTS })).toBe(1.5);
  });

  it('adds the room a Naskh font needs, at the default line spacing too', async () => {
    const { noteLeading } = await loadStore();
    expect(
      noteLeading({ noteLineSpacing: 100, noteFont: 'default', noteArabicFont: 'amiri' })
    ).toBe(1.2);
    expect(
      noteLeading({
        noteLineSpacing: 100,
        noteFont: 'default',
        noteArabicFont: 'noto-naskh-arabic'
      })
    ).toBe(1.1);
  });

  it('multiplies the two and keeps the number short', async () => {
    const { noteLeading } = await loadStore();
    expect(
      noteLeading({ noteLineSpacing: 115, noteFont: 'default', noteArabicFont: 'amiri' })
    ).toBe(1.38);
    expect(
      noteLeading({
        noteLineSpacing: 85,
        noteFont: 'source-serif-4',
        noteArabicFont: 'noto-naskh-arabic'
      })
    ).toBe(0.935);
  });

  it('writes --rn-note-leading and removes it again at 1', async () => {
    const { applyNoteLeading } = await loadStore();
    const root = document.documentElement;
    applyNoteLeading(root, { noteLineSpacing: 130, noteFont: 'default', noteArabicFont: 'amiri' });
    expect(root.style.getPropertyValue('--rn-note-leading')).toBe('1.56');
    applyNoteLeading(root, { noteLineSpacing: 100, ...DEFAULT_FONTS });
    expect(root.style.getPropertyValue('--rn-note-leading')).toBe('');
  });
});

/** Stand in for a window that is (or is not) in the phone layout. */
function mockLayout(phone: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query === PHONE_LAYOUT_QUERY ? phone : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }))
  });
}

describe('layoutStartPage', () => {
  it('reopens where you left off in a wide layout, All notes on a phone', async () => {
    const { layoutStartPage } = await loadStore();
    expect(layoutStartPage({ desktopShell: false, phoneLayout: false })).toBe('last');
    expect(layoutStartPage({ desktopShell: false, phoneLayout: true })).toBe('all');
  });

  it('counts the desktop shell as wide whatever its window size', async () => {
    const { layoutStartPage } = await loadStore();
    expect(layoutStartPage({ desktopShell: true, phoneLayout: true })).toBe('last');
    expect(layoutStartPage({ desktopShell: true, phoneLayout: null })).toBe('last');
  });

  it('keeps All notes when the layout cannot be told', async () => {
    const { layoutStartPage } = await loadStore();
    expect(layoutStartPage({ desktopShell: false, phoneLayout: null })).toBe('all');
  });
});

describe('device prefs: first start page by layout', () => {
  it('a wide first start opens where you left off and saves only that', async () => {
    mockLayout(false);
    const { startPage, devicePrefs } = await loadStore();
    expect(get(startPage)).toBe('last');
    // Only the start page is written: the other prefs keep following their defaults.
    expect(stored()).toEqual({ startPage: 'last' });
    expect(get(devicePrefs).noteOpenMode).toBe('preview');
  });

  it('a phone first start opens All notes and saves it', async () => {
    mockLayout(true);
    const { startPage } = await loadStore();
    expect(get(startPage)).toBe('all');
    expect(stored()).toEqual({ startPage: 'all' });
  });

  it('is picked once: a later start in the other layout keeps it', async () => {
    mockLayout(false);
    await loadStore();
    mockLayout(true);
    const { startPage } = await loadStore();
    expect(get(startPage)).toBe('last');
  });

  it('gives prefs saved before the start page existed one, keeping the rest', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ noteOpenMode: 'edit', dockedPanel: 'linked' })
    );
    mockLayout(false);
    const { devicePrefs } = await loadStore();
    expect(get(devicePrefs)).toMatchObject({
      startPage: 'last',
      noteOpenMode: 'edit',
      dockedPanel: 'linked'
    });
    expect(stored()).toEqual({ noteOpenMode: 'edit', dockedPanel: 'linked', startPage: 'last' });
  });

  it('leaves a saved All notes alone on a wide screen (no silent switch)', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ startPage: 'all', uiScale: 125 }));
    mockLayout(false);
    const { startPage } = await loadStore();
    expect(get(startPage)).toBe('all');
    expect(stored()).toEqual({ startPage: 'all', uiScale: 125 });
  });

  it('opens All notes when the layout cannot be told (no matchMedia)', async () => {
    const { startPage } = await loadStore();
    expect(get(startPage)).toBe('all');
  });
});

describe('device prefs: start page (#511)', () => {
  const PLACE_KEY = 'reborn-notes-last-place';

  it('offers the rail sections plus "where you left off", nothing else', async () => {
    const { START_PAGES } = await loadStore();
    expect(START_PAGES).toEqual(['all', 'starred', 'folders', 'tags', 'last']);
  });

  it.each(['all', 'starred', 'folders', 'tags', 'last'])('reads a saved %s back', async (page) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ startPage: page }));
    const { startPage } = await loadStore();
    expect(get(startPage)).toBe(page);
  });

  it.each([
    ['Trash', 'trash'],
    ['Search', 'search'],
    ['a periodic section', 'periodic-daily'],
    ['a folder id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
    ['a number', 1],
    ['null', null]
  ])('replaces a stored %s with the start page of the layout', async (_label, value) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ startPage: value, dockedPanel: 'linked' }));
    mockLayout(true);
    const { devicePrefs } = await loadStore();
    expect(get(devicePrefs).startPage).toBe('all');
    expect(stored()).toMatchObject({ startPage: 'all' });
    // A bad start page does not cost the other prefs.
    expect(get(devicePrefs).dockedPanel).toBe('linked');
  });

  it('persists the choice and ignores an unknown one', async () => {
    const { devicePrefs, startPage } = await loadStore();
    devicePrefs.setStartPage('folders');
    expect(stored()).toMatchObject({ startPage: 'folders' });
    devicePrefs.setStartPage('trash' as never);
    expect(get(startPage)).toBe('folders');
  });

  it('drops the remembered place when "where you left off" is turned off', async () => {
    const { devicePrefs } = await loadStore();
    devicePrefs.setStartPage('last');
    localStorage.setItem(PLACE_KEY, JSON.stringify({ v: 1, account: 'x', section: 'all' }));
    // Choosing it again keeps the place.
    devicePrefs.setStartPage('last');
    expect(localStorage.getItem(PLACE_KEY)).not.toBeNull();
    devicePrefs.setStartPage('starred');
    expect(localStorage.getItem(PLACE_KEY)).toBeNull();
  });

  it('a different start page opens on the next mount, "where you left off" keeps the place', async () => {
    const { devicePrefs } = await loadStore();
    // Same module instance as the store's (one registry after resetModules).
    const place = await import('./start-place');
    const account = 'acc';

    place.setSessionPlace({ section: 'tags' }, account);
    devicePrefs.setStartPage('all'); // already the start page: nothing changes
    expect(place.getSessionPlace(account)).toEqual({ section: 'tags' });

    devicePrefs.setStartPage('last');
    expect(place.getSessionPlace(account)).toEqual({ section: 'tags' });

    devicePrefs.setStartPage('folders');
    expect(place.getSessionPlace(account)).toBeNull();
  });
});

describe('device prefs: note list layout (#523)', () => {
  it('shows the list by default', async () => {
    const { noteListLayout, NOTE_LIST_LAYOUTS } = await loadStore();
    expect(get(noteListLayout)).toBe('list');
    expect(NOTE_LIST_LAYOUTS).toEqual(['list', 'grid']);
  });

  it('persists the grid and reads it back on the next load', async () => {
    const first = await loadStore();
    first.devicePrefs.setNoteListLayout('grid');
    expect(stored()).toMatchObject({ noteListLayout: 'grid' });
    const second = await loadStore();
    expect(get(second.noteListLayout)).toBe('grid');
  });

  it('ignores an unknown layout', async () => {
    const { devicePrefs, noteListLayout } = await loadStore();
    devicePrefs.setNoteListLayout('grid');
    devicePrefs.setNoteListLayout('compact' as never);
    expect(get(noteListLayout)).toBe('grid');
  });

  it.each([
    ['an unknown layout', 'compact'],
    ['a number', 2],
    ['null', null]
  ])('falls back to the list for a stored %s', async (_label, value) => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ noteListLayout: value, dockedPanel: 'outline' })
    );
    const { devicePrefs } = await loadStore();
    expect(get(devicePrefs).noteListLayout).toBe('list');
    // A bad layout does not cost the other prefs.
    expect(get(devicePrefs).dockedPanel).toBe('outline');
  });
});

describe('device prefs: note font (#546)', () => {
  it('keeps the app font by default, also for prefs saved before it existed', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ uiScale: 125 }));
    const { devicePrefs } = await loadStore();
    expect(get(devicePrefs).noteFont).toBe('default');
    expect(get(devicePrefs).noteArabicFont).toBe('default');
  });

  it('persists the Latin and the Arabic choice separately and reads them back', async () => {
    const first = await loadStore();
    first.devicePrefs.setNoteFont('source-serif-4');
    first.devicePrefs.setNoteArabicFont('amiri');
    expect(stored()).toMatchObject({ noteFont: 'source-serif-4', noteArabicFont: 'amiri' });

    const second = await loadStore();
    expect(get(second.devicePrefs).noteFont).toBe('source-serif-4');
    expect(get(second.devicePrefs).noteArabicFont).toBe('amiri');
  });

  it.each([
    ['an unknown font', 'comic-sans', 'papyrus'],
    ['an Arabic font in the Latin slot and the other way round', 'amiri', 'source-serif-4'],
    ['a CSS value', "'x'; color: red", 'serif'],
    ['not a string', 4, null]
  ])('falls back to the default for %s', async (_label, noteFont, noteArabicFont) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ noteFont, noteArabicFont }));
    const { devicePrefs } = await loadStore();
    expect(get(devicePrefs).noteFont).toBe('default');
    expect(get(devicePrefs).noteArabicFont).toBe('default');
  });

  it('ignores a value that is not on the list', async () => {
    const { devicePrefs } = await loadStore();
    devicePrefs.setNoteFont('amiri' as never);
    devicePrefs.setNoteArabicFont('source-serif-4' as never);
    expect(get(devicePrefs).noteFont).toBe('default');
    expect(get(devicePrefs).noteArabicFont).toBe('default');
  });

  it('resets both fonts without touching the text size', async () => {
    const { devicePrefs } = await loadStore();
    devicePrefs.setUiScale(125);
    devicePrefs.setNoteFont('source-serif-4');
    devicePrefs.setNoteArabicFont('tajawal');
    devicePrefs.resetNoteFont();
    expect(get(devicePrefs)).toMatchObject({
      uiScale: 125,
      noteFont: 'default',
      noteArabicFont: 'default'
    });
    expect(stored()).toMatchObject({ noteFont: 'default', noteArabicFont: 'default' });
  });
});

describe('stepTextScale', () => {
  it('moves one step and stops at both ends', async () => {
    const { stepTextScale, UI_SCALE_STEPS } = await loadStore();
    expect(stepTextScale(UI_SCALE_STEPS, 100, 1)).toBe(110);
    expect(stepTextScale(UI_SCALE_STEPS, 125, -1)).toBe(110);
    expect(stepTextScale(UI_SCALE_STEPS, 150, 1)).toBe(150);
    expect(stepTextScale(UI_SCALE_STEPS, 100, -1)).toBe(100);
  });

  it('snaps an unknown value to the first step', async () => {
    const { stepTextScale, NOTE_TEXT_SCALE_STEPS } = await loadStore();
    expect(stepTextScale(NOTE_TEXT_SCALE_STEPS, 130 as never, 1)).toBe(100);
  });
});

describe('applyTextSize', () => {
  it('writes nothing at the default, so the app CSS applies untouched', async () => {
    const { applyTextSize } = await loadStore();
    const root = document.documentElement;
    applyTextSize(root, { uiScale: 100, noteTextScale: 100 });
    expect(root.style.fontSize).toBe('');
    expect(root.style.getPropertyValue('--rn-note-scale')).toBe('');
  });

  it('sets the interface scale as a percentage and the note multiplier as a number', async () => {
    const { applyTextSize } = await loadStore();
    const root = document.documentElement;
    applyTextSize(root, { uiScale: 125, noteTextScale: 175 });
    // A percentage (not px) keeps a larger default font size from the browser
    // settings on top of ours.
    expect(root.style.fontSize).toBe('125%');
    expect(root.style.getPropertyValue('--rn-note-scale')).toBe('1.75');
  });

  it('removes both again when set back to the default', async () => {
    const { applyTextSize } = await loadStore();
    const root = document.documentElement;
    applyTextSize(root, { uiScale: 150, noteTextScale: 200 });
    applyTextSize(root, { uiScale: 100, noteTextScale: 100 });
    expect(root.style.fontSize).toBe('');
    expect(root.style.getPropertyValue('--rn-note-scale')).toBe('');
  });
});

describe('device prefs: floating new-note button (#541)', () => {
  it('is on by default, also for prefs saved before it existed', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ dockedPanel: 'outline' }));
    const { newNoteFab, devicePrefs } = await loadStore();
    expect(get(newNoteFab)).toBe(true);
    expect(get(devicePrefs).dockedPanel).toBe('outline');
  });

  it('persists turning it off and reads it back', async () => {
    const first = await loadStore();
    first.devicePrefs.setNewNoteFab(false);
    expect(stored()).toMatchObject({ newNoteFab: false });
    const second = await loadStore();
    expect(get(second.newNoteFab)).toBe(false);
  });

  it.each([
    ['a string', 'false'],
    ['a number', 0],
    ['null', null]
  ])('falls back to on for a stored %s', async (_label, value) => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ newNoteFab: value }));
    const { newNoteFab } = await loadStore();
    expect(get(newNoteFab)).toBe(true);
  });
});
