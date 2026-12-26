/**
 * @reborn/database
 *
 * Database client and utilities for Reborn Apps
 * Uses Prisma ORM with PostgreSQL
 */

// Scoped clients: every query declares who it acts for (see scoped.ts). The
// plain client is deliberately not exported.
export { forUser, forLogin, forRefreshToken, forShareSlug, forJob, pingDatabase } from './scoped';
export { getDatabaseRoleStatus, warnIfRowSecurityIsBypassed } from './role-status';
export type { DatabaseRoleStatus } from './role-status';
export { isRowSecurityDenied } from './row-security-error';
export type {
  UserDb,
  LoginDb,
  RefreshTokenDb,
  ShareSlugDb,
  PushJobDb,
  CleanupJobDb,
  DbTransaction,
  DatabaseJob,
  TransactionOptions
} from './scoped';

// Re-export everything from Prisma generated client
export * from './generated/prisma/client';

// Explicit re-exports for items that `export *` does not forward reliably
// (namespaces / certain class re-exports depending on TS module resolution)
export { Prisma, PrismaClient } from './generated/prisma/client';

// Idempotency key helpers
export { findIdempotencyKey, storeIdempotencyResponse, cleanupExpiredKeys } from './idempotency';

// Shared snapshot helpers (lazy cleanup of expired / revoked rows)
export { cleanupExpiredShares } from './share';
