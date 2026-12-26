/**
 * Scoped database clients: the only way the applications reach the database.
 *
 * Every query states who it acts for. A scoped client runs each operation in a
 * short transaction that first declares a context (a kind and a value, e.g.
 * `user` + the account id) and then runs the query. Row Level Security policies
 * read that context, so the database itself refuses rows of another account
 * even when a query forgets its `user_id` filter. The filters in the queries
 * stay: they are the first layer, this is the second.
 *
 * Why a transaction per operation: connections come from a pool, so the context
 * must not outlive the query. `set_config(..., true)` is transaction-local and
 * is gone on commit; a session-level setting would leak one account's context
 * into the next request on that connection.
 *
 * Why there is no plain client: a query without a context cannot be written.
 * The policies treat a missing context as an error, never as "no rows" - an
 * empty answer would be read by the clients as "the account has no data".
 */
import type { Prisma, PrismaClient } from './generated/prisma/client.js';
import { prisma as base } from './client';

/** What a query may act for. One kind and one value per transaction. */
type ContextKind = 'user' | 'login' | 'refresh_token' | 'share_slug' | 'job';

/** Cross-account background work, each limited by its own policies. */
export type DatabaseJob = 'push' | 'cleanup';

type ModelDelegates = Pick<PrismaClient, Uncapitalize<Prisma.ModelName>>;
type RawQueries = Pick<
  PrismaClient,
  '$queryRaw' | '$executeRaw' | '$queryRawUnsafe' | '$executeRawUnsafe'
>;

export interface TransactionOptions {
  /** Longest wait for a pooled connection, in ms. */
  maxWait?: number;
  /** Longest the transaction may stay open, in ms. */
  timeout?: number;
}

interface WithTransaction<Tx> {
  /**
   * Several operations in one transaction, all in this client's context. The
   * callback gets the transaction client: use it, not the outer client, or the
   * operation runs outside the transaction.
   */
  transaction<T>(fn: (tx: Tx) => Promise<T>, options?: TransactionOptions): Promise<T>;
}

/** The client inside `transaction(fn)` of an account-scoped client. */
export type DbTransaction = ModelDelegates & RawQueries;

/** Everything that belongs to one account. */
export type UserDb = ModelDelegates & RawQueries & WithTransaction<DbTransaction>;

/** Sign-in and registration: the account row with the given name. */
export type LoginDb = Pick<ModelDelegates, 'user'>;

/** Refresh and sign-out: the row of the presented refresh token. */
export type RefreshTokenDb = Pick<ModelDelegates, 'refreshToken'>;

/** Public read of one share: the row with the given slug. */
export type ShareSlugDb = Pick<ModelDelegates, 'sharedSnapshot'> & Pick<RawQueries, '$queryRaw'>;

type PushJobModels = Pick<ModelDelegates, 'pushSchedule' | 'userWebPushSubscription'>;

/** Push delivery: due schedules and their subscriptions, of every account. */
export type PushJobDb = PushJobModels &
  Pick<RawQueries, '$queryRaw'> &
  WithTransaction<PushJobModels & Pick<RawQueries, '$queryRaw'>>;

/** Lazy cleanup: expired idempotency keys and unreachable shares, of every account. */
export type CleanupJobDb = Pick<ModelDelegates, 'idempotencyKey' | 'sharedSnapshot'>;

/**
 * Prisma's own defaults for an interactive transaction. Named here because the
 * base client raises its defaults for the per-operation transaction (see
 * client.ts) and `transaction(fn)` should keep the limits it always had.
 */
const INTERACTIVE_TRANSACTION_DEFAULTS: Required<TransactionOptions> = {
  maxWait: 2_000,
  timeout: 5_000
};

type ContextRunner = Pick<PrismaClient, '$executeRaw'>;

function declareContext(client: ContextRunner, kind: ContextKind, value: string) {
  return client.$executeRaw`SELECT set_config('reapps.ctx_kind', ${kind}, true), set_config('reapps.ctx_value', ${value}, true)`;
}

function createScope(kind: ContextKind, value: string) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Database context "${kind}" needs a non-empty value`);
  }

  return base.$extends({
    name: 'reapps-row-security-context',
    query: {
      // Model operations and raw queries alike.
      async $allOperations({ args, query }) {
        const [, result] = await base.$transaction([
          declareContext(base, kind, value),
          query(args)
        ]);
        return result;
      }
    },
    client: {
      // `$transaction` of an extended client would run each statement through
      // `$allOperations` above, i.e. in its own transaction. This goes to the
      // base client instead and declares the context once.
      async transaction<T>(
        fn: (tx: Prisma.TransactionClient) => Promise<T>,
        options?: TransactionOptions
      ): Promise<T> {
        return base.$transaction(
          async (tx) => {
            await declareContext(tx, kind, value);
            return fn(tx);
          },
          { ...INTERACTIVE_TRANSACTION_DEFAULTS, ...options }
        );
      }
    }
  });
}

/** The rows of one account. Use after the access token named the account. */
export function forUser(userId: string): UserDb {
  return createScope('user', userId) as unknown as UserDb;
}

/**
 * The account row with this name, to read it or to create it. Once the row
 * names the account, continue with `forUser(account.id)`.
 */
export function forLogin(username: string): LoginDb {
  return createScope('login', username) as unknown as LoginDb;
}

/**
 * The row of this refresh token, read-only. It names the account; continue with
 * `forUser(row.user_id)`.
 */
export function forRefreshToken(token: string): RefreshTokenDb {
  return createScope('refresh_token', token) as unknown as RefreshTokenDb;
}

/** The share with this slug: read it and count the access. */
export function forShareSlug(slug: string): ShareSlugDb {
  return createScope('share_slug', slug) as unknown as ShareSlugDb;
}

/** Background work across accounts. */
export function forJob(job: 'push'): PushJobDb;
export function forJob(job: 'cleanup'): CleanupJobDb;
export function forJob(job: DatabaseJob): PushJobDb | CleanupJobDb {
  return createScope('job', job) as unknown as PushJobDb | CleanupJobDb;
}

/** Is the database reachable? Touches no table, so it needs no context. */
export async function pingDatabase(): Promise<void> {
  await base.$queryRaw`SELECT 1`;
}
