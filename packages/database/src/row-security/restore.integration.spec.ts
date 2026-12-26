/**
 * Restoring a backup on a server that does not have the runtime role.
 *
 * The nightly backup is a plain `pg_dump` taken as the owner and restored with
 * `psql`. The dump carries the tables, the policies and the row security flags,
 * and it also carries the grants of the runtime role - which a fresh server
 * does not have. This suite proves what the runbook promises for that case:
 * only the grants fail, everything else comes back, and the role script (which
 * every start of the re/task container runs) restores access. It then repeats
 * the isolation and schema checks of the main suite on the restored database.
 *
 * Needs `DATABASE_TEST_URL` (see ./support.ts) and `pg_dump` / `psql` of at
 * least the server's major version. `DATABASE_TEST_PG_TOOLS` is an optional
 * command to run them through, for a machine that has no matching client
 * tools of its own, e.g. `docker exec -i <postgres container>`. Without the
 * tools the suite is skipped, except in CI.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '../generated/prisma/client.js';
import { provisionAppRole, type ProvisionResult } from '../provision-role';
import { isMissingDatabaseContext, isRowSecurityDenied } from '../row-security-error';
import {
  DATABASE_TEST_URL,
  DATABASE_TESTS_REQUIRED,
  MODELS,
  belongsTo,
  createEmptyDatabase,
  createTestDatabase,
  ownedBy,
  prismaCode,
  readCurrentRole,
  readGrantsWithoutRowSecurity,
  readTableSecurity,
  rejection,
  seedAccount,
  type EmptyDatabase,
  type ModelName,
  type SeededAccount
} from './support';

/** PostgreSQL: undefined_object - here, a GRANT to a role the server does not have. */
const UNDEFINED_OBJECT = '42704';

const TOOL_PREFIX = (process.env.DATABASE_TEST_PG_TOOLS ?? '').split(' ').filter(Boolean);

function runTool(tool: 'pg_dump' | 'psql', args: string[], input?: string) {
  const [command, ...rest] = [...TOOL_PREFIX, tool, ...args];
  return spawnSync(command, rest, { input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

/** The URL for libpq tools: they refuse query parameters only Prisma knows. */
function libpqUrl(url: string): string {
  const parsed = new URL(url);
  const sslmode = parsed.searchParams.get('sslmode');
  parsed.search = sslmode ? `?sslmode=${sslmode}` : '';
  return parsed.toString();
}

/** Why the suite cannot run here, or null when it can. */
async function unavailable(): Promise<string | null> {
  if (!DATABASE_TEST_URL) return 'DATABASE_TEST_URL is not set';

  const server = new pg.Client({ connectionString: DATABASE_TEST_URL });
  await server.connect();
  let serverMajor: number;
  try {
    const version = await server.query<{ server_version_num: string }>('SHOW server_version_num');
    serverMajor = Math.floor(Number(version.rows[0].server_version_num) / 10_000);
  } finally {
    await server.end();
  }

  for (const tool of ['pg_dump', 'psql'] as const) {
    const probe = runTool(tool, ['--version']);
    if (probe.error || probe.status !== 0) {
      return `${tool} did not run (${probe.error?.message ?? probe.stderr.trim()})`;
    }
    // "pg_dump (PostgreSQL) 17.2"
    const major = Number(probe.stdout.split(') ')[1]?.split('.')[0]);
    if (!(major >= serverMajor)) {
      return `${tool} ${probe.stdout.trim()} is older than the PostgreSQL ${serverMajor} server`;
    }
  }
  return null;
}

const UNAVAILABLE = await unavailable();

it('has pg_dump and psql to run with when the environment requires the database tests', () => {
  if (DATABASE_TESTS_REQUIRED) {
    expect(UNAVAILABLE, `REQUIRE_DATABASE_TESTS=1 but ${UNAVAILABLE}`).toBeNull();
  }
});

describe.skipIf(UNAVAILABLE !== null)(
  'a backup restored on a server without the runtime role',
  () => {
    let target: EmptyDatabase;
    /** Name of the runtime role the dumped database was used with. */
    let appRole: string;
    let appUrl: string;
    let a: SeededAccount;
    let b: SeededAccount;
    /** What psql reported while restoring: one line per failed statement. */
    let restoreErrors: string[];
    let restoreStatus: number | null;
    /** Rows of every model in the source, read as the owner before the dump. */
    const sourceRows = new Map<ModelName, number>();

    /** Owner of the restored database: ground truth, past every policy. */
    let owner: PrismaClient;
    /** The plain client the scoped clients wrap, connected as the runtime role. */
    let plain: PrismaClient;
    let scoped: typeof import('../scoped');

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const delegate = (client: unknown, model: ModelName) => (client as any)[model];

    beforeAll(async () => {
      // 1. A database the way a deployment has it, with two accounts in every table.
      const source = await createTestDatabase();
      let dump: ReturnType<typeof runTool>;
      try {
        const seeding = new PrismaClient({
          adapter: new PrismaPg({ connectionString: source.ownerUrl })
        });
        try {
          a = await seedAccount(seeding, 'restore-a');
          b = await seedAccount(seeding, 'restore-b');
          for (const model of MODELS) {
            sourceRows.set(model, await delegate(seeding, model).count());
          }
        } finally {
          await seeding.$disconnect();
        }
        appRole = source.appRole;

        // 2. The backup: a plain dump taken as the owner, like the nightly one.
        dump = runTool('pg_dump', ['--dbname', libpqUrl(source.ownerUrl)]);
      } finally {
        // 3. The server the backup comes back on has neither the database nor the role.
        await source.drop();
      }
      if (dump.error || dump.status !== 0) {
        throw new Error(`pg_dump failed: ${dump.error?.message ?? dump.stderr}`);
      }

      // 4. Restore as the owner into an empty database. Like the runbook, psql
      // does not stop at an error. Errors are reported by SQLSTATE, so the check
      // below does not depend on the language of the server messages.
      target = await createEmptyDatabase();
      const restore = runTool(
        'psql',
        [
          '--dbname',
          libpqUrl(target.ownerUrl),
          '--no-psqlrc',
          '--quiet',
          '--set',
          'VERBOSITY=sqlstate'
        ],
        dump.stdout
      );
      if (restore.error) throw new Error(`psql failed: ${restore.error.message}`);
      restoreStatus = restore.status;
      restoreErrors = restore.stderr.split('\n').filter((line) => line.includes('ERROR'));

      owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: target.ownerUrl }) });
    }, 180_000);

    afterAll(async () => {
      await plain?.$disconnect();
      await owner?.$disconnect();
      await target?.drop();
    }, 60_000);

    describe('before the role script runs', () => {
      it('restores everything except the grants of the role the server does not have', async () => {
        expect(restoreStatus).toBe(0);
        expect(restoreErrors.length).toBeGreaterThan(0);
        expect(restoreErrors.filter((line) => !line.endsWith(UNDEFINED_OBJECT))).toEqual([]);

        const [role] = await owner.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ${appRole}`;
        expect(role.n).toBe(0);

        for (const model of MODELS) {
          expect(await delegate(owner, model).count(), model).toBe(sourceRows.get(model));
        }
      });

      it('brings the row security flags, the policies and the context function back', async () => {
        const tables = await readTableSecurity(owner);
        expect(tables).toHaveLength(MODELS.length);
        expect(
          tables.filter((t) => !t.relrowsecurity || t.policies === 0).map((t) => t.relname)
        ).toEqual([]);

        const functions = await owner.$queryRaw<{ proname: string }[]>`
        SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname LIKE 'reapps\\_%' ORDER BY p.proname`;
        expect(functions.map((f) => f.proname)).toEqual(['reapps_ctx', 'reapps_owns_folder']);
      });
    });

    describe('after the role script', () => {
      let provisioned: ProvisionResult;

      beforeAll(async () => {
        // What the first start of the re/task container does after `migrate deploy`.
        appUrl = target.urlFor(appRole, randomBytes(12).toString('hex'));
        target.extraRoles.push(appRole);
        provisioned = await provisionAppRole({ ownerUrl: target.ownerUrl, appUrl });

        // ../client reads DATABASE_URL when it is first imported.
        process.env.DATABASE_URL = appUrl;
        ({ prisma: plain } = await import('../client'));
        scoped = await import('../scoped');
      }, 60_000);

      it('creates the runtime role again with access to every table', () => {
        expect(provisioned).toMatchObject({
          status: 'provisioned',
          role: appRole,
          created: true,
          withheld: [],
          unprotected: []
        });
        expect(provisioned.status === 'provisioned' && provisioned.tables).toHaveLength(
          MODELS.length
        );
      });

      it('leaves that role neither a superuser nor exempt from row security, owning nothing', async () => {
        expect(await readCurrentRole(plain)).toEqual({
          name: appRole,
          rolsuper: false,
          rolbypassrls: false,
          owned: 0
        });
        expect(await readGrantsWithoutRowSecurity(owner, appRole)).toEqual([]);
        const truncate = await rejection(() => plain.$executeRawUnsafe('TRUNCATE "Tag"'));
        expect(isRowSecurityDenied(truncate)).toBe(true);
      });

      it('still refuses a query without a context', async () => {
        const error = await rejection(() => plain.note.findMany());
        expect(isMissingDatabaseContext(error)).toBe(true);
      });

      it.each(MODELS)(
        'shows an account only its own rows without any filter: %s',
        async (model) => {
          const rows: Record<string, unknown>[] = await delegate(
            scoped.forUser(a.id),
            model
          ).findMany();
          const truth: number = await delegate(owner, model).count({ where: ownedBy(model, a) });
          expect(truth).toBeGreaterThan(0);
          expect(rows).toHaveLength(truth);
          expect(rows.every((row) => belongsTo(model, row, a))).toBe(true);
        }
      );

      it('shows an account only its own rows to raw SQL', async () => {
        const rows = await scoped
          .forUser(a.id)
          .$queryRawUnsafe<{ user_id: string }[]>('SELECT user_id FROM "Note"');
        expect(rows).toHaveLength(5);
        expect(rows.every((row) => row.user_id === a.id)).toBe(true);
      });

      it('lets an account neither change nor delete a row of another account', async () => {
        const db = scoped.forUser(a.id);

        const update = await rejection(() =>
          db.note.update({ where: { id: b.noteIds[0] }, data: { title_encrypted: 'stolen' } })
        );
        const remove = await rejection(() => db.note.delete({ where: { id: b.noteIds[0] } }));
        expect(prismaCode(update)).toBe('P2025');
        expect(prismaCode(remove)).toBe('P2025');

        const moved = await rejection(() =>
          db.note.update({ where: { id: a.noteIds[0] }, data: { user_id: b.id } })
        );
        expect(isRowSecurityDenied(moved)).toBe(true);

        // No filter at all: the policy alone keeps these inside the account.
        expect(await db.note.updateMany({ data: { is_archived: true } })).toEqual({ count: 5 });
        expect(await db.$executeRaw`DELETE FROM "Tag"`).toBe(2);

        expect(
          await owner.note.count({
            where: { user_id: b.id, title_encrypted: 'iv:ct', is_archived: false }
          })
        ).toBe(5);
        expect(await owner.tag.count({ where: { user_id: b.id } })).toBe(2);
        expect((await owner.note.findUnique({ where: { id: a.noteIds[0] } }))?.user_id).toBe(a.id);
      });
    });
  }
);
