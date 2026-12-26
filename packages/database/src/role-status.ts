/**
 * Which database role the application runs as, and whether Row Level Security
 * applies to it. PostgreSQL exempts superusers, roles with BYPASSRLS and the
 * owner of a table from that table's policies, so an application connected as
 * such a role is protected by the `user_id` filters in its queries alone.
 */
import { createLogger } from '@reborn/utils';
import { prisma as base } from './client';

const logger = createLogger('Database');

export interface DatabaseRoleStatus {
  role: string;
  superuser: boolean;
  bypassRowSecurity: boolean;
  ownsTables: boolean;
}

/** Reads the catalog only: no application table, so no context is needed. */
export async function getDatabaseRoleStatus(): Promise<DatabaseRoleStatus> {
  const rows = await base.$queryRaw<
    { role: string; superuser: boolean; bypass: boolean; owns: boolean }[]
  >`
    SELECT r.rolname::text AS role, r.rolsuper AS superuser, r.rolbypassrls AS bypass,
           EXISTS (
             SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'p') AND c.relowner = r.oid
           ) AS owns
    FROM pg_roles r WHERE r.rolname = current_user`;
  const row = rows[0];
  return {
    role: row.role,
    superuser: row.superuser,
    bypassRowSecurity: row.bypass,
    ownsTables: row.owns
  };
}

/**
 * Logs one warning when the role the application connects as is exempt from
 * row security. Called once at server start; never rejects (a database that is
 * not up yet must not take the server down with it).
 */
export async function warnIfRowSecurityIsBypassed(): Promise<void> {
  try {
    const status = await getDatabaseRoleStatus();
    if (status.superuser || status.bypassRowSecurity || status.ownsTables) {
      logger.warn(
        `The application connects to the database as "${status.role}", which is exempt from Row Level Security ` +
          '(superuser, BYPASSRLS or owner of the tables). Account isolation then rests on the queries alone. ' +
          'Set DATABASE_MIGRATION_URL to the owner and DATABASE_URL to a dedicated runtime role: see "Database roles" in README.md.'
      );
    }
  } catch (error) {
    logger.debug('Could not read the database role status:', error);
  }
}
