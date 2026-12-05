// Type declarations for check-theme-colors.mjs, so the TypeScript specs that
// import it (source guards in reborn-notes, reborn-task, @reborn/ui)
// typecheck without svelte-check type-checking the plain JS script itself.

export interface ThemeColorViolation {
  /** Path relative to the repo root (from scanThemeColors) - absent from scanText. */
  file?: string;
  line: number;
  match: string;
}

export const THEME_ROOTS: Record<string, string[]>;

export function readTheme(cssFiles: string[]): { colors: Set<string>; vars: Set<string> };

export function scanText(
  text: string,
  theme: { colors: Set<string>; vars: Set<string> }
): ThemeColorViolation[];

export function scanThemeColors(roots?: Record<string, string[]>): ThemeColorViolation[];

export function formatThemeColorViolations(violations: ThemeColorViolation[]): string;
