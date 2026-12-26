import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tsx = createRequire(import.meta.url).resolve('tsx/cli');

/**
 * `pnpm db:provision-role` and the last step of `pnpm db:migrate` run this
 * entry from source with `tsx`; the container start runs the compiled one.
 * The source path once failed before its first line (`__dirname` in env.ts
 * next to the entry's top-level await), which no other test noticed.
 */
describe('provision-app-role, run from source', () => {
  it('starts under tsx and reports that there is nothing to provision without an owner URL', async () => {
    const { stdout } = await run(process.execPath, [tsx, 'src/provision-app-role.ts'], {
      cwd: packageRoot,
      env: {
        ...process.env,
        // Set, so the root .env (which dotenv never lets override the environment) cannot fill them in.
        DATABASE_URL: 'postgresql://app:app@localhost:5432/unused',
        DATABASE_MIGRATION_URL: ''
      }
    });
    expect(stdout).toContain('Runtime role not provisioned');
  }, 30_000);
});
