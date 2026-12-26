/**
 * Support for the Row Level Security integration suites: a throwaway database
 * with the schema and its policies, both from the migrations alone, and a
 * runtime role that is neither a superuser nor the owner - what the
 * applications connect as.
 *
 * `DATABASE_TEST_URL` is an owner (superuser) URL of a PostgreSQL server the
 * suites may create databases and roles on. They never touch another database
 * of that server and remove what they created.
 *
 * In CI that server is the `postgres` service of the `main` job
 * (.github/workflows/ci.yml), which also sets `REQUIRE_DATABASE_TESTS=1` and
 * points `DATABASE_TEST_PG_TOOLS` at the client tools inside the service
 * container. Locally the suites run against a container (guideline 90).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { PrismaClient } from '../generated/prisma/client.js';
import { provisionAppRole } from '../provision-role';
import { databaseErrorState } from '../row-security-error';

export const DATABASE_TEST_URL = process.env.DATABASE_TEST_URL;

/** Set in CI: a missing database is then a failure, not a skipped suite. */
export const DATABASE_TESTS_REQUIRED = process.env.REQUIRE_DATABASE_TESTS === '1';

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = resolve(here, '../../prisma/migrations');

/** A database of its own on the test server, still empty. */
export interface EmptyDatabase {
  /** Owner URL of the throwaway database: seeding and ground truth. */
  ownerUrl: string;
  /** The same server and database as `ownerUrl`, as another role. */
  urlFor(role: string, password: string): string;
  /** Roles a test created on the server; dropped together with the database. */
  extraRoles: string[];
  drop(): Promise<void>;
}

export interface TestDatabase extends EmptyDatabase {
  /** Runtime role URL: what the code under test connects with. */
  appUrl: string;
  /** Name of the runtime role. */
  appRole: string;
}

function withDatabase(url: string, database: string, user?: string, password?: string): string {
  const next = new URL(url);
  next.pathname = `/${database}`;
  if (user !== undefined) next.username = encodeURIComponent(user);
  if (password !== undefined) next.password = encodeURIComponent(password);
  return next.toString();
}

/** Migration folders in the order `prisma migrate deploy` applies them. */
function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((entry) => statSync(join(MIGRATIONS_DIR, entry)).isDirectory())
    .sort()
    .map((entry) => join(MIGRATIONS_DIR, entry, 'migration.sql'));
}

/** A name no other run of the suites uses, for a database or a role. */
export const uniqueName = (prefix: string) => `${prefix}_${randomBytes(6).toString('hex')}`;

export async function createEmptyDatabase(): Promise<EmptyDatabase> {
  if (!DATABASE_TEST_URL) throw new Error('DATABASE_TEST_URL is not set');
  const serverUrl = DATABASE_TEST_URL;
  const database = uniqueName('reborn_rls_test');
  const extraRoles: string[] = [];

  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(database)}`);
  } finally {
    await admin.end();
  }

  return {
    ownerUrl: withDatabase(serverUrl, database),
    urlFor: (role, password) => withDatabase(serverUrl, database, role, password),
    extraRoles,
    async drop() {
      const cleanup = new pg.Client({ connectionString: serverUrl });
      await cleanup.connect();
      try {
        await cleanup.query(
          `DROP DATABASE IF EXISTS ${cleanup.escapeIdentifier(database)} WITH (FORCE)`
        );
        for (const role of extraRoles) {
          await cleanup.query(`DROP ROLE IF EXISTS ${cleanup.escapeIdentifier(role)}`);
        }
      } finally {
        await cleanup.end();
      }
    }
  };
}

/**
 * A database the way a deployment builds it: the migrations (schema, row
 * security and policies), then the runtime role.
 */
export async function createTestDatabase(): Promise<TestDatabase> {
  const database = await createEmptyDatabase();
  const appRole = uniqueName('reapps_test');
  const appUrl = database.urlFor(appRole, randomBytes(12).toString('hex'));
  database.extraRoles.push(appRole);

  const owner = new pg.Client({ connectionString: database.ownerUrl });
  await owner.connect();
  try {
    for (const file of migrationFiles()) {
      await owner.query(readFileSync(file, 'utf8'));
    }
  } finally {
    await owner.end();
  }
  await provisionAppRole({ ownerUrl: database.ownerUrl, appUrl });

  return { ...database, appUrl, appRole };
}

/** Row security state of every application table, read as the owner. */
export function readTableSecurity(owner: PrismaClient) {
  return owner.$queryRaw<{ relname: string; relrowsecurity: boolean; policies: number }[]>`
    SELECT c.relname, c.relrowsecurity,
           (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
    ORDER BY c.relname`;
}

/** What the role of this connection is allowed to be. */
export async function readCurrentRole(client: PrismaClient) {
  const [role] = await client.$queryRaw<
    { name: string; rolsuper: boolean; rolbypassrls: boolean; owned: number }[]
  >`
    SELECT current_user::text AS name, r.rolsuper, r.rolbypassrls,
           (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned
    FROM pg_roles r WHERE r.rolname = current_user`;
  return role;
}

/** Tables `role` may read although they are not under row security. */
export async function readGrantsWithoutRowSecurity(owner: PrismaClient, role: string) {
  const rows = await owner.$queryRaw<{ relname: string }[]>`
    SELECT c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
      AND has_table_privilege(${role}, c.oid, 'SELECT, INSERT, UPDATE, DELETE')
    ORDER BY c.relname`;
  return rows.map((row) => row.relname);
}

/** SQLSTATE of a database refusal, from both shapes Prisma 7 gives it. */
export const sqlState = databaseErrorState;

/** Prisma's own error code (P2002, P2025, ...), if any. */
export function prismaCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Runs `fn` and returns what it rejected with; fails the test when it resolves. */
export async function rejection(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the operation to be rejected, but it resolved');
}

export const MODELS = [
  'user',
  'userSession',
  'refreshToken',
  'recoveryCode',
  'twoFactorAuth',
  'userSettings',
  'userWebPushSubscription',
  'pushSchedule',
  'taskList',
  'task',
  'subTask',
  'folder',
  'note',
  'tag',
  'savedSearch',
  'noteVersion',
  'idempotencyKey',
  'sharedSnapshot'
] as const;
export type ModelName = (typeof MODELS)[number];

const HOUR = 3_600_000;
export const past = (ms: number) => new Date(Date.now() - ms);
export const future = (ms: number) => new Date(Date.now() + ms);
export const hours = (n: number) => n * HOUR;

/**
 * One account with rows in every table, written as the owner (no policies in
 * the way). Returns the ids the tests refer to.
 */
export async function seedAccount(owner: PrismaClient, label: string) {
  const id = randomUUID();
  const username = `${label}-${randomUUID().slice(0, 8)}`;
  await owner.user.create({
    data: { id, username, password_hash: 'argon2id$x', master_key_encrypted: 'iv:ct' }
  });
  const session = await owner.userSession.create({
    data: { user_id: id, expires_at: future(hours(1)) }
  });
  const token = `rt-${randomUUID()}`;
  await owner.refreshToken.create({
    data: {
      user_id: id,
      token,
      family_id: randomUUID(),
      expires_at: future(hours(1)),
      session_id: session.id
    }
  });
  await owner.recoveryCode.createMany({
    data: [
      { user_id: id, code_hash: 'h1' },
      { user_id: id, code_hash: 'h2' }
    ]
  });
  await owner.twoFactorAuth.create({
    data: { user_id: id, secret_encrypted: 'iv:ct', secret_server: 's' }
  });
  await owner.userSettings.create({
    data: { user_id: id, scope: 'shared', settings_encrypted: 'iv:ct' }
  });
  const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
  const subscription = await owner.userWebPushSubscription.create({
    data: { user_id: id, endpoint, keys_encrypted: '{"p256dh":"a","auth":"b"}' }
  });
  const dueSchedule = await owner.pushSchedule.create({
    data: {
      user_id: id,
      subscription_id: subscription.id,
      task_id: randomUUID(),
      fire_at: past(hours(1))
    }
  });
  await owner.pushSchedule.create({
    data: {
      user_id: id,
      subscription_id: subscription.id,
      task_id: randomUUID(),
      fire_at: future(hours(1))
    }
  });
  const oldSentSchedule = await owner.pushSchedule.create({
    data: {
      user_id: id,
      subscription_id: subscription.id,
      task_id: randomUUID(),
      fire_at: past(hours(240)),
      sent_at: past(hours(216))
    }
  });
  const list = await owner.taskList.create({
    data: { user_id: id, name_encrypted: 'iv:ct', is_default: true }
  });
  const taskIds: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    const task = await owner.task.create({
      data: {
        user_id: id,
        task_list_id: list.id,
        title_encrypted: 'iv:ct',
        metadata_encrypted: 'iv:ct',
        subTasks: { create: [{ name_encrypted: 'iv:ct' }, { name_encrypted: 'iv:ct' }] }
      }
    });
    taskIds.push(task.id);
  }
  const folder = await owner.folder.create({ data: { user_id: id, name_encrypted: 'iv:ct' } });
  const childFolder = await owner.folder.create({
    data: { user_id: id, name_encrypted: 'iv:ct', parent_id: folder.id }
  });
  const noteIds: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    const note = await owner.note.create({
      data: {
        user_id: id,
        title_encrypted: 'iv:ct',
        content_encrypted: 'iv:ct',
        folder_id: i < 2 ? folder.id : null,
        versions: {
          create: [{ user_id: id, title_encrypted: 'iv:ct', content_encrypted: 'iv:ct' }]
        }
      }
    });
    noteIds.push(note.id);
  }
  await owner.tag.createMany({
    data: [
      { user_id: id, name_encrypted: 'iv:tag1' },
      { user_id: id, name_encrypted: 'iv:tag2' }
    ]
  });
  await owner.savedSearch.create({
    data: { user_id: id, name_encrypted: 'iv:ct', query_encrypted: 'iv:ct', folder_id: folder.id }
  });
  const liveKey = randomUUID();
  const expiredKey = randomUUID();
  const keyRow = {
    user_id: id,
    method: 'POST',
    path: '/api/notes',
    response_status: 200,
    response_body: '{}'
  };
  await owner.idempotencyKey.createMany({
    data: [
      { ...keyRow, key: liveKey, expires_at: future(hours(1)) },
      { ...keyRow, key: expiredKey, expires_at: past(hours(1)) }
    ]
  });
  const slug = (prefix: string) => `${prefix}${randomUUID().replace(/-/g, '').slice(0, 15)}`;
  const shareRow = {
    user_id: id,
    snapshot_type: 'note',
    payload_encrypted: 'iv:ct',
    owner_key_wrapped: 'iv:ct'
  };
  const liveSlug = slug('s');
  const expiredSlug = slug('e');
  const longRevokedSlug = slug('r');
  const freshRevokedSlug = slug('f');
  await owner.sharedSnapshot.createMany({
    data: [
      { ...shareRow, slug: liveSlug },
      { ...shareRow, slug: expiredSlug, expires_at: past(hours(1)) },
      { ...shareRow, slug: longRevokedSlug, revoked_at: past(hours(30)) },
      { ...shareRow, slug: freshRevokedSlug, revoked_at: past(hours(1)) }
    ]
  });

  return {
    id,
    username,
    token,
    sessionId: session.id,
    endpoint,
    subscriptionId: subscription.id,
    dueScheduleId: dueSchedule.id,
    oldSentScheduleId: oldSentSchedule.id,
    listId: list.id,
    taskIds,
    folderId: folder.id,
    childFolderId: childFolder.id,
    noteIds,
    liveKey,
    expiredKey,
    liveSlug,
    expiredSlug,
    longRevokedSlug,
    freshRevokedSlug
  };
}
export type SeededAccount = Awaited<ReturnType<typeof seedAccount>>;

/** `where` selecting the rows of one account in any model (owner-side ground truth). */
export function ownedBy(model: ModelName, account: SeededAccount) {
  if (model === 'user') return { id: account.id };
  if (model === 'subTask') return { task: { user_id: account.id } };
  return { user_id: account.id };
}

export function belongsTo(
  model: ModelName,
  row: Record<string, unknown>,
  account: SeededAccount
): boolean {
  if (model === 'user') return row.id === account.id;
  if (model === 'subTask') return account.taskIds.includes(row.task_id as string);
  return row.user_id === account.id;
}
