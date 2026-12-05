#!/usr/bin/env node
/**
 * Theme colour guard: a Tailwind colour utility or a `var(--...)` that names a
 * theme colour nobody defines compiles to nothing, without a warning. The
 * element then inherits its colour: `text-destructive-foreground` (a shadcn
 * token our Tailwind v4 theme does not have) left the swipe-to-delete trash
 * icon in re/task in the dark text colour on the red panel - unreadable, and
 * invisible with the phone set to greyscale (2026-12-05). `bg-warning` /
 * `ring-warning` left the trash warnings without any colour.
 *
 * A colour is defined when the theme declares `--color-<name>` (`@theme` in
 * packages/ui/src/styles/global.css, plus the app's own app.css), or when it
 * is a Tailwind palette colour (`red-600`, `amber-500/40`, `white`, ...).
 *
 * The projects that render UI run this from their `ui-source-guards` spec,
 * so `nx affected -t test` in CI picks it up whenever one of them changes.
 *
 * Usage (from the repo root):
 *   node scripts/check-theme-colors.mjs          # all three UI roots
 *
 * Exit code 1 when an undefined colour is found. The fix is a defined token:
 * on a solid destructive fill `text-white` (plus `dark:bg-destructive/60`,
 * as the destructive Button does), a warning in the amber palette.
 */
import { readFileSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSourceFiles, repoRelative } from './check-rtl-direction.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const GLOBAL_THEME = 'packages/ui/src/styles/global.css';

/** Each UI root with the CSS files that make up its theme. */
export const THEME_ROOTS = {
  'packages/ui/src': [GLOBAL_THEME],
  'apps/reborn-task/src': [GLOBAL_THEME, 'apps/reborn-task/src/app.css'],
  'apps/reborn-notes/src': [GLOBAL_THEME, 'apps/reborn-notes/src/app.css']
};

const PALETTE = new Set(
  (
    'red orange amber yellow lime green emerald teal cyan sky blue indigo violet ' +
    'purple fuchsia pink rose slate gray zinc neutral stone taupe mauve mist olive'
  ).split(' ')
);
const KEYWORD_COLORS = new Set(['black', 'white', 'transparent', 'current', 'inherit']);

/**
 * Values that follow a colour prefix but are not colours: text sizes and
 * alignment, border styles and sides, outline / decoration styles, ...
 * (Numeric values never reach the check - a name starts with a letter.)
 */
const NOT_COLORS = new Set(
  (
    'xs sm md lg xl base left center right justify start end wrap nowrap balance pretty ' +
    'ellipsis clip none solid dashed dotted double wavy hidden inset auto from-font ' +
    'collapse separate x y t b l r s e x-reverse y-reverse ' +
    // CSS property and value words met in style blocks and CSS-in-JS
    // (`transition: border-color 0.12s`, `box-sizing: border-box`).
    'color box radius width style align indent overflow decoration size'
  ).split(' ')
);

// Longest prefixes first, so `ring-offset-background` is `ring-offset` +
// `background` and `border-t-transparent` is `border-t` + `transparent`.
const PREFIXES = [
  'ring-offset',
  'border-x',
  'border-y',
  'border-t',
  'border-b',
  'border-l',
  'border-r',
  'border-s',
  'border-e',
  'border',
  'divide',
  'outline',
  'ring',
  'text',
  'bg',
  'fill',
  'stroke',
  'placeholder',
  'caret',
  'accent',
  'decoration'
];

// A class token starts after whitespace, a quote, `{`, `(` or a variant
// colon; it ends before whitespace, a quote, `}` or `)`. Followed by `:`,
// `=` or `(` it is a CSS property, an attribute or a call (`stroke-width="2"`,
// `text-align: start`), not a class.
const CLASS_RE = new RegExp(
  String.raw`(?<=^|[\s"'\x60{(:])(?:${PREFIXES.join('|')})-([a-z][a-z-]*?)(?:-(?:50|[1-9]00|950))?(?:\/(?:\d+|\[[^\]\s]+\]|\([^)\s]+\)))?(?=$|[\s"'\x60})])`,
  'g'
);

// `var(--name)` for a name shaped like a theme colour.
const THEME_VAR_RE =
  /var\(\s*--((?:background|foreground|card|popover|primary|secondary|muted|accent|destructive|success|warning|info|danger|error|border|input|ring|sidebar(?:-(?:primary|accent|border|ring|background))?|chart-\d)(?:-foreground)?)\s*[,)]/g;

const COMMENT_LINE = /^\s*(\/\/|\*|\/\*|<!--)/;

// Gradient directions (`bg-gradient-to-b`, `bg-linear-to-r`, ...).
const GRADIENT = /^(?:gradient|linear|radial|conic)(?:-|$)/;

/** Blank out block comments (prose about classes), keeping line numbers. */
function stripBlockComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
}

/**
 * Colour names the theme defines (`--color-<name>: ...`) and the custom
 * properties it declares (`--<name>: ...`).
 * @param {string[]} cssFiles repo-relative or absolute
 */
export function readTheme(cssFiles) {
  const colors = new Set();
  const vars = new Set();
  for (const file of cssFiles) {
    const css = readFileSync(resolve(REPO_ROOT, file), 'utf-8');
    for (const m of css.matchAll(/--color-([a-z0-9-]+)\s*:/g)) colors.add(m[1]);
    for (const m of css.matchAll(/(?<![\w-])--([a-z0-9-]+)\s*:/g)) vars.add(m[1]);
  }
  return { colors, vars };
}

function isDefinedColor(name, colors) {
  if (KEYWORD_COLORS.has(name) || colors.has(name)) return true;
  return PALETTE.has(name);
}

/**
 * Undefined theme colours in one file's text.
 * @param {string} text
 * @param {{ colors: Set<string>, vars: Set<string> }} theme
 * @returns {Array<{ line: number, match: string }>}
 */
export function scanText(text, theme) {
  const out = [];
  stripBlockComments(text)
    .split('\n')
    .forEach((line, i) => {
      if (COMMENT_LINE.test(line)) return;
      for (const m of line.matchAll(CLASS_RE)) {
        const name = m[1];
        if (NOT_COLORS.has(name) || GRADIENT.test(name) || isDefinedColor(name, theme.colors))
          continue;
        out.push({ line: i + 1, match: m[0] });
      }
      for (const m of line.matchAll(THEME_VAR_RE)) {
        if (!theme.vars.has(m[1])) out.push({ line: i + 1, match: `var(--${m[1]})` });
      }
    });
  return out;
}

/**
 * Scan UI roots, each against its own theme.
 * @param {Record<string, string[]>} [roots] root -> theme CSS files
 * @returns {Array<{ file: string, line: number, match: string }>}
 */
export function scanThemeColors(roots = THEME_ROOTS) {
  const results = [];
  for (const [root, cssFiles] of Object.entries(roots)) {
    const theme = readTheme(cssFiles);
    for (const file of listSourceFiles([root])) {
      if (extname(file) === '.css' && cssFiles.some((c) => resolve(REPO_ROOT, c) === file)) {
        // The theme files themselves declare the tokens.
        continue;
      }
      const rel = repoRelative(file);
      for (const v of scanText(readFileSync(file, 'utf-8'), theme))
        results.push({ file: rel, ...v });
    }
  }
  return results;
}

/** Human-readable report, one finding per line. */
export function formatThemeColorViolations(violations) {
  return violations
    .map((v) => `${v.file}:${v.line}  ${v.match}  - no such theme colour`)
    .join('\n');
}

const isCli = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const violations = scanThemeColors();
  if (violations.length === 0) {
    console.log('check-theme-colors: every colour utility names a defined colour.');
  } else {
    console.log(formatThemeColorViolations(violations));
    console.log(`\ncheck-theme-colors: ${violations.length} undefined colour(s).`);
    process.exitCode = 1;
  }
}
