/**
 * Integration suite on a real PostgreSQL: the scoped clients of ../scoped.ts
 * against the Row Level Security policies the migrations ship.
 *
 * It answers two questions the mocked specs cannot: does the context a scoped
 * client declares reach the database for every kind of operation, and does the
 * database then show each context exactly its rows. Needs `DATABASE_TEST_URL`
 * (see ./support.ts); without it the suite is skipped, except in CI.
 */
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { provisionAppRole } from '../provision-role';
import { isMissingDatabaseContext, isRowSecurityDenied } from '../row-security-error';
import {
  DATABASE_TEST_URL,
  DATABASE_TESTS_REQUIRED,
  MODELS,
  belongsTo,
  createTestDatabase,
  future,
  hours,
  ownedBy,
  past,
  prismaCode,
  readCurrentRole,
  readGrantsWithoutRowSecurity,
  readTableSecurity,
  rejection,
  seedAccount,
  sqlState,
  type ModelName,
  type SeededAccount,
  type TestDatabase
} from './support';

/** PostgreSQL: insufficient_privilege - a policy or a missing grant refused. */
const REFUSED = '42501';
const NO_CONTEXT = 'reapps: query without a declared context';

it('has a database to run against when the environment requires one', () => {
  if (DATABASE_TESTS_REQUIRED) {
    expect(
      DATABASE_TEST_URL,
      'REQUIRE_DATABASE_TESTS=1 but DATABASE_TEST_URL is not set'
    ).toBeTruthy();
  }
});

describe.skipIf(!DATABASE_TEST_URL)('scoped clients under Row Level Security', () => {
  let database: TestDatabase;
  /** Owner of the schema: seeds rows and reads the ground truth, past every policy. */
  let owner: PrismaClient;
  /** The plain client the scoped clients wrap, connected as the runtime role. */
  let plain: PrismaClient;
  let scoped: typeof import('../scoped');

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const delegate = (client: unknown, model: ModelName) => (client as any)[model];
  const truthCount = (model: ModelName, account: SeededAccount): Promise<number> =>
    delegate(owner, model).count({ where: ownedBy(model, account) });

  beforeAll(async () => {
    database = await createTestDatabase();
    // ../client reads DATABASE_URL when it is first imported.
    process.env.DATABASE_URL = database.appUrl;
    owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: database.ownerUrl }) });
    ({ prisma: plain } = await import('../client'));
    scoped = await import('../scoped');
  }, 120_000);

  afterAll(async () => {
    await plain?.$disconnect();
    await owner?.$disconnect();
    await database?.drop();
  }, 60_000);

  describe('the runtime role and the schema', () => {
    it('is neither a superuser nor exempt from row security, and owns nothing', async () => {
      expect(await readCurrentRole(plain)).toEqual({
        name: database.appRole,
        rolsuper: false,
        rolbypassrls: false,
        owned: 0
      });
    });

    it('cannot TRUNCATE (which row security does not cover)', async () => {
      const error = await rejection(() => plain.$executeRawUnsafe('TRUNCATE "Tag"'));
      expect(sqlState(error)).toBe(REFUSED);
      expect(isRowSecurityDenied(error)).toBe(true);
    });

    it('has row security and at least one policy on every table', async () => {
      // The database of this suite holds nothing but the migrations.
      const tables = await readTableSecurity(owner);
      expect(tables).toHaveLength(MODELS.length);
      expect(
        tables.filter((t) => !t.relrowsecurity || t.policies === 0).map((t) => t.relname)
      ).toEqual([]);
    });

    it('gives the runtime role no table that is outside row security', async () => {
      expect(await readGrantsWithoutRowSecurity(owner, database.appRole)).toEqual([]);
    });
  });

  describe('runtime role provisioning', () => {
    const password = () => `pw-${randomUUID()}`;
    /** Connects as `role` and reads one catalog row; rejects when the login fails. */
    async function login(role: string, secret: string): Promise<string> {
      const client = new pg.Client({ connectionString: database.urlFor(role, secret) });
      await client.connect();
      try {
        return (await client.query('SELECT current_user::text AS name')).rows[0].name;
      } finally {
        await client.end();
      }
    }
    function newRole(): string {
      const role = `reapps_test_extra_${randomUUID().slice(0, 8)}`;
      database.extraRoles.push(role);
      return role;
    }

    it('does nothing without a separate owner URL', async () => {
      expect(
        await provisionAppRole({ ownerUrl: undefined, appUrl: database.appUrl })
      ).toMatchObject({
        status: 'skipped'
      });
      expect(
        await provisionAppRole({ ownerUrl: database.ownerUrl, appUrl: database.ownerUrl })
      ).toMatchObject({ status: 'skipped' });
    });

    it('creates the role, can be repeated, and a repeat changes the password', async () => {
      const role = newRole();
      const first = password();
      const second = password();

      const created = await provisionAppRole({
        ownerUrl: database.ownerUrl,
        appUrl: database.urlFor(role, first)
      });
      expect(created).toMatchObject({ status: 'provisioned', role, created: true });
      expect(created.status === 'provisioned' && created.tables).toHaveLength(MODELS.length);
      expect(await login(role, first)).toBe(role);

      const repeated = await provisionAppRole({
        ownerUrl: database.ownerUrl,
        appUrl: database.urlFor(role, second)
      });
      expect(repeated).toMatchObject({ status: 'provisioned', created: false });
      expect(await login(role, second)).toBe(role);
      await expect(login(role, first)).rejects.toThrow();

      const [attributes] = await owner.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean }[]
      >`SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = ${role}`;
      expect(attributes).toEqual({
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false
      });
    });

    it('grants only tables that have a policy, and never the migrations table', async () => {
      const role = newRole();
      const secret = password();
      const appUrl = database.urlFor(role, secret);
      const provision = async () => {
        const result = await provisionAppRole({ ownerUrl: database.ownerUrl, appUrl });
        if (result.status !== 'provisioned') throw new Error('expected the role to be provisioned');
        return result;
      };
      const can = async (table: string) =>
        (
          await owner.$queryRaw<{ ok: boolean }[]>`
            SELECT has_table_privilege(${role}, ${`public."${table}"`}, 'SELECT') AS ok`
        )[0].ok;

      const first = await provision();
      expect(first.tables).toHaveLength(MODELS.length);
      expect(first.withheld).toEqual([]);
      expect(first.unprotected).toEqual([]);

      await owner.$executeRawUnsafe('CREATE TABLE "_prisma_migrations" (id text PRIMARY KEY)');
      await owner.$executeRawUnsafe('CREATE TABLE "LaterTable" (id text PRIMARY KEY)');
      try {
        // A new table nobody wrote a policy for: out of reach, and reported.
        const messages: string[] = [];
        const withheld = await provisionAppRole({
          ownerUrl: database.ownerUrl,
          appUrl,
          log: (message) => messages.push(message)
        });
        expect(withheld).toMatchObject({ withheld: ['LaterTable'], unprotected: [] });
        expect(messages.join('\n')).toContain('without a row security policy: LaterTable');
        expect(await can('LaterTable')).toBe(false);
        expect(await can('_prisma_migrations')).toBe(false);
        expect(await can('Note')).toBe(true);

        // Row security on, still no policy: with access every read would come
        // back empty. It stays out of reach, so the query fails instead.
        await owner.$executeRawUnsafe('ALTER TABLE "LaterTable" ENABLE ROW LEVEL SECURITY');
        expect((await provision()).withheld).toEqual(['LaterTable']);
        expect(await can('LaterTable')).toBe(false);
        const asRole = new PrismaClient({ adapter: new PrismaPg({ connectionString: appUrl }) });
        try {
          const refused = await rejection(() =>
            asRole.$queryRawUnsafe('SELECT id FROM "LaterTable"')
          );
          expect(sqlState(refused)).toBe(REFUSED);
        } finally {
          await asRole.$disconnect();
        }

        // With a policy the table is reachable, and nothing is reported.
        await owner.$executeRawUnsafe(
          'CREATE POLICY later_table_all ON "LaterTable" USING (true) WITH CHECK (true)'
        );
        const protectedTable = await provision();
        expect(protectedTable.withheld).toEqual([]);
        expect(protectedTable.unprotected).toEqual([]);
        expect(protectedTable.tables).toContain('LaterTable');
        expect(await can('LaterTable')).toBe(true);

        // Switched off by hand while it has a policy: the documented way to take
        // one table out. It keeps its access (a restart must not turn that step
        // into an outage) and is reported as unprotected.
        await owner.$executeRawUnsafe('ALTER TABLE "LaterTable" DISABLE ROW LEVEL SECURITY');
        const switchedOff = await provision();
        expect(switchedOff.unprotected).toEqual(['LaterTable']);
        expect(switchedOff.withheld).toEqual([]);
        expect(await can('LaterTable')).toBe(true);

        // The policy is gone: so is the access.
        await owner.$executeRawUnsafe('DROP POLICY later_table_all ON "LaterTable"');
        expect((await provision()).withheld).toEqual(['LaterTable']);
        expect(await can('LaterTable')).toBe(false);
        expect(await can('_prisma_migrations')).toBe(false);
      } finally {
        await owner.$executeRawUnsafe('DROP TABLE "LaterTable"');
        await owner.$executeRawUnsafe('DROP TABLE "_prisma_migrations"');
      }
    });

    it('refuses to turn a privileged role into the runtime role', async () => {
      const role = newRole();
      const secret = password();
      await owner.$executeRawUnsafe(`CREATE ROLE "${role}" LOGIN SUPERUSER PASSWORD '${secret}'`);

      await expect(
        provisionAppRole({ ownerUrl: database.ownerUrl, appUrl: database.urlFor(role, secret) })
      ).rejects.toThrow(/superuser or owns/);
      const [still] = await owner.$queryRaw<{ rolsuper: boolean }[]>`
        SELECT rolsuper FROM pg_roles WHERE rolname = ${role}`;
      expect(still.rolsuper).toBe(true);
    });

    it('reports the runtime role as subject to row security', async () => {
      const { getDatabaseRoleStatus } = await import('../role-status');
      expect(await getDatabaseRoleStatus()).toEqual({
        role: database.appRole,
        superuser: false,
        bypassRowSecurity: false,
        ownsTables: false
      });
    });
  });

  describe('a query without a context', () => {
    let account: SeededAccount;
    beforeAll(async () => {
      account = await seedAccount(owner, 'nocontext');
    });

    it.each([
      ['findMany', () => plain.note.findMany()],
      ['count', () => plain.note.count()],
      [
        'a filter that matches nothing',
        () => plain.note.findMany({ where: { user_id: 'nobody' } })
      ],
      ['raw SELECT', () => plain.$queryRaw`SELECT count(*)::int AS n FROM "Note"`],
      ['updateMany', () => plain.note.updateMany({ data: { order_index: 1 } })],
      ['deleteMany', () => plain.note.deleteMany({})]
    ])('is an error, never an empty answer: %s', async (_name, run) => {
      const error = await rejection(run);
      expect(sqlState(error)).toBe(REFUSED);
      expect(String((error as Error).message)).toContain(NO_CONTEXT);
      // A server fault, not a refusal a route may answer with 403.
      expect(isMissingDatabaseContext(error)).toBe(true);
      expect(isRowSecurityDenied(error)).toBe(false);
    });

    it('cannot write either', async () => {
      const error = await rejection(() =>
        plain.note.create({
          data: { user_id: account.id, title_encrypted: 'x', content_encrypted: 'x' }
        })
      );
      expect(sqlState(error)).toBe(REFUSED);
      expect(await owner.note.count({ where: { user_id: account.id } })).toBe(5);
    });

    it('still reaches the database when no table is involved (health check)', async () => {
      await expect(scoped.pingDatabase()).resolves.toBeUndefined();
    });
  });

  describe('an account-scoped client', () => {
    let a: SeededAccount;
    let b: SeededAccount;
    beforeAll(async () => {
      a = await seedAccount(owner, 'alice');
      b = await seedAccount(owner, 'bob');
    });

    it.each(MODELS)('sees only the rows of its account without any filter: %s', async (model) => {
      const rows: Record<string, unknown>[] = await delegate(
        scoped.forUser(a.id),
        model
      ).findMany();
      const truth = await truthCount(model, a);
      expect(truth).toBeGreaterThan(0);
      expect(rows).toHaveLength(truth);
      expect(rows.every((row) => belongsTo(model, row, a))).toBe(true);
    });

    it('refuses an empty account id instead of declaring an empty context', () => {
      expect(() => scoped.forUser('')).toThrow(/non-empty/);
    });

    it('declares the context for reads of every shape', async () => {
      const db = scoped.forUser(a.id);

      const [context] = await db.$queryRaw<{ kind: string; value: string }[]>`
        SELECT current_setting('reapps.ctx_kind', true) AS kind,
               current_setting('reapps.ctx_value', true) AS value`;
      expect(context).toEqual({ kind: 'user', value: a.id });

      expect((await db.note.findUnique({ where: { id: a.noteIds[0] } }))?.id).toBe(a.noteIds[0]);
      expect(await db.note.findUnique({ where: { id: b.noteIds[0] } })).toBeNull();
      expect(await db.note.findFirst({ where: { user_id: b.id } })).toBeNull();
      expect(await db.note.count()).toBe(5);
      expect(await db.note.groupBy({ by: ['user_id'], _count: true })).toEqual([
        { user_id: a.id, _count: 5 }
      ]);
      expect((await db.pushSchedule.aggregate({ _count: true }))._count).toBe(3);

      const lists = await db.taskList.findMany({
        include: { tasks: { include: { subTasks: true } } }
      });
      expect(lists).toHaveLength(1);
      expect(lists[0].tasks).toHaveLength(3);
      expect(lists[0].tasks.every((task) => task.subTasks.length === 2)).toBe(true);

      const notes = await db.note.findMany({ include: { folder: true, versions: true } });
      expect(notes.filter((note) => note.folder !== null)).toHaveLength(2);
      expect(notes.every((note) => note.versions.length === 1)).toBe(true);

      const accounts = await db.user.findMany({
        include: { notes: true, sessions: true, tags: true }
      });
      expect(accounts).toHaveLength(1);
      expect(accounts[0].notes).toHaveLength(5);

      const raw = await db.$queryRawUnsafe<{ user_id: string }[]>('SELECT user_id FROM "Note"');
      expect(raw).toHaveLength(5);
      expect(raw.every((row) => row.user_id === a.id)).toBe(true);
    });

    it('declares the context for writes of every shape, and they stay inside the account', async () => {
      const c = await seedAccount(owner, 'writes');
      const db = scoped.forUser(c.id);
      const othersBefore = await owner.note.count({ where: { user_id: { in: [a.id, b.id] } } });

      const created = await db.note.create({
        data: { user_id: c.id, title_encrypted: 'n', content_encrypted: 'n' }
      });
      expect(created.user_id).toBe(c.id);

      expect(
        await db.tag.createMany({
          data: [
            { user_id: c.id, name_encrypted: 'iv:m1' },
            { user_id: c.id, name_encrypted: 'iv:m2' }
          ]
        })
      ).toEqual({ count: 2 });
      expect(
        await db.tag.createManyAndReturn({ data: [{ user_id: c.id, name_encrypted: 'iv:m3' }] })
      ).toHaveLength(1);

      const nested = await db.taskList.create({
        data: {
          user_id: c.id,
          name_encrypted: 'nested',
          tasks: {
            create: [
              {
                user_id: c.id,
                title_encrypted: 't',
                metadata_encrypted: 'm',
                subTasks: { create: [{ name_encrypted: 's' }] }
              }
            ]
          }
        },
        include: { tasks: { include: { subTasks: true } } }
      });
      expect(nested.tasks[0].subTasks).toHaveLength(1);

      expect(
        (await db.note.update({ where: { id: created.id }, data: { order_index: 3 } })).order_index
      ).toBe(3);
      // No filter at all: the policy alone keeps these inside the account.
      expect(await db.note.updateMany({ data: { is_archived: true } })).toEqual({ count: 6 });
      expect(await db.$executeRaw`UPDATE "Note" SET order_index = 9`).toBe(6);

      const id = randomUUID();
      const upsert = () =>
        db.note.upsert({
          where: { id },
          create: { id, user_id: c.id, title_encrypted: 'first', content_encrypted: 'x' },
          update: { title_encrypted: 'second' }
        });
      expect((await upsert()).title_encrypted).toBe('first');
      expect((await upsert()).title_encrypted).toBe('second');
      expect((await db.note.delete({ where: { id } })).id).toBe(id);
      expect(await db.tag.deleteMany({})).toEqual({ count: 5 });

      // Nothing above reached the other accounts.
      expect(await owner.note.count({ where: { user_id: { in: [a.id, b.id] } } })).toBe(
        othersBefore
      );
      expect(
        await owner.note.count({
          where: { user_id: { in: [a.id, b.id] }, OR: [{ is_archived: true }, { order_index: 9 }] }
        })
      ).toBe(0);
      expect(await owner.tag.count({ where: { user_id: { in: [a.id, b.id] } } })).toBe(4);
    });

    it('cannot change or delete a row of another account by its id', async () => {
      const db = scoped.forUser(a.id);
      const update = await rejection(() =>
        db.note.update({ where: { id: b.noteIds[0] }, data: { title_encrypted: 'stolen' } })
      );
      const remove = await rejection(() => db.note.delete({ where: { id: b.noteIds[0] } }));
      // Indistinguishable from a row that does not exist.
      expect(prismaCode(update)).toBe('P2025');
      expect(prismaCode(remove)).toBe('P2025');
      expect((await owner.note.findUnique({ where: { id: b.noteIds[0] } }))?.title_encrypted).toBe(
        'iv:ct'
      );
    });

    it.each([
      [
        'a row with the id of another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.note.create({ data: { user_id: b.id, title_encrypted: 'x', content_encrypted: 'x' } })
      ],
      [
        'moving an own row to another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.note.update({ where: { id: a.noteIds[0] }, data: { user_id: b.id } })
      ],
      [
        'a note in a folder of another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.note.create({
            data: {
              user_id: a.id,
              title_encrypted: 'x',
              content_encrypted: 'x',
              folder_id: b.folderId
            }
          })
      ],
      [
        'moving an own note into a folder of another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.note.update({ where: { id: a.noteIds[0] }, data: { folder_id: b.folderId } })
      ],
      [
        'a folder under a folder of another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.folder.create({ data: { user_id: a.id, name_encrypted: 'x', parent_id: b.folderId } })
      ],
      [
        'a saved search in a folder of another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.savedSearch.create({
            data: {
              user_id: a.id,
              name_encrypted: 'x',
              query_encrypted: 'x',
              folder_id: b.folderId
            }
          })
      ],
      [
        'a task in a list of another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.task.create({
            data: {
              user_id: a.id,
              task_list_id: b.listId,
              title_encrypted: 'x',
              metadata_encrypted: 'x'
            }
          })
      ],
      [
        'a subtask of a task of another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.subTask.create({ data: { task_id: b.taskIds[0], name_encrypted: 'x' } })
      ],
      [
        'a version of a note of another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.noteVersion.create({
            data: {
              user_id: a.id,
              note_id: b.noteIds[0],
              title_encrypted: 'x',
              content_encrypted: 'x'
            }
          })
      ],
      [
        'a push schedule on a subscription of another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.pushSchedule.create({
            data: {
              user_id: a.id,
              subscription_id: b.subscriptionId,
              task_id: randomUUID(),
              fire_at: future(hours(1))
            }
          })
      ],
      [
        'a refresh token on a session of another account',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.refreshToken.create({
            data: {
              user_id: a.id,
              token: `rt-${randomUUID()}`,
              family_id: randomUUID(),
              expires_at: future(hours(1)),
              session_id: b.sessionId
            }
          })
      ],
      [
        // The policy is checked before the foreign key: a parent that does not
        // exist and a parent of another account look the same from outside.
        'a task in a list that does not exist',
        (db: ReturnType<typeof scoped.forUser>) =>
          db.task.create({
            data: {
              user_id: a.id,
              task_list_id: randomUUID(),
              title_encrypted: 'x',
              metadata_encrypted: 'x'
            }
          })
      ]
    ])('is refused by the database: %s', async (_name, write) => {
      const error = await rejection(() => write(scoped.forUser(a.id)));
      expect(sqlState(error)).toBe(REFUSED);
      expect(String((error as Error).message)).toContain('row-level security');
      expect(isRowSecurityDenied(error)).toBe(true);
      expect(isMissingDatabaseContext(error)).toBe(false);
    });

    it('reports a refused raw statement the same way as a refused model operation', async () => {
      const error = await rejection(
        () =>
          scoped.forUser(a.id)
            .$executeRaw`UPDATE "Note" SET user_id = ${b.id} WHERE id = ${a.noteIds[0]}`
      );
      expect(prismaCode(error)).toBe('P2010');
      expect(sqlState(error)).toBe(REFUSED);
      expect(isRowSecurityDenied(error)).toBe(true);
      expect((await owner.note.findUnique({ where: { id: a.noteIds[0] } }))?.user_id).toBe(a.id);
    });

    it('still accepts a folder under an own folder (the parent check is not a blanket refusal)', async () => {
      const child = await scoped.forUser(a.id).folder.create({
        data: { user_id: a.id, name_encrypted: 'x', parent_id: a.childFolderId }
      });
      expect(child.parent_id).toBe(a.childFolderId);
    });

    describe('colliding with a row of another account', () => {
      it('upsert on its id is refused by the policy', async () => {
        const error = await rejection(() =>
          scoped.forUser(a.id).note.upsert({
            where: { id: b.noteIds[1] },
            create: {
              id: b.noteIds[1],
              user_id: a.id,
              title_encrypted: 'x',
              content_encrypted: 'x'
            },
            update: { title_encrypted: 'stolen' }
          })
        );
        expect(sqlState(error)).toBe(REFUSED);
        expect(isRowSecurityDenied(error)).toBe(true);
        expect(
          (await owner.note.findUnique({ where: { id: b.noteIds[1] } }))?.title_encrypted
        ).toBe('iv:ct');
      });

      // The upserts of the routes that take a client-chosen id (POST of notes,
      // folders, tags, saved searches, versions). The route's own lookup cannot
      // see the row of the other account, so this refusal is what it answers
      // 403 from.
      it.each([
        [
          'a folder',
          async (db: ReturnType<typeof scoped.forUser>) => {
            const id = b.folderId;
            return db.folder.upsert({
              where: { id },
              create: { id, user_id: a.id, name_encrypted: 'x', sync_version: 1 },
              update: { name_encrypted: 'stolen', sync_version: { increment: 1 } }
            });
          }
        ],
        [
          'a tag',
          async (db: ReturnType<typeof scoped.forUser>) => {
            const id = (await owner.tag.findFirstOrThrow({ where: { user_id: b.id } })).id;
            return db.tag.upsert({
              where: { id },
              create: { id, user_id: a.id, name_encrypted: 'iv:other-name', sync_version: 1 },
              update: { name_encrypted: 'stolen', sync_version: { increment: 1 } }
            });
          }
        ],
        [
          // The id decides, not the name: the account already has a tag called
          // like this, yet the answer is the refusal, not the unique violation
          // the route resolves to the existing tag.
          'a tag whose name the account already uses',
          async (db: ReturnType<typeof scoped.forUser>) => {
            const id = (await owner.tag.findFirstOrThrow({ where: { user_id: b.id } })).id;
            return db.tag.upsert({
              where: { id },
              create: { id, user_id: a.id, name_encrypted: 'iv:tag1', sync_version: 1 },
              update: { name_encrypted: 'iv:tag1', sync_version: { increment: 1 } }
            });
          }
        ],
        [
          'a saved search',
          async (db: ReturnType<typeof scoped.forUser>) => {
            const id = (await owner.savedSearch.findFirstOrThrow({ where: { user_id: b.id } })).id;
            return db.savedSearch.upsert({
              where: { id },
              create: { id, user_id: a.id, name_encrypted: 'x', query_encrypted: 'x' },
              update: { name_encrypted: 'stolen', sync_version: { increment: 1 } }
            });
          }
        ],
        [
          'a note version',
          async (db: ReturnType<typeof scoped.forUser>) => {
            const id = (await owner.noteVersion.findFirstOrThrow({ where: { user_id: b.id } })).id;
            return db.noteVersion.upsert({
              where: { id },
              create: {
                id,
                user_id: a.id,
                note_id: a.noteIds[0],
                title_encrypted: 'x',
                content_encrypted: 'x'
              },
              update: { title_encrypted: 'stolen' }
            });
          }
        ]
      ])('upsert on the id of %s is refused by the policy', async (_name, write) => {
        const error = await rejection(() => write(scoped.forUser(a.id)));
        expect(sqlState(error)).toBe(REFUSED);
        expect(isRowSecurityDenied(error)).toBe(true);
      });

      it('leaves the rows of the other account as they were', async () => {
        const untouched = { user_id: b.id };
        expect(await owner.folder.count({ where: { ...untouched, name_encrypted: 'iv:ct' } })).toBe(
          2
        );
        expect(
          (await owner.tag.findMany({ where: untouched, select: { name_encrypted: true } }))
            .map((tag) => tag.name_encrypted)
            .sort()
        ).toEqual(['iv:tag1', 'iv:tag2']);
        expect(
          await owner.savedSearch.count({ where: { ...untouched, name_encrypted: 'iv:ct' } })
        ).toBe(1);
        expect(
          await owner.noteVersion.count({ where: { ...untouched, title_encrypted: 'iv:ct' } })
        ).toBe(5);
      });

      it('an own tag with the same name under a new id stays a unique violation', async () => {
        // What the tags route resolves to the existing tag; not a refusal.
        const id = randomUUID();
        const error = await rejection(() =>
          scoped.forUser(a.id).tag.upsert({
            where: { id },
            create: { id, user_id: a.id, name_encrypted: 'iv:tag1', sync_version: 1 },
            update: { name_encrypted: 'iv:tag1', sync_version: { increment: 1 } }
          })
        );
        expect(prismaCode(error)).toBe('P2002');
        expect(isRowSecurityDenied(error)).toBe(false);
      });

      it('an upsert into a folder deleted meanwhile is refused like a collision, and the folder lookup tells them apart', async () => {
        // The routes check the folder first; this is the write after the folder
        // went away. The policy answers before the foreign key would.
        const db = scoped.forUser(a.id);
        const id = randomUUID();
        const folder_id = randomUUID();
        const error = await rejection(() =>
          db.note.upsert({
            where: { id },
            create: { id, user_id: a.id, folder_id, title_encrypted: 'x', content_encrypted: 'x' },
            update: { folder_id, title_encrypted: 'x' }
          })
        );
        expect(isRowSecurityDenied(error)).toBe(true);
        expect(await db.folder.findFirst({ where: { id: folder_id, user_id: a.id } })).toBeNull();
        expect(await owner.note.findUnique({ where: { id } })).toBeNull();
      });

      it('upsert on its push endpoint is refused by the policy', async () => {
        const error = await rejection(() =>
          scoped.forUser(a.id).userWebPushSubscription.upsert({
            where: { endpoint: b.endpoint },
            create: { user_id: a.id, endpoint: b.endpoint, keys_encrypted: '{}' },
            update: { keys_encrypted: '{"stolen":true}' }
          })
        );
        expect(sqlState(error)).toBe(REFUSED);
      });

      it.each([
        [
          'create with its id',
          () =>
            scoped.forUser(a.id).note.create({
              data: {
                id: b.noteIds[1],
                user_id: a.id,
                title_encrypted: 'x',
                content_encrypted: 'x'
              }
            })
        ],
        [
          'idempotency key already stored by it',
          () =>
            scoped.forUser(a.id).idempotencyKey.upsert({
              where: { key: b.liveKey },
              create: {
                key: b.liveKey,
                user_id: a.id,
                method: 'POST',
                path: '/x',
                response_status: 200,
                response_body: '{}',
                expires_at: future(hours(1))
              },
              update: {}
            })
        ],
        [
          'share slug taken by it',
          () =>
            scoped.forUser(a.id).sharedSnapshot.create({
              data: {
                user_id: a.id,
                slug: b.liveSlug,
                payload_encrypted: 'x',
                owner_key_wrapped: 'x'
              }
            })
        ]
      ])('is a unique violation: %s', async (_name, write) => {
        expect(prismaCode(await rejection(write))).toBe('P2002');
      });
    });
  });

  describe('the context and the connection pool', () => {
    let a: SeededAccount;
    let b: SeededAccount;
    beforeAll(async () => {
      a = await seedAccount(owner, 'pool-a');
      b = await seedAccount(owner, 'pool-b');
    });

    it('is gone once the operation is over, on every pooled connection', async () => {
      await Promise.all(Array.from({ length: 30 }, () => scoped.forUser(a.id).note.count()));
      const leftovers = await Promise.all(
        Array.from(
          { length: 30 },
          () =>
            plain.$queryRaw<{ kind: string | null; value: string | null }[]>`
            SELECT current_setting('reapps.ctx_kind', true) AS kind,
                   current_setting('reapps.ctx_value', true) AS value`
        )
      );
      expect(leftovers.every(([row]) => !row.kind && !row.value)).toBe(true);
    });

    it('never crosses between accounts under concurrency', async () => {
      const accounts = [a, b];
      const work: Promise<boolean>[] = [];
      for (let i = 0; i < 300; i += 1) {
        const account = accounts[i % 2];
        const db = scoped.forUser(account.id);
        if (i % 3 === 0) {
          work.push(
            db.note
              .findMany()
              .then((rows) => rows.length === 5 && rows.every((row) => row.user_id === account.id))
          );
        } else if (i % 3 === 1) {
          work.push(
            db.$queryRaw<
              { value: string }[]
            >`SELECT current_setting('reapps.ctx_value', true) AS value`.then(
              ([row]) => row.value === account.id
            )
          );
        } else {
          work.push(
            db.transaction(async (tx) => {
              const tasks = await tx.task.findMany();
              const [row] = await tx.$queryRaw<{ value: string }[]>`
                SELECT current_setting('reapps.ctx_value', true) AS value`;
              return (
                tasks.length === 3 &&
                tasks.every((task) => task.user_id === account.id) &&
                row.value === account.id
              );
            })
          );
        }
        // Plain queries interleaved with the scoped ones must keep failing.
        if (i % 25 === 0) {
          work.push(
            plain.note.count().then(
              () => false,
              (error: unknown) => sqlState(error) === REFUSED
            )
          );
        }
      }
      const results = await Promise.all(work);
      expect(results.filter((ok) => !ok)).toHaveLength(0);
    });

    it('waits for a pooled connection instead of failing (limits of the per-operation transaction)', async () => {
      // 60 statements of 100 ms on a pool of 10: over 500 ms of queueing each.
      // With the limits of an interactive transaction this would start failing
      // once a statement waits longer than 2 s for a connection.
      const results = await Promise.allSettled(
        Array.from(
          { length: 60 },
          () => scoped.forUser(a.id).$queryRaw`SELECT 1 AS ok FROM pg_sleep(0.1)`
        )
      );
      expect(results.filter((result) => result.status === 'rejected')).toHaveLength(0);
    });
  });

  describe('transaction(fn)', () => {
    let a: SeededAccount;
    let b: SeededAccount;
    beforeAll(async () => {
      a = await seedAccount(owner, 'tx-a');
      b = await seedAccount(owner, 'tx-b');
    });

    it('keeps one context and one database transaction for all its statements', async () => {
      const result = await scoped.forUser(a.id).transaction(async (tx) => {
        const [first] = await tx.$queryRaw<{ txid: string; kind: string }[]>`
          SELECT txid_current()::text AS txid, current_setting('reapps.ctx_kind', true) AS kind`;
        const notes = await tx.note.findMany();
        const [lock] = await tx.$queryRaw<{ acquired: boolean; txid: string }[]>`
          SELECT pg_try_advisory_xact_lock(1380274242::int, 1347634248::int) AS acquired,
                 txid_current()::text AS txid`;
        return {
          first,
          lock,
          own: notes.every((note) => note.user_id === a.id),
          notes: notes.length
        };
      });
      expect(result.first.kind).toBe('user');
      expect(result.lock).toEqual({ acquired: true, txid: result.first.txid });
      expect(result).toMatchObject({ own: true, notes: 5 });
    });

    it('rolls everything back when the callback throws', async () => {
      const before = await owner.note.count({ where: { user_id: a.id } });
      await expect(
        scoped.forUser(a.id).transaction(async (tx) => {
          await tx.note.create({
            data: { user_id: a.id, title_encrypted: 'gone', content_encrypted: 'x' }
          });
          throw new Error('boom');
        })
      ).rejects.toThrow('boom');
      expect(await owner.note.count({ where: { user_id: a.id } })).toBe(before);
    });

    it('rolls an own write back when a later statement is refused', async () => {
      const before = await owner.note.count({ where: { user_id: a.id } });
      const error = await rejection(() =>
        scoped.forUser(a.id).transaction(async (tx) => {
          await tx.note.create({
            data: { user_id: a.id, title_encrypted: 'gone', content_encrypted: 'x' }
          });
          await tx.note.create({
            data: { user_id: b.id, title_encrypted: 'x', content_encrypted: 'x' }
          });
        })
      );
      expect(sqlState(error)).toBe(REFUSED);
      expect(await owner.note.count({ where: { user_id: a.id } })).toBe(before);
    });

    it('keeps the 5 s limit of an interactive transaction, not the longer one of single operations', async () => {
      const error = await rejection(() =>
        scoped.forUser(a.id).transaction(async (tx) => {
          await tx.$queryRaw`SELECT 1 AS ok FROM pg_sleep(5.5)`;
          return tx.note.count();
        })
      );
      expect(prismaCode(error)).toBe('P2028');
    }, 20_000);

    it('takes its limits from the options when given', async () => {
      const sleepOneSecond = (timeout: number) =>
        scoped.forUser(a.id).transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT 1 AS ok FROM pg_sleep(1)`;
            return tx.note.count();
          },
          { timeout }
        );
      expect(prismaCode(await rejection(() => sleepOneSecond(500)))).toBe('P2028');
      expect(await sleepOneSecond(4_000)).toBe(5);
    }, 20_000);
  });

  describe('the narrow contexts', () => {
    let a: SeededAccount;
    let b: SeededAccount;
    beforeAll(async () => {
      a = await seedAccount(owner, 'narrow-a');
      b = await seedAccount(owner, 'narrow-b');
    });

    // The narrow clients are typed with their one model; the tests reach past
    // the type to prove the database refuses the rest as well.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const untyped = (client: unknown) => client as any;

    describe('forLogin(username)', () => {
      it('shows the account with that name and no other row of any table', async () => {
        const db = scoped.forLogin(a.username);
        expect((await db.user.findUnique({ where: { username: a.username } }))?.id).toBe(a.id);
        expect(await db.user.findUnique({ where: { username: b.username } })).toBeNull();
        expect(await db.user.findMany()).toHaveLength(1);
        for (const model of MODELS.filter((name) => name !== 'user')) {
          expect(await delegate(untyped(db), model).findMany(), model).toEqual([]);
        }
      });

      it('cannot change or delete the account it sees', async () => {
        const db = untyped(scoped.forLogin(a.username));
        expect(
          prismaCode(
            await rejection(() =>
              db.user.update({ where: { id: a.id }, data: { last_login_at: new Date() } })
            )
          )
        ).toBe('P2025');
        expect(await db.user.deleteMany({})).toEqual({ count: 0 });
      });

      it('registers an account under that name only, and the new account continues as itself', async () => {
        const username = `carol-${randomUUID().slice(0, 8)}`;
        const row = { password_hash: 'x', master_key_encrypted: 'x' };
        const other = await rejection(() =>
          scoped.forLogin(username).user.create({ data: { ...row, username: `${username}-other` } })
        );
        expect(sqlState(other)).toBe(REFUSED);

        const carol = await scoped.forLogin(username).user.create({ data: { ...row, username } });
        expect(carol.username).toBe(username);
        const taken = await rejection(() =>
          scoped.forLogin(username).user.create({ data: { ...row, username } })
        );
        expect(prismaCode(taken)).toBe('P2002');

        const list = await scoped.forUser(carol.id).taskList.create({
          data: { user_id: carol.id, name_encrypted: 'default', is_default: true }
        });
        expect(list.user_id).toBe(carol.id);
      });
    });

    describe('forRefreshToken(token)', () => {
      it('shows the row of that token, read-only, and nothing else', async () => {
        const db = scoped.forRefreshToken(a.token);
        expect((await db.refreshToken.findUnique({ where: { token: a.token } }))?.user_id).toBe(
          a.id
        );
        expect(await db.refreshToken.findUnique({ where: { token: b.token } })).toBeNull();
        expect(await db.refreshToken.findMany()).toHaveLength(1);
        expect(await untyped(db).refreshToken.updateMany({ data: { is_revoked: true } })).toEqual({
          count: 0
        });
        expect(await untyped(db).refreshToken.deleteMany({})).toEqual({ count: 0 });
        for (const model of MODELS.filter((name) => name !== 'refreshToken')) {
          expect(await delegate(untyped(db), model).findMany(), model).toEqual([]);
        }
      });

      it('cannot join the account row, which is why refresh reads it as the account', async () => {
        const row = await untyped(scoped.forRefreshToken(a.token)).refreshToken.findUnique({
          where: { token: a.token },
          include: { user: true }
        });
        expect(row.user).toBeNull();
        expect(
          (await scoped.forUser(row.user_id).user.findUnique({ where: { id: row.user_id } }))?.id
        ).toBe(a.id);
      });
    });

    describe('forShareSlug(slug)', () => {
      it('shows the share with that slug and counts its access, nothing else', async () => {
        const db = scoped.forShareSlug(a.liveSlug);
        expect((await db.sharedSnapshot.findUnique({ where: { slug: a.liveSlug } }))?.user_id).toBe(
          a.id
        );
        expect(await db.sharedSnapshot.findUnique({ where: { slug: b.liveSlug } })).toBeNull();
        expect(await db.sharedSnapshot.findMany()).toHaveLength(1);

        const counted = await db.$queryRaw<{ access_count: number }[]>`
          UPDATE "SharedSnapshot" SET access_count = access_count + 1, last_accessed_at = NOW()
          WHERE slug = ${a.liveSlug} AND revoked_at IS NULL RETURNING access_count`;
        expect(counted).toEqual([{ access_count: 1 }]);
        const other = await db.$queryRaw<{ access_count: number }[]>`
          UPDATE "SharedSnapshot" SET access_count = access_count + 1
          WHERE slug = ${b.liveSlug} RETURNING access_count`;
        expect(other).toEqual([]);

        expect(await untyped(db).sharedSnapshot.deleteMany({})).toEqual({ count: 0 });
        for (const model of MODELS.filter((name) => name !== 'sharedSnapshot')) {
          expect(await delegate(untyped(db), model).findMany(), model).toEqual([]);
        }
      });
    });

    describe("forJob('push')", () => {
      it('reads due schedules of every account with their subscriptions, under the advisory lock', async () => {
        const due = await scoped.forJob('push').transaction(async (tx) => {
          const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`
            SELECT pg_try_advisory_xact_lock(1380274242::int, 1347634248::int) AS acquired`;
          if (lock?.acquired !== true) return [];
          return tx.$queryRaw<{ id: string; endpoint: string }[]>`
            SELECT ps.id, s.endpoint FROM "PushSchedule" ps
            INNER JOIN "UserWebPushSubscription" s ON s.id = ps.subscription_id
            WHERE ps.sent_at IS NULL AND ps.fire_at <= NOW() AND ps.failure_count < 3 AND s.is_active = true`;
        });
        const byId = new Map(due.map((row) => [row.id, row.endpoint]));
        expect(byId.get(a.dueScheduleId)).toBe(a.endpoint);
        expect(byId.get(b.dueScheduleId)).toBe(b.endpoint);
      });

      it('marks schedules, deactivates subscriptions and purges old sent rows', async () => {
        const db = scoped.forJob('push');
        expect(
          (
            await db.pushSchedule.update({
              where: { id: a.dueScheduleId },
              data: { sent_at: new Date() }
            })
          ).sent_at
        ).not.toBeNull();

        const parked = await db.transaction(async (tx) => {
          const subscription = await tx.userWebPushSubscription.update({
            where: { id: b.subscriptionId },
            data: { is_active: false }
          });
          const schedules = await tx.pushSchedule.updateMany({
            where: { subscription_id: b.subscriptionId, sent_at: null },
            data: { failed_at: new Date(), failure_count: 3 }
          });
          return { active: subscription.is_active, schedules: schedules.count };
        });
        expect(parked).toEqual({ active: false, schedules: 2 });

        await db.pushSchedule.deleteMany({
          where: { sent_at: { not: null, lt: past(hours(168)) } }
        });
        expect(
          await owner.pushSchedule.count({
            where: { id: { in: [a.oldSentScheduleId, b.oldSentScheduleId] } }
          })
        ).toBe(0);
      });

      it('sees no other table and cannot add a subscription', async () => {
        const db = untyped(scoped.forJob('push'));
        for (const model of MODELS.filter(
          (name) => name !== 'pushSchedule' && name !== 'userWebPushSubscription'
        )) {
          expect(await delegate(db, model).findMany(), model).toEqual([]);
        }
        const error = await rejection(() =>
          db.userWebPushSubscription.create({
            data: {
              user_id: a.id,
              endpoint: `https://example.test/${randomUUID()}`,
              keys_encrypted: '{}'
            }
          })
        );
        expect(sqlState(error)).toBe(REFUSED);
        expect(isRowSecurityDenied(error)).toBe(true);
      });
    });

    describe("forJob('cleanup')", () => {
      it('deletes expired idempotency keys of every account and leaves the live ones, even without a filter', async () => {
        await scoped.forJob('cleanup').idempotencyKey.deleteMany({});
        const left = await owner.idempotencyKey.findMany({
          where: { user_id: { in: [a.id, b.id] } },
          select: { key: true }
        });
        expect(left.map((row) => row.key).sort()).toEqual([a.liveKey, b.liveKey].sort());
      });

      it('deletes expired shares and shares revoked over 24 hours ago, and leaves the rest', async () => {
        await scoped.forJob('cleanup').sharedSnapshot.deleteMany({});
        const left = await owner.sharedSnapshot.findMany({
          where: { user_id: { in: [a.id, b.id] } },
          select: { slug: true }
        });
        expect(left.map((row) => row.slug).sort()).toEqual(
          [a.liveSlug, a.freshRevokedSlug, b.liveSlug, b.freshRevokedSlug].sort()
        );
      });

      it('sees no other table', async () => {
        const db = untyped(scoped.forJob('cleanup'));
        for (const model of MODELS.filter(
          (name) => name !== 'idempotencyKey' && name !== 'sharedSnapshot'
        )) {
          expect(await delegate(db, model).findMany(), model).toEqual([]);
        }
      });
    });

    it('a job the policies do not know sees nothing', async () => {
      const db = untyped(scoped.forJob('other' as never));
      for (const model of MODELS) {
        expect(await delegate(db, model).findMany(), model).toEqual([]);
      }
    });
  });

  describe('deleting an account', () => {
    it('removes every row of that account and not one row of another', async () => {
      const leaving = await seedAccount(owner, 'leaving');
      const staying = await seedAccount(owner, 'staying');
      const before = Object.fromEntries(
        await Promise.all(
          MODELS.map(async (model) => [model, await truthCount(model, staying)] as const)
        )
      );

      const foreign = await rejection(() =>
        scoped.forUser(leaving.id).user.delete({ where: { id: staying.id } })
      );
      expect(prismaCode(foreign)).toBe('P2025');

      await scoped.forUser(leaving.id).user.delete({ where: { id: leaving.id } });

      for (const model of MODELS) {
        expect(await truthCount(model, leaving), model).toBe(0);
        expect(await truthCount(model, staying), model).toBe(before[model]);
      }
    });
  });
});
