/**
 * Refusals of the database under Row Level Security, as Prisma 7 reports them.
 *
 * PostgreSQL answers a write that a policy does not allow, a statement on a
 * table the role has no grant for, and a query without a declared context (see
 * `reapps_ctx` in the row security migration) with the same SQLSTATE, 42501.
 * Prisma passes it on in two shapes: a `DriverAdapterError` for model
 * operations (`cause.originalCode`) and a known request error P2010 for raw
 * queries (`meta.driverAdapterError.cause.originalCode`).
 */

/** SQLSTATE insufficient_privilege. */
const INSUFFICIENT_PRIVILEGE = '42501';

/** The message `reapps_ctx` raises; the migration and this constant must agree. */
const MISSING_CONTEXT_MESSAGE = 'reapps: query without a declared context';

interface DriverCause {
  originalCode?: unknown;
  originalMessage?: unknown;
}

function driverCause(error: unknown): DriverCause | undefined {
  const e = error as {
    cause?: DriverCause;
    meta?: { driverAdapterError?: { cause?: DriverCause } };
  } | null;
  if (typeof e !== 'object' || e === null) return undefined;
  if (typeof e.cause === 'object' && e.cause !== null && 'originalCode' in e.cause) return e.cause;
  return e.meta?.driverAdapterError?.cause ?? undefined;
}

/** SQLSTATE of a database error, from either shape; undefined for anything else. */
export function databaseErrorState(error: unknown): string | undefined {
  const code = driverCause(error)?.originalCode;
  return typeof code === 'string' ? code : undefined;
}

/**
 * The query reached the database without a declared context. That is a fault of
 * the server (a query that bypassed the scoped clients, or the mechanism itself
 * failing), never a property of the request.
 */
export function isMissingDatabaseContext(error: unknown): boolean {
  if (databaseErrorState(error) !== INSUFFICIENT_PRIVILEGE) return false;
  const message = driverCause(error)?.originalMessage;
  return typeof message === 'string' && message.includes(MISSING_CONTEXT_MESSAGE);
}

/**
 * The database refused the statement: a row security policy did not allow the
 * write, or the role has no grant on the table.
 *
 * For a route this is the database's way of saying "not yours". A write that
 * collides with a row of another account (an `upsert` on an id or a push
 * endpoint that account already uses) or points at a parent row the account
 * does not own ends here, because the route's own lookup cannot see rows of
 * other accounts any more.
 *
 * A query without a declared context is deliberately NOT a refusal in this
 * sense, although the database reports it with the same code: it is a server
 * fault and must stay a 500, so that clients treat it as transient.
 */
export function isRowSecurityDenied(error: unknown): boolean {
  return databaseErrorState(error) === INSUFFICIENT_PRIVILEGE && !isMissingDatabaseContext(error);
}
