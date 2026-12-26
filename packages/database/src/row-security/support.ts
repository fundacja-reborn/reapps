/**
 * Support for the Row Level Security integration suite: a throwaway database
 * with the schema and its policies (from the migrations), the policies still
 * planned for the remaining tables (./planned-policies.sql) and a runtime role
 * that is neither a superuser nor the owner - what the applications connect as.
 *
 * `DATABASE_TEST_URL` is an owner (superuser) URL of a PostgreSQL server the
 * suite may create a database and a role on. The suite never touches another
 * database of that server and removes what it created.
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
const PLANNED_POLICIES = join(here, 'planned-policies.sql');

export interface TestDatabase {
  /** Owner URL of the throwaway database: seeding and ground truth. */
  ownerUrl: string;
  /** Runtime role URL: what the code under test connects with. */
  appUrl: string;
  /** Name of the runtime role. */
  appRole: string;
  /** The same server and database as `ownerUrl`, as another role. */
  urlFor(role: string, password: string): string;
  /** Roles a test created on the server; dropped together with the database. */
  extraRoles: string[];
  /** Tables the migrations alone put under row security, before the planned policies. */
  securedByMigrations: string[];
  drop(): Promise<void>;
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

export async function createTestDatabase(): Promise<TestDatabase> {
  if (!DATABASE_TEST_URL) throw new Error('DATABASE_TEST_URL is not set');
  const serverUrl = DATABASE_TEST_URL;

  const suffix = randomBytes(6).toString('hex');
  const database = `reborn_rls_test_${suffix}`;
  const appRole = `reapps_test_${suffix}`;
  const appPassword = randomBytes(12).toString('hex');
  const extraRoles: string[] = [];

  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(database)}`);
  } finally {
    await admin.end();
  }

  const ownerUrl = withDatabase(serverUrl, database);
  const appUrl = withDatabase(serverUrl, database, appRole, appPassword);
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  let securedByMigrations: string[];
  try {
    for (const file of migrationFiles()) {
      await owner.query(readFileSync(file, 'utf8'));
    }
    const secured = await owner.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
         AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid)
       ORDER BY c.relname`
    );
    securedByMigrations = secured.rows.map((row) => row.relname);
    await owner.query(readFileSync(PLANNED_POLICIES, 'utf8'));
  } finally {
    await owner.end();
  }
  // The runtime role is set up the way a deployment does it: after the migrations.
  await provisionAppRole({ ownerUrl, appUrl });

  return {
    ownerUrl,
    appUrl,
    appRole,
    urlFor: (role, password) => withDatabase(serverUrl, database, role, password),
    extraRoles,
    securedByMigrations,
    async drop() {
      const cleanup = new pg.Client({ connectionString: serverUrl });
      await cleanup.connect();
      try {
        await cleanup.query(
          `DROP DATABASE IF EXISTS ${cleanup.escapeIdentifier(database)} WITH (FORCE)`
        );
        for (const role of [appRole, ...extraRoles]) {
          await cleanup.query(`DROP ROLE IF EXISTS ${cleanup.escapeIdentifier(role)}`);
        }
      } finally {
        await cleanup.end();
      }
    }
  };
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

/**
 * Tables whose policies a migration already ships (the content tables). The
 * rest gets them from ./planned-policies.sql until the next migration.
 */
export const TABLES_SECURED_BY_MIGRATIONS = [
  'Folder',
  'Note',
  'NoteVersion',
  'SavedSearch',
  'SubTask',
  'Tag',
  'Task',
  'TaskList',
  'UserSettings'
] as const;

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
