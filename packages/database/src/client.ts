import { PrismaClient } from './generated/prisma/client.js';
import { PrismaPg } from '@prisma/adapter-pg';
import { createLogger } from '@reborn/utils';
import './env'; // Load environment variables

const logger = createLogger('Database');

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL
});

/**
 * Limits of the transaction every scoped operation runs in (see scoped.ts).
 * Prisma's defaults (2 s to get a pooled connection, 5 s to finish) are meant
 * for interactive transactions. Applied to every query they turn a busy pool
 * into errors, where a plain query simply waits its turn, and they refuse to
 * commit a statement that took longer than 5 s. The timeout does not cancel a
 * running statement, so a short one protects nothing.
 */
const OPERATION_TRANSACTION_LIMITS = { maxWait: 30_000, timeout: 60_000 };

/**
 * The plain client. Not exported from the package: applications use the scoped
 * clients in scoped.ts, which declare who a query acts for. Inside the package
 * it is for scoped.ts and the catalog read in role-status.ts only.
 */
export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({ adapter, transactionOptions: OPERATION_TRANSACTION_LIMITS });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}

// Graceful shutdown
process.on('beforeExit', async () => {
  logger.info('Disconnecting from database...');
  await prisma.$disconnect();
});
