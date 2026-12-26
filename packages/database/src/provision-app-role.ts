/**
 * Command-line entry of the runtime role provisioning (see provision-role.ts).
 * Runs after `prisma migrate deploy`: the container start command and
 * `pnpm db:provision-role` call it. Exits non-zero when the role could not be
 * set up, so a container does not start against a database it cannot use.
 */
import './env';
import { provisionAppRole } from './provision-role';

try {
  const result = await provisionAppRole({
    ownerUrl: process.env.DATABASE_MIGRATION_URL,
    appUrl: process.env.DATABASE_URL,
    log: (message) => console.log(`[database] ${message}`)
  });
  if (result.status === 'skipped') {
    console.log(`[database] Runtime role not provisioned: ${result.reason}`);
  }
} catch (error) {
  // The message only: a connection error object can carry the connection string.
  console.error(
    `[database] Runtime role provisioning failed: ${error instanceof Error ? error.message : String(error)}`
  );
  process.exit(1);
}
