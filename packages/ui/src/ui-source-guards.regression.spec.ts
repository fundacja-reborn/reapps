import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  formatViolations,
  listSourceFiles,
  repoRelative,
  scanPaths
} from '../../../scripts/check-rtl-direction.mjs';
import {
  formatThemeColorViolations,
  scanThemeColors,
  THEME_ROOTS
} from '../../../scripts/check-theme-colors.mjs';

/**
 * Source guards for RTL readiness (reapps-docs planning/arabic-rtl-plan.md,
 * Phase 1). Kept in this project's own test target so `nx affected -t test`
 * runs them whenever packages/ui/src changes.
 */
const ROOT = 'packages/ui/src';

/**
 * bits-ui roots whose `dir` prop defaults to "ltr" and ends up as a `dir`
 * attribute on what they render (menus put it on the menu element, so a `dir`
 * on Content alone is not enough - #524). Our wrapper of each root must pass
 * the UI direction. Keys: the bits-ui namespace; values: its folder in
 * bits-ui's dist (`menu` is the shared root of DropdownMenu).
 */
const ROOTS_WITH_DIR: Record<string, string> = {
  DropdownMenu: 'menu',
  ContextMenu: 'context-menu',
  Menubar: 'menubar',
  NavigationMenu: 'navigation-menu',
  Slider: 'slider'
};

/** bits-ui folders with a `dir = "ltr"` default that are not a root we wrap. */
const DIR_DEFAULTS_HANDLED_ELSEWHERE = new Set([
  // Floating content of popover, select, tooltip...: the *-content.svelte
  // wrappers pass `dir` (guideline 74).
  'utilities',
  // Not part of @reborn/ui. Wrap it like the roots above when adding it.
  'scroll-area'
]);

/** bits-ui folders (under dist/bits) with a component defaulting `dir` to "ltr". */
function bitsFoldersWithLtrDefault(): string[] {
  const require = createRequire(import.meta.url);
  const bits = join(dirname(require.resolve('bits-ui')), 'bits');
  const folders = new Set<string>();
  for (const entry of readdirSync(bits, { recursive: true, encoding: 'utf8' })) {
    if (!entry.endsWith('.svelte')) continue;
    if (/\bdir = "ltr"/.test(readFileSync(join(bits, entry), 'utf8'))) {
      folders.add(entry.split(/[\\/]/)[0]);
    }
  }
  return [...folders].sort();
}

describe('UI source guards (packages/ui/src)', () => {
  it('has no class with a general sibling of any element (svg ~ *)', () => {
    // `~ *` in a selector makes Chromium restyle every following sibling of an
    // element changed anywhere in the page: the Alert's padding for the
    // children after its icon cost 120 ms per edit in the preview of a long
    // note (2026-12-13). Put the spacing on the parent instead (has + ps).
    // Comments count: Tailwind generates a class it finds in one too.
    const SIBLING_OF_ANY = /\[[^\]\s"'`]*~_?\*[^\]\s"'`]*\]:/;
    const hits = listSourceFiles([ROOT]).flatMap((file) =>
      readFileSync(file, 'utf-8')
        .split('\n')
        .flatMap((line, i) =>
          SIBLING_OF_ANY.test(line) ? [`${repoRelative(file)}:${i + 1}`] : []
        )
    );
    expect(hits).toEqual([]);
  });

  it('uses logical direction utilities, not physical ones (RTL)', () => {
    // Fix: `node scripts/check-rtl-direction.mjs --fix packages/ui/src`, or mark a
    // deliberately physical value with `rtl-ignore-next-line: <reason>`.
    expect(formatViolations(scanPaths([ROOT]))).toBe('');
  });

  it('names only colours the theme defines (no silent no-op colour classes)', () => {
    // A colour utility or var(--...) naming a theme colour nobody defines
    // compiles to nothing and the element inherits its colour: the swipe-delete
    // trash icon stayed dark on red (text-destructive-foreground, 2026-12-05).
    // Use a defined token: `text-white` on a solid destructive fill, the amber
    // palette for a warning. Report: `node scripts/check-theme-colors.mjs`.
    expect(formatThemeColorViolations(scanThemeColors({ [ROOT]: THEME_ROOTS[ROOT] }))).toBe('');
  });

  it('never renders a translation as raw HTML ({@html $t(...)})', () => {
    // Translations are escaped by Svelte. Rendering one through {@html} would
    // turn every locale file (soon including community translations) into an
    // XSS vector - build the markup in the component instead.
    const hits = listSourceFiles([ROOT])
      .filter((file) => file.endsWith('.svelte'))
      .flatMap((file) =>
        readFileSync(file, 'utf-8')
          .split('\n')
          .flatMap((line, i) =>
            /\{@html\s+\$(t|_|json)\s*\(/.test(line) ? [`${repoRelative(file)}:${i + 1}`] : []
          )
      );
    expect(hits).toEqual([]);
  });

  it('leaves text fields to the global bidi rule, without dir="auto"', () => {
    // An empty field with dir="auto" resolves to LTR, so in an Arabic UI the caret
    // starts on the left and jumps on the first letter. `unicode-bidi: plaintext`
    // in global.css follows the text and leaves an empty field in the UI direction.
    const hits = listSourceFiles([ROOT])
      .filter((file) => file.endsWith('.svelte'))
      .flatMap((file) =>
        /<(textarea|input)\b[^>]*\sdir="auto"/.test(readFileSync(file, 'utf-8'))
          ? [repoRelative(file)]
          : []
      );
    expect(hits).toEqual([]);
  });

  it('translates screen-reader text (no English sr-only labels)', () => {
    // A visually hidden label is still read aloud: "Close" on every dialog and
    // sheet was English in all six languages. Translate it with $t.
    // Not used by either app (shadcn components kept as is); translate them
    // before they are.
    const UNUSED = new Set([
      'packages/ui/src/components/sidebar/sidebar-trigger.svelte',
      'packages/ui/src/components/pagination/pagination-ellipsis.svelte'
    ]);
    const hits = listSourceFiles([ROOT])
      .filter((file) => file.endsWith('.svelte') && !UNUSED.has(repoRelative(file)))
      .flatMap((file) =>
        readFileSync(file, 'utf-8')
          .split('\n')
          .flatMap((line, i) =>
            /class="sr-only"[^>]*>\s*[A-Za-z]/.test(line) ? [`${repoRelative(file)}:${i + 1}`] : []
          )
      );
    expect(hits).toEqual([]);
  });

  it('never shows server text or a hardcoded error text (guideline 02)', () => {
    // The server's `error` / `message` is English text for logs: map it to a
    // translation (authErrorKey from @reborn/auth for the auth routes, the
    // action's own text otherwise). An error set to a literal (error = 'Login
    // failed', a Polish template) reads the same in every language.
    const RAW_SERVER_TEXT = /\b(?:data|body|result|res)\??\.(?:error|message)\s*(?:\|\||\?\?)/;
    const LITERAL_ERROR = /\b\w*[eE]rror(?:Message)?\s*=\s*['"`][A-Z]/;
    const hits = listSourceFiles([ROOT])
      .filter((file) => file.endsWith('.svelte'))
      .flatMap((file) =>
        readFileSync(file, 'utf-8')
          .split('\n')
          .flatMap((line, i) =>
            RAW_SERVER_TEXT.test(line) || LITERAL_ERROR.test(line)
              ? [`${repoRelative(file)}:${i + 1}`]
              : []
          )
      );
    expect(hits).toEqual([]);
  });

  it('lets the user show every password field (no fixed type="password")', () => {
    // A fixed type="password" has no eye button, so a typo stays hidden until
    // the server rejects the password (2FA off, change password, delete account
    // and the web app lock lacked it until 2026-11-22). Use
    // type={showX ? 'text' : 'password'} with an Eye / EyeOff button labelled
    // auth.unlock.show_password / hide_password and aria-pressed.
    const hits = listSourceFiles([ROOT])
      .filter((file) => file.endsWith('.svelte'))
      .flatMap((file) =>
        readFileSync(file, 'utf-8')
          .split('\n')
          .flatMap((line, i) =>
            /\btype="password"/.test(line) ? [`${repoRelative(file)}:${i + 1}`] : []
          )
      );
    expect(hits).toEqual([]);
  });

  it('never calls the browser dialogs alert / confirm / prompt (no-alert)', () => {
    // In the desktop shell tauri-plugin-dialog turns confirm() into a Promise,
    // which is always truthy, so `if (confirm(...))` would go ahead without
    // asking. eslint's no-alert covers the .ts files of this package (root
    // config) and both apps; no eslint config lints the .svelte files here, so
    // this does. Use ConfirmDialog. A regex cannot see scopes: a call to a
    // component's own function named confirm is reported too - rename it.
    const BROWSER_DIALOG =
      /(?<![\w$.]|\bfunction\s+)(?:(?:window|globalThis|self)\s*\.\s*)?(?:alert|confirm|prompt)\s*\(/;
    expect(
      ['confirm("Delete?")', 'window.alert(x)', 'globalThis .prompt (a)', 'if (!confirm(t))'].map(
        (line) => BROWSER_DIALOG.test(line)
      )
    ).toEqual([true, true, true, true]);
    expect(
      [
        'async function confirm(e) {',
        'dialog.confirm()',
        'onConfirm(x)',
        "$t('common.confirm')"
      ].map((line) => BROWSER_DIALOG.test(line))
    ).toEqual([false, false, false, false]);
    const hits = listSourceFiles([ROOT])
      .filter((file) => file.endsWith('.svelte'))
      .flatMap((file) =>
        readFileSync(file, 'utf-8')
          .split('\n')
          .flatMap((line, i) =>
            BROWSER_DIALOG.test(line) ? [`${repoRelative(file)}:${i + 1}`] : []
          )
      );
    expect(hits).toEqual([]);
  });

  describe('bits-ui roots that default to left-to-right (#524)', () => {
    const files = listSourceFiles([ROOT]).map((file) => ({
      file: repoRelative(file),
      text: readFileSync(file, 'utf-8')
    }));

    it('every such bits-ui root is on the list below', () => {
      // A bits-ui update gave another component a `dir` prop: wrap its root
      // like dropdown-menu.svelte and add it to ROOTS_WITH_DIR.
      const known = new Set([...Object.values(ROOTS_WITH_DIR), ...DIR_DEFAULTS_HANDLED_ELSEWHERE]);
      expect(bitsFoldersWithLtrDefault().filter((folder) => !known.has(folder))).toEqual([]);
    });

    it.each(Object.keys(ROOTS_WITH_DIR))('%s: the root wrapper passes the UI direction', (name) => {
      const primitive = `${name}Primitive.Root`;
      // Exported as is (`const Root = DropdownMenuPrimitive.Root`), the root stays "ltr".
      const reexported = files
        .filter(({ text }) => new RegExp(`=\\s*${primitive}\\s*;`).test(text))
        .map(({ file }) => file);
      expect(reexported).toEqual([]);

      const wrappers = files.filter(({ text }) => text.includes(`<${primitive}`));
      expect(wrappers.map(({ file }) => file)).not.toEqual([]);
      for (const { file, text } of wrappers) {
        expect(text, file).toContain('dir={dir ?? $textDirection}');
      }
    });
  });

  it("reads the navigation's `from` as `from?.url?.` (first load of a client-rendered app)", () => {
    // With ssr = false SvelteKit gives the first navigation (type 'enter') a
    // `from` whose `url` is null - not `from === null`. `from?.url.pathname`
    // threw in afterNavigate: public share links stayed on "Loading..." and a
    // direct load of a settings page left the router unstarted, so every later
    // link was a full page load (2026-12-05). First load: `type === 'enter'`.
    const UNSAFE_FROM = /\bfrom\??\.url\.|\bfrom\s*[!=]==?\s*null\b/;
    const hits = listSourceFiles([ROOT])
      .filter((file) => /\.(svelte|ts)$/.test(file))
      .flatMap((file) =>
        readFileSync(file, 'utf-8')
          .split('\n')
          .flatMap((line, i) =>
            UNSAFE_FROM.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)
              ? [`${repoRelative(file)}:${i + 1}`]
              : []
          )
      );
    expect(hits).toEqual([]);
  });

  it('never calls showPicker() (it opens nothing on iOS, webkit.org/b/261703)', () => {
    // WebKit on iOS (Safari, Chrome, the iOS apps' WKWebView) never implemented
    // showPicker() for date, time or colour inputs: the call returns without an
    // error and nothing opens. The due date field in re/task opened nothing on
    // an iPhone that way (2026-12-08). Phone widths use the drawers from
    // @reborn/ui (MobileDatePicker, MobileTimePicker; guideline 53); a file
    // input opens with .click().
    const SHOW_PICKER = /\.showPicker\s*\(/;
    const hits = listSourceFiles([ROOT])
      .filter((file) => /\.(svelte|ts)$/.test(file) && !/\.(spec|test)\.ts$/.test(file))
      .flatMap((file) =>
        readFileSync(file, 'utf-8')
          .split('\n')
          .flatMap((line, i) =>
            SHOW_PICKER.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line)
              ? [`${repoRelative(file)}:${i + 1}`]
              : []
          )
      );
    expect(hits).toEqual([]);
  });

  it('positions every page-level scroller (no second scrollbar from an sr-only label)', () => {
    // An absolutely positioned element without a positioned ancestor is laid
    // out against the document. Inside a page that scrolls in its own
    // full-height container it keeps its place far down the content and makes
    // the document itself taller than the window: re/task Settings had two
    // scrollbars while the What's new unread dot (it carries an sr-only label)
    // was shown (2026-12-27). A positioned scroller contains and clips such
    // elements. The height classes are spelled in parts so Tailwind, which
    // scans this file too, does not generate them from here.
    const VIEWPORT_HEIGHT = new RegExp(['100dvh', '100vh', 'h-' + 'dvh', 'h-' + 'screen'].join('|'));
    const SCROLLS = 'overflow-y-' + 'auto';
    const POSITIONED = /(^|[\s'"`])(relative|absolute|fixed|sticky)([\s'"`]|$)/;
    const hits = listSourceFiles([ROOT])
      .filter((file) => file.endsWith('.svelte'))
      .flatMap((file) =>
        readFileSync(file, 'utf-8')
          .split('\n')
          .flatMap((line, i) =>
            line.includes(SCROLLS) &&
            VIEWPORT_HEIGHT.test(line) &&
            !line.includes('max-h-') &&
            !POSITIONED.test(line)
              ? [`${repoRelative(file)}:${i + 1}`]
              : []
          )
      );
    expect(hits).toEqual([]);
  });
});
