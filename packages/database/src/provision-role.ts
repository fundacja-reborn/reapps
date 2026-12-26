/**
 * The runtime role of the applications: a database role that is neither a
 * superuser nor the owner of the tables, so Row Level Security applies to it.
 *
 * Migrations cannot create it: a role belongs to the whole database server,
 * not to this schema, and its password must not be in the repository. This
 * runs after `prisma migrate deploy`, as the owner, and is safe to repeat. The
 * role's name and password come from the URL the applications connect with
 * (`DATABASE_URL`), so there is one place to change a password.
 */
import pg from 'pg';

export interface RuntimeRole {
  role: string;
  password: string;
  schema: string;
}

export interface ProvisionOptions {
  /** Owner URL (`DATABASE_MIGRATION_URL`): creates the role and grants access. */
  ownerUrl: string | undefined;
  /** Runtime URL (`DATABASE_URL`): names the role and carries its password. */
  appUrl: string | undefined;
  log?: (message: string) => void;
}

export type ProvisionResult =
  | { status: 'skipped'; reason: string }
  | { status: 'provisioned'; role: string; created: boolean; tables: string[] };

/** What the role may do with the application tables. No TRUNCATE: row security does not cover it. */
const TABLE_PRIVILEGES = 'SELECT, INSERT, UPDATE, DELETE';
const ROLE_ATTRIBUTES = 'LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION';
/** Prisma's bookkeeping: the applications never read it. */
const MIGRATIONS_TABLE = '_prisma_migrations';

/** Role name, password and schema of a PostgreSQL connection URL. */
export function runtimeRoleFromUrl(url: string): RuntimeRole {
  const parsed = new URL(url);
  return {
    role: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    schema: parsed.searchParams.get('schema') ?? 'public'
  };
}

export async function provisionAppRole(options: ProvisionOptions): Promise<ProvisionResult> {
  const log = options.log ?? (() => undefined);
  const { ownerUrl, appUrl } = options;

  if (!ownerUrl || !appUrl || ownerUrl === appUrl) {
    return {
      status: 'skipped',
      reason:
        'DATABASE_MIGRATION_URL is not set (or equals DATABASE_URL): the applications connect as the owner and row security does not apply to them'
    };
  }

  const { role, password, schema } = runtimeRoleFromUrl(appUrl);
  if (!role || !password) {
    throw new Error('DATABASE_URL must name the runtime role and its password');
  }

  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const me = await client.query<{ name: string; rolsuper: boolean }>(
      'SELECT current_user::text AS name, rolsuper FROM pg_roles WHERE rolname = current_user'
    );
    if (me.rows[0].name === role) {
      return {
        status: 'skipped',
        reason: `DATABASE_URL and DATABASE_MIGRATION_URL name the same role ("${role}")`
      };
    }

    // Never demote an existing privileged role: a typo in DATABASE_URL must not
    // turn the owner or a superuser into the runtime role.
    const existing = await client.query<{ rolsuper: boolean; owns: boolean }>(
      `SELECT r.rolsuper,
              EXISTS (SELECT 1 FROM pg_class c WHERE c.relowner = r.oid) AS owns
       FROM pg_roles r WHERE r.rolname = $1`,
      [role]
    );
    const found = existing.rows[0];
    if (found && (found.rolsuper || found.owns)) {
      throw new Error(
        `Role "${role}" is a superuser or owns database objects: use a dedicated role for DATABASE_URL`
      );
    }

    const roleIdent = client.escapeIdentifier(role);
    const schemaIdent = client.escapeIdentifier(schema);

    await client.query('BEGIN');
    try {
      if (me.rows[0].rolsuper) {
        // Keep the password out of the server log, also when a statement fails.
        await client.query("SET LOCAL log_statement = 'none'");
        await client.query("SET LOCAL log_min_error_statement = 'panic'");
      }
      await client.query(
        `${found ? 'ALTER' : 'CREATE'} ROLE ${roleIdent} ${ROLE_ATTRIBUTES} PASSWORD ${client.escapeLiteral(password)}`
      );
      await client.query(`GRANT USAGE ON SCHEMA ${schemaIdent} TO ${roleIdent}`);

      const tables = await client.query<{ relname: string }>(
        `SELECT c.relname
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')
         ORDER BY c.relname`,
        [schema]
      );
      const granted: string[] = [];
      for (const { relname } of tables.rows) {
        const table = `${schemaIdent}.${client.escapeIdentifier(relname)}`;
        await client.query(`REVOKE ALL ON ${table} FROM ${roleIdent}`);
        if (relname !== MIGRATIONS_TABLE) {
          await client.query(`GRANT ${TABLE_PRIVILEGES} ON ${table} TO ${roleIdent}`);
          granted.push(relname);
        }
      }
      await client.query('COMMIT');

      log(
        `Runtime role "${role}" ${found ? 'updated' : 'created'}; access granted to ${granted.length} tables`
      );
      return { status: 'provisioned', role, created: !found, tables: granted };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  } finally {
    await client.end();
  }
}
