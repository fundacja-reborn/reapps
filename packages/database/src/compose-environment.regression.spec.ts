import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Production and staging stacks layer their own override on the development
 * `docker-compose.yml`. Compose merges `environment` key by key, so a key of
 * the base file reaches every stack whose override does not set it, also an
 * override written for an older version, which `git pull` never touches.
 *
 * v0.67.0 added `DATABASE_MIGRATION_URL` with the development owner
 * credentials to the base file. A production stack that still used its
 * override from before that version inherited it, ran the migrations with
 * those credentials and stopped at start (`P1000: Authentication failed`).
 *
 * The compose files are read as text: the workspace has no YAML parser, the
 * examples use compose-only tags (`!reset`), and the files keep one plain
 * layout (two-space indentation, block mappings). A layout this reader does
 * not understand throws, it is never read as "no keys".
 */

const OWNER_URL_KEY = 'DATABASE_MIGRATION_URL';

/**
 * Keys the base file may give the application services. `NODE_ENV` and
 * `DATABASE_URL` are set by every override since the first one; `NX_DAEMON`
 * and `CI` mean nothing to the production image.
 *
 * Before adding a key: is its value right for a production stack whose
 * override does not know the key? If not, it belongs in `command`, which
 * every override replaces.
 */
const BASE_ENVIRONMENT_KEYS = ['CI', 'DATABASE_URL', 'NODE_ENV', 'NX_DAEMON'];

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function isContent(line: string): boolean {
  const text = line.trim();
  return text !== '' && !text.startsWith('#');
}

/** Lines of the block that `header` opens: everything indented deeper, up to the next line at its level or above. */
function blockAfter(lines: string[], headerIndex: number): string[] {
  const level = indentOf(lines[headerIndex]);
  const block: string[] = [];
  for (const line of lines.slice(headerIndex + 1)) {
    if (isContent(line) && indentOf(line) <= level) break;
    block.push(line);
  }
  return block;
}

function findHeader(lines: string[], indent: number, name: string, where: string): number {
  const index = lines.findIndex(
    (line) => indentOf(line) === indent && line.trim().split(/\s/)[0] === `${name}:`
  );
  if (index === -1) throw new Error(`${where}: no "${name}:" at indentation ${indent}`);
  return index;
}

function serviceBlock(file: string, service: string): string[] {
  const lines = readFileSync(resolve(workspaceRoot, file), 'utf8').split('\n');
  const services = blockAfter(lines, findHeader(lines, 0, 'services', file));
  return blockAfter(services, findHeader(services, 2, service, file));
}

function environmentKeys(file: string, service: string): string[] {
  const block = serviceBlock(file, service);
  const where = `${file}, service "${service}"`;
  const entries = blockAfter(block, findHeader(block, 4, 'environment', where)).filter(isContent);
  if (entries.length === 0) throw new Error(`${where}: "environment" has no entries`);
  return entries
    .map((line) => {
      const key = /^ {6}([A-Za-z_][A-Za-z0-9_]*):/.exec(line)?.[1];
      if (!key) throw new Error(`${where}: cannot read the environment entry "${line.trim()}"`);
      return key;
    })
    .sort();
}

function commandText(file: string, service: string): string {
  const block = serviceBlock(file, service);
  const header = findHeader(block, 4, 'command', `${file}, service "${service}"`);
  return [block[header], ...blockAfter(block, header)].join('\n');
}

describe('docker-compose.yml as the base of production overrides', () => {
  it.each(['app', 'notes'])(
    'gives the "%s" service only keys that are safe for an override that predates them',
    (service) => {
      expect(environmentKeys('docker-compose.yml', service)).toEqual(BASE_ENVIRONMENT_KEYS);
    }
  );

  it('keeps the owner URL of the development database out of "environment"', () => {
    for (const service of ['app', 'notes']) {
      expect(environmentKeys('docker-compose.yml', service)).not.toContain(OWNER_URL_KEY);
    }
  });

  it('still runs the development migrations as the owner: the URL is exported in the start command', () => {
    const command = commandText('docker-compose.yml', 'app');
    const exported = command.indexOf(`export ${OWNER_URL_KEY}=`);
    const migrate = command.indexOf('prisma migrate deploy');
    const provision = command.indexOf('provision-app-role');
    expect(exported).toBeGreaterThan(-1);
    expect(migrate).toBeGreaterThan(exported);
    expect(provision).toBeGreaterThan(migrate);
  });
});

describe('compose examples that replace the start command', () => {
  it.each(['docker-compose.prod.yml.example', 'docker-compose.localprod.yml.example'])(
    '%s names the owner for the migrations itself',
    (file) => {
      expect(commandText(file, 'app')).toContain('!reset');
      const keys = environmentKeys(file, 'app');
      expect(keys).toContain('DATABASE_URL');
      expect(keys).toContain(OWNER_URL_KEY);
    }
  );
});
