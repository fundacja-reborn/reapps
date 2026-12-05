import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TASKS_MODULE_FILES } from '../setup';

/**
 * re/task's translations are one file per namespace (`tasks/<locale>/<name>.json`,
 * the name becomes the top-level key), but only the files listed in
 * `TASKS_MODULE_FILES` are loaded. A file added without its entry passes the
 * parity check (that one reads the folder) and then never reaches the app:
 * every key of it renders as the key itself (guard added with `desktop.json`,
 * the macOS menu texts, 2026-12-02).
 */
const EN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'translations', 'tasks', 'en');

describe('TASKS_MODULE_FILES', () => {
  it('lists exactly the namespace files on disk', () => {
    const onDisk = readdirSync(EN_DIR)
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.replace(/\.json$/, ''))
      .sort();
    expect([...TASKS_MODULE_FILES].sort()).toEqual(onDisk);
  });
});
