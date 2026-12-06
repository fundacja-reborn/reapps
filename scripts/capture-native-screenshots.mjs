#!/usr/bin/env node
/**
 * Store screenshots of the native apps, from a running Android emulator, iOS
 * simulator or the macOS desktop app.
 *
 * The script does the parts that are easy to get wrong by hand and leaves the
 * tapping to a person: it puts a clean status bar on the device (fixed clock,
 * full battery, full signal, no notification icons), switches the system
 * between light and dark, and for each screen on its list says what to open,
 * waits for Enter and saves the picture under a stable name. At the end it
 * puts the status bar and the theme back.
 *
 * It needs a terminal you can type into (it reads Enter from the keyboard),
 * the app installed and signed in on the device, and:
 *   Android: `adb` on PATH, one emulator running
 *   iOS:     Xcode command line tools, one simulator booted
 *   macOS:   the desktop app running (a debug build against the seeded local
 *            stack, or the TestFlight build signed in to the review account);
 *            the terminal needs Accessibility (window size, theme) and Screen
 *            Recording (the capture) in System Settings > Privacy
 *
 * On macOS there is no status bar: the script sizes the app window to
 * 1440x900 points, which `screencapture` saves as 2880x1800 on a Retina
 * display (1440x900 on another) - both are Mac App Store sizes - and puts the
 * system appearance it found back at the end. For each shot it brings the app
 * to the front (an inactive window has grey traffic lights) and then gives the
 * focus back to the terminal.
 *
 * Usage (from the repo root):
 *   node scripts/capture-native-screenshots.mjs --platform=android
 *   node scripts/capture-native-screenshots.mjs --platform=ios --themes=light
 *   node scripts/capture-native-screenshots.mjs --platform=macos
 *   node scripts/capture-native-screenshots.mjs --app=task --platform=android
 *   node scripts/capture-native-screenshots.mjs --app=task --platform=macos --bundle-id=eu.reapps.task
 *
 * Options:
 *   --platform=android|ios|macos   required
 *   --app=notes|task         whose screens to list (default notes)
 *   --bundle-id=<id>         macOS: the running app (default the dev build,
 *                            eu.reapps.notes.dev / eu.reapps.task.dev; the
 *                            TestFlight build is eu.reapps.notes / eu.reapps.task)
 *   --lang=<code>            only names the output folder (default en); the UI
 *                            language is whatever the device and the account use
 *   --themes=light,dark      which rounds to run (default light,dark); a screen
 *                            with its own themes (the re/task store set) is
 *                            taken only in those rounds
 *   --all-themes             every screen in every round, ignoring the themes
 *                            set per screen
 *   --device=<id>            adb serial or simulator UDID when several are running
 *   --out=<dir>              output directory (default tmp/screenshots/native,
 *                            tmp/screenshots/native-task for re/task)
 *   --no-status-bar          leave the status bar as it is
 *   --list                   print the screens, then exit (with --platform=macos:
 *                            the app's Mac App Store set)
 *
 * Output: <out>/<platform>/<lang>/<nn>-<screen>-<theme>.png, in the pixel
 * size of the device (no frame, no caption).
 *
 * Guideline: reapps-docs/guidelines/84-screenshots.md
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Screens in store order, per app (each app has its own macOS set below,
 * NOTES_MACOS_SCREENS and TASK_MACOS_SCREENS): the first two are the ones a store shows in
 * search results. Titles are the English seed titles
 * (packages/database/src/seed-data.ts).
 */
const NOTES_SCREENS = [
  { id: 'note-list', say: 'Note list: tap the book icon (All Notes), scroll to the top' },
  {
    id: 'note',
    say: 'Open "Lisbon trip plan" from the list, in Preview: the table and the checkboxes on screen'
  },
  {
    id: 'xray',
    say: 'Encryption X-Ray: in the open note tap the "..." menu in its header, then "Encryption X-Ray"'
  },
  {
    id: 'code',
    say: 'Go back, open "TypeScript course - notes", scroll to a highlighted code block'
  },
  { id: 'folders', say: 'Folders: tap the folder icon, the folder list with colors and icons' },
  { id: 'search', say: 'Search: tap the magnifier icon, type a word (for example "plan")' },
  { id: 'history', say: 'Version history of a note (optional, s to skip)' }
];

/**
 * re/notes on macOS: the Mac App Store set sent with 1.1.2 (2026-12-06), 9
 * shots, 8 light and the last one dark, as for re/task. The wide window shows
 * what the desktop app does best: a long note with its outline in a third
 * column, and the desktop-only automatic backup and folder sync. The long
 * articles come from the seed (Articles folder); the synced folders and the
 * backup folder are set up by hand on the account (guideline 84). Shots 5 and
 * 9 are the ones Michał took in that session (a table being edited, the code
 * note in Edit), which read better than the Split and Preview first planned.
 */
const NOTES_MACOS_SCREENS = [
  {
    id: 'outline',
    themes: ['light'],
    say: 'All Notes (book icon), open "How Reborn Apps protects your data" in Preview, Outline panel open on the right, the note scrolled to the top'
  },
  {
    id: 'share',
    themes: ['light'],
    say: 'Open "Lisbon trip plan", click the share icon in its header: the "Share note read-only" window (do not click Create link)'
  },
  {
    id: 'backup',
    themes: ['light'],
    say: 'Settings > Automatic backup: recovery phrase set, backup folder chosen, "Back up automatically" on, a last backup in Status'
  },
  {
    id: 'folder-sync',
    themes: ['light'],
    say: 'Settings > Folder sync, opened again so no import message shows: the linked folders with their last sync'
  },
  {
    id: 'edit-table',
    themes: ['light'],
    say: 'Open "How Reborn Apps protects your data" in Edit, Outline open, click once into a cell of the first table so its toolbar shows; type nothing'
  },
  {
    id: 'xray',
    themes: ['light'],
    say: 'Encryption X-Ray of "Lisbon trip plan" ("..." menu in the note header)'
  },
  {
    id: 'security',
    themes: ['light'],
    say: 'Settings, scrolled so the Security section (App Lock, Two-Factor Authentication, Active shares) and Data (Folder sync, Automatic backup) are on screen'
  },
  {
    id: 'history',
    themes: ['light'],
    say: 'Version history of "Lisbon trip plan" (clock icon in the note header)'
  },
  {
    id: 'code',
    themes: ['dark'],
    say: 'Open "TypeScript course - notes" in Edit, a highlighted code block on screen; do not type'
  }
];

/**
 * re/task: the Google Play store set (2026-12-01), so the App Store set
 * matches it - the same 8 shots, in the same order, each in its theme: 7
 * light and the last one dark (light shots read better, one dark shot is
 * enough to show the dark theme). A screen with `themes` is taken only in
 * those rounds; --all-themes takes every screen in both.
 *
 * The seed has no task due today, so there is no Today shot; its due dates
 * are relative to the day it ran (1 to 21 days ahead, one overdue). Lists,
 * Starred and Search were left out of the store set: the account's default
 * list carries its own name, and Starred and Search show one or two rows.
 */
const TASK_SCREENS = [
  {
    id: 'task-list',
    themes: ['light'],
    say: 'All tasks: the task list from the top, with due dates and stars'
  },
  {
    id: 'task-detail',
    themes: ['light'],
    say: 'Open "Prepare quarterly presentation": the description, the subtasks and the due date on screen'
  },
  {
    id: 'upcoming',
    themes: ['light'],
    say: 'Upcoming: tap the calendar icon, the tasks of the coming days'
  },
  {
    id: 'share',
    themes: ['light'],
    say: 'Open "Prepare quarterly presentation", tap the share icon in its header: the "Share task read-only" window (do not tap Create link)'
  },
  {
    id: 'reminders',
    themes: ['light'],
    say: 'Settings > Notifications, with "Receive notifications from the app" on'
  },
  {
    id: 'security',
    themes: ['light'],
    say: 'Settings, scrolled so the Security section is on screen (App Lock, Password, Backup Codes, Two-Factor Authentication)'
  },
  {
    id: 'active-shares',
    themes: ['light'],
    say:
      'Active shares: first share two tasks (open the task > share icon > Create link), for example "Prepare quarterly presentation" and "Update API documentation", then tap the share icon in the side bar.\n' +
      'After Enter, delete both links in this window (bin icon): they are public until they expire, and the dark round should show the same list as the light one'
  },
  { id: 'task-list', themes: ['dark'], say: 'All tasks from the top again, as in the first shot' }
];

/**
 * re/task on macOS: the Mac App Store set sent with 1.1.0 (2026-12-06), 6
 * shots, 5 light and the last one dark - the phone set worded for a mouse,
 * without two shots that the wide window makes redundant: the task list shows
 * the open task next to it (no separate detail shot), and Upcoming left half
 * the window empty (Michał dropped it). The account is the review account with
 * the English demo tasks, due dates moved to the coming days (guideline 84,
 * "re/task").
 */
const TASK_MACOS_SCREENS = [
  {
    id: 'task-list',
    themes: ['light'],
    say: 'All tasks in the side bar, the list from the top, and "Prepare quarterly presentation" open next to it (description, subtasks, due date)'
  },
  {
    id: 'share',
    themes: ['light'],
    say: 'Open "Prepare quarterly presentation", click the share icon in its header: the "Share task read-only" window (do not click Create link)'
  },
  {
    id: 'reminders',
    themes: ['light'],
    say: 'Settings > Notifications, with "Receive notifications from the app" on (allowed in macOS)'
  },
  {
    id: 'security',
    themes: ['light'],
    say: 'Settings, scrolled so the Security section is on screen (App Lock with Touch ID, Password, Backup Codes, Two-Factor Authentication)'
  },
  {
    id: 'active-shares',
    themes: ['light'],
    say:
      'Active shares: first share two tasks (open the task > share icon > Create link), for example "Prepare quarterly presentation" and "Update API documentation", then click the share icon in the side bar.\n' +
      'After Enter, delete both links in this window (bin icon): they are public until they expire'
  },
  {
    id: 'task-list',
    themes: ['dark'],
    say: 'All tasks from the top again with "Prepare quarterly presentation" open, as in the first shot'
  }
];

const SCREENS_BY_APP = { notes: NOTES_SCREENS, task: TASK_SCREENS };

/** A platform with its own store set; the others share the app's list. */
const SCREENS_BY_APP_PLATFORM = {
  'notes:macos': NOTES_MACOS_SCREENS,
  'task:macos': TASK_MACOS_SCREENS
};

/** The desktop app the macOS round talks to unless --bundle-id says otherwise. */
const DEFAULT_MACOS_BUNDLE_ID = { notes: 'eu.reapps.notes.dev', task: 'eu.reapps.task.dev' };

// ---------------------------------------------------------------- arguments

function parseArgs(argv) {
  const args = {};
  for (const raw of argv) {
    if (!raw.startsWith('--')) continue;
    const eq = raw.indexOf('=');
    if (eq === -1) args[raw.slice(2)] = true;
    else args[raw.slice(2, eq)] = raw.slice(eq + 1);
  }
  return args;
}

function fail(message) {
  console.error(`capture-native-screenshots: ${message}`);
  process.exit(1);
}

const args = parseArgs(process.argv.slice(2));

const app = typeof args.app === 'string' ? args.app : 'notes';
if (!(app in SCREENS_BY_APP)) fail('--app=notes or --app=task');
// --list takes --platform too, to print a platform's own set.
const SCREENS = SCREENS_BY_APP_PLATFORM[`${app}:${args.platform}`] ?? SCREENS_BY_APP[app];

/** The rounds a screen is taken in: its own themes, or both. */
const themesOf = (screen) =>
  args['all-themes'] || !screen.themes ? ['light', 'dark'] : screen.themes;

if (args.list) {
  for (const [index, screen] of SCREENS.entries()) {
    const number = String(index + 1).padStart(2, '0');
    console.log(`${number}-${screen.id} [${themesOf(screen).join(', ')}]: ${screen.say}`);
  }
  process.exit(0);
}

const platform = args.platform;
if (!['android', 'ios', 'macos'].includes(platform)) {
  fail('--platform=android, --platform=ios or --platform=macos');
}
const lang = typeof args.lang === 'string' ? args.lang : 'en';
if (!/^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(lang)) fail('--lang must look like "en" or "pt-BR"');
const themes = String(args.themes ?? 'light,dark')
  .split(',')
  .filter(Boolean);
for (const theme of themes) {
  if (theme !== 'light' && theme !== 'dark') fail('--themes takes light and/or dark');
}
const requestedDevice = typeof args.device === 'string' ? args.device : null;
const defaultOut = app === 'task' ? 'tmp/screenshots/native-task' : 'tmp/screenshots/native';
const outDir = resolve(ROOT, String(args.out ?? defaultOut), platform, lang);

// -------------------------------------------------------------------- tools

/** Run a tool and return its stdout. `binary` keeps the bytes (a PNG). */
function run(command, commandArgs, { binary = false } = {}) {
  return execFileSync(command, commandArgs, {
    encoding: binary ? 'buffer' : 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  });
}

/** Same, but a failure is reported and ignored (cosmetic steps). */
function tryRun(command, commandArgs) {
  try {
    run(command, commandArgs);
    return true;
  } catch (error) {
    const text = error instanceof Error ? error.message.split('\n')[0] : String(error);
    console.warn(`  (ignored) ${command} ${commandArgs.join(' ')}: ${text}`);
    return false;
  }
}

/** Width and height from a PNG header. */
function pngSize(buffer) {
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

// ------------------------------------------------------------------ android

function androidDevice() {
  let output;
  try {
    output = run('adb', ['devices']);
  } catch {
    fail('adb not found or not working. Install Android platform-tools and put adb on PATH.');
  }
  const serials = output
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts[1] === 'device')
    .map((parts) => parts[0]);
  if (requestedDevice) {
    if (!serials.includes(requestedDevice)) fail(`device ${requestedDevice} is not connected`);
    return requestedDevice;
  }
  if (serials.length === 0) fail('no emulator or device is running (adb devices is empty)');
  if (serials.length > 1) fail(`several devices: ${serials.join(', ')} - pick one with --device=`);
  return serials[0];
}

function android(serial) {
  const adb = (...rest) => ['-s', serial, ...rest];
  const demo = (...extras) =>
    tryRun('adb', adb('shell', 'am', 'broadcast', '-a', 'com.android.systemui.demo', ...extras));
  return {
    name: `Android ${serial}`,
    cleanStatusBar() {
      // System UI demo mode: a fixed status bar meant for screenshots.
      tryRun('adb', adb('shell', 'settings', 'put', 'global', 'sysui_demo_allowed', '1'));
      demo('-e', 'command', 'enter');
      demo('-e', 'command', 'clock', '-e', 'hhmm', '0941');
      demo('-e', 'command', 'battery', '-e', 'level', '100', '-e', 'plugged', 'false');
      // `fully true` = a validated connection; without it Wi-Fi is drawn with
      // a "!" mark (seen on the API 36.1 emulator). The mobile icon stays as
      // the emulator draws it there ("3G", white) whatever datatype is sent,
      // and notification icons stay too - the store graphics are retouched
      // when the shots are placed on their canvas.
      demo(
        '-e',
        'command',
        'network',
        '-e',
        'wifi',
        'show',
        '-e',
        'level',
        '4',
        '-e',
        'fully',
        'true'
      );
      demo(
        '-e',
        'command',
        'network',
        '-e',
        'mobile',
        'show',
        '-e',
        'datatype',
        'lte',
        '-e',
        'level',
        '4',
        '-e',
        'fully',
        'true'
      );
      // Android 16 ignores this one, hence the reminder printed by main().
      demo('-e', 'command', 'notifications', '-e', 'visible', 'false');
    },
    restoreStatusBar() {
      demo('-e', 'command', 'exit');
    },
    setTheme(theme) {
      tryRun('adb', adb('shell', 'cmd', 'uimode', 'night', theme === 'dark' ? 'yes' : 'no'));
    },
    screenshot(target) {
      const png = run('adb', adb('exec-out', 'screencap', '-p'), { binary: true });
      writeFileSync(target, png);
      return png;
    }
  };
}

// ---------------------------------------------------------------------- ios

function iosDevice() {
  let listing;
  try {
    listing = JSON.parse(run('xcrun', ['simctl', 'list', 'devices', 'booted', '--json']));
  } catch {
    fail('xcrun simctl is not working. Install Xcode and its command line tools.');
  }
  const booted = Object.values(listing.devices ?? {})
    .flat()
    .filter((device) => device.state === 'Booted');
  if (requestedDevice) {
    if (!booted.some((device) => device.udid === requestedDevice)) {
      fail(`simulator ${requestedDevice} is not booted`);
    }
    return requestedDevice;
  }
  if (booted.length === 0) fail('no simulator is booted');
  if (booted.length > 1) {
    fail(
      `several simulators: ${booted.map((d) => `${d.name} ${d.udid}`).join(', ')} - pick one with --device=`
    );
  }
  return booted[0].udid;
}

function ios(udid) {
  return {
    name: `iOS simulator ${udid}`,
    cleanStatusBar() {
      tryRun('xcrun', [
        'simctl',
        'status_bar',
        udid,
        'override',
        '--time',
        '9:41',
        '--dataNetwork',
        'wifi',
        '--wifiMode',
        'active',
        '--wifiBars',
        '3',
        '--cellularMode',
        'active',
        '--cellularBars',
        '4',
        // 'discharging', not 'charged': on iOS 26 'charged' paints a green
        // battery with a bolt, and a store shot wants the plain full one.
        '--batteryState',
        'discharging',
        '--batteryLevel',
        '100'
      ]);
    },
    restoreStatusBar() {
      tryRun('xcrun', ['simctl', 'status_bar', udid, 'clear']);
    },
    setTheme(theme) {
      tryRun('xcrun', ['simctl', 'ui', udid, 'appearance', theme]);
    },
    screenshot(target) {
      run('xcrun', ['simctl', 'io', udid, 'screenshot', '--type=png', target]);
      return readFileSync(target);
    }
  };
}

// -------------------------------------------------------------------- macos

/** The Mac App Store screenshot size, in points of the window. */
const MAC_WINDOW = { width: 1440, height: 900 };
/** The sizes App Store Connect takes for a Mac app (16:10). */
const MAC_STORE_SIZES = ['1280x800', '1440x900', '2560x1600', '2880x1800'];

/** Blocks for `ms` milliseconds (the capture steps are synchronous). */
function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function osascript(script, language = 'AppleScript') {
  return run('osascript', ['-l', language, '-e', script]).trim();
}

function macos(bundleId) {
  const processRef = `(first process whose bundle identifier is ${JSON.stringify(bundleId)})`;
  let pid;
  try {
    pid = Number.parseInt(
      osascript(`tell application "System Events" to get unix id of ${processRef}`),
      10
    );
  } catch (error) {
    // osascript's own words tell the two causes apart: -1743 is a missing
    // Automation permission, -1728 / -1719 a process that is not running.
    const said = String(error?.stderr ?? error?.message ?? error).trim();
    const hint = /-1743|not authori[sz]ed/i.test(said)
      ? 'The terminal may not control System Events: allow it in System Settings > Privacy & Security > Automation (Terminal > System Events), then run the script again.'
      : /-17(28|19)|can.t get/i.test(said)
        ? `No running app with the bundle id ${bundleId}: start it (or check --bundle-id), then run the script again.`
        : 'Start the app, and allow the terminal in System Settings > Privacy & Security > Automation and Accessibility.';
    fail(`could not reach ${bundleId} through System Events.\n${hint}\nosascript said: ${said}`);
  }
  // CoreGraphics through JXA: the window number screencapture -l takes.
  const windowId = () =>
    osascript(
      `ObjC.import('CoreGraphics');
const list = ObjC.deepUnwrap(ObjC.castRefToObject(
  $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID)));
const mine = list.filter((w) => w.kCGWindowOwnerPID === ${pid} && w.kCGWindowLayer === 0);
mine.sort((a, b) => b.kCGWindowBounds.Width * b.kCGWindowBounds.Height
  - a.kCGWindowBounds.Width * a.kCGWindowBounds.Height);
mine.length ? String(mine[0].kCGWindowNumber) : ''`,
      'JavaScript'
    );
  const appearance = 'tell application "System Events" to tell appearance preferences to';
  let initialDark = null;
  return {
    name: `macOS app ${bundleId} (pid ${pid})`,
    cleanStatusBar() {
      // No status bar on a Mac: size the window for the store instead.
      tryRun('osascript', [
        '-e',
        `tell application "System Events" to tell ${processRef} to set position of window 1 to {40, 60}`,
        '-e',
        `tell application "System Events" to tell ${processRef} to set size of window 1 to {${MAC_WINDOW.width}, ${MAC_WINDOW.height}}`
      ]);
    },
    restoreStatusBar() {
      if (initialDark !== null)
        tryRun('osascript', ['-e', `${appearance} set dark mode to ${initialDark}`]);
    },
    setTheme(theme) {
      if (initialDark === null) {
        try {
          initialDark = osascript(`${appearance} get dark mode`) === 'true';
        } catch {
          initialDark = null;
        }
      }
      tryRun('osascript', ['-e', `${appearance} set dark mode to ${theme === 'dark'}`]);
    },
    screenshot(target) {
      // Enter was pressed in the terminal, so the app window is in the
      // background, and macOS draws an inactive window with grey traffic
      // lights (first App Store set, 2026-11-24). Bring the app to the front,
      // give it a moment to redraw as the active window, take the shot, then
      // hand the focus back for the next Enter.
      let before = null;
      try {
        before = osascript(
          'tell application "System Events" to get bundle identifier of first process whose frontmost is true'
        );
      } catch {
        // Not known: the focus stays with the app after the shot.
      }
      tryRun('osascript', [
        '-e',
        `tell application "System Events" to set frontmost of ${processRef} to true`
      ]);
      pause(800);
      try {
        const id = windowId();
        if (!id) throw new Error('no window of the app on screen');
        run('screencapture', ['-o', '-x', `-l${id}`, target]);
      } finally {
        if (before && before !== bundleId) {
          tryRun('osascript', [
            '-e',
            `tell application "System Events" to set frontmost of (first process whose bundle identifier is ${JSON.stringify(before)}) to true`
          ]);
        }
      }
      const png = readFileSync(target);
      const { width, height } = pngSize(png);
      if (!MAC_STORE_SIZES.includes(`${width}x${height}`)) {
        console.warn(
          `  ${width}x${height} is not a Mac App Store size (${MAC_STORE_SIZES.join(', ')}): ` +
            'leave the window at the size the script set, then take it again'
        );
      }
      return png;
    }
  };
}

// --------------------------------------------------------------------- main

async function main() {
  if (!process.stdin.isTTY) {
    fail('this script asks you to press Enter - run it in a terminal you can type into.');
  }

  const device =
    platform === 'android'
      ? android(androidDevice())
      : platform === 'ios'
        ? ios(iosDevice())
        : macos(
            typeof args['bundle-id'] === 'string' ? args['bundle-id'] : DEFAULT_MACOS_BUNDLE_ID[app]
          );
  mkdirSync(outDir, { recursive: true });
  console.log(`Device: ${device.name}`);
  console.log(`Output: ${outDir}\n`);

  console.log('This script does not tap for you. For each screen it names:');
  console.log(
    `  1. open that screen in the app ${platform === 'macos' ? 'window' : 'on the device'},`
  );
  console.log('  2. come back here and press Enter.');
  if (platform === 'android') {
    console.log('Before the first shot: swipe down on the device and clear the notifications,');
    console.log('so no notification icons are left next to the clock.');
  }
  console.log('');

  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const saved = [];
  let quit = false;
  // Bytes of the last shot taken. The demo status bar has a fixed clock, so an
  // unchanged screen gives the very same file - the sign that Enter was
  // pressed before the next screen was opened.
  let previous = null;

  if (!args['no-status-bar']) device.cleanStatusBar();
  try {
    for (const theme of themes) {
      if (quit) break;
      // Numbers stay those of the whole list (store order) when a round
      // takes only some of the screens.
      const round = [...SCREENS.entries()].filter(([, screen]) => themesOf(screen).includes(theme));
      if (round.length === 0) continue;
      device.setTheme(theme);
      console.log(`--- ${theme} theme (the app follows the system when its theme is "System") ---`);
      for (const [index, screen] of round) {
        const name = `${String(index + 1).padStart(2, '0')}-${screen.id}-${theme}.png`;
        let duplicate = false;
        for (;;) {
          const keys = duplicate
            ? `Enter = take ${name} again, k = keep it as it is, s = skip, q = quit`
            : `Enter = take ${name}, s = skip, q = quit`;
          const answer = (await prompt.question(`${duplicate ? '' : `${screen.say}\n`}  ${keys}: `))
            .trim()
            .toLowerCase();
          if (answer === 'q') {
            quit = true;
            break;
          }
          if (answer === 's') {
            if (duplicate) rmSync(join(outDir, name), { force: true });
            break;
          }
          if (duplicate && answer === 'k') {
            saved.push(name);
            console.log('  kept\n');
            break;
          }
          try {
            const png = device.screenshot(join(outDir, name));
            if (previous && png.equals(previous)) {
              duplicate = true;
              console.log(
                '  This is the same picture as the previous shot: the screen on the device has not changed.\n' +
                  '  Open the screen named above on the device first.'
              );
              continue;
            }
            previous = png;
            const { width, height } = pngSize(png);
            saved.push(name);
            const ratio = Math.max(width, height) / Math.min(width, height);
            // Google Play: the long side may be at most twice the short side.
            const note =
              platform === 'android' && ratio > 2
                ? ' - longer than 2:1: for Google Play it has to be placed on a 9:16 canvas'
                : '';
            console.log(`  saved ${width}x${height}${note}\n`);
          } catch (error) {
            console.error(
              `  FAILED: ${error instanceof Error ? error.message.split('\n')[0] : error}\n`
            );
          }
          break;
        }
        if (quit) break;
      }
    }
  } finally {
    prompt.close();
    if (!args['no-status-bar']) device.restoreStatusBar();
    // Emulators and simulators start in light mode; the script does not read
    // the theme it found, so it leaves the usual default behind. A Mac gets
    // back the appearance it had (restoreStatusBar above).
    if (platform !== 'macos') device.setTheme('light');
  }

  console.log(`\n${saved.length} screenshots in ${outDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
