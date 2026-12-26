// Load environment variables from root .env file
import { config } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Not `__dirname`: this file is also loaded as an ES module by `tsx` (the
// `db:*` scripts), and an entry with top-level await next to `__dirname` makes
// Node refuse the whole graph (ERR_AMBIGUOUS_MODULE_SYNTAX).
const here = dirname(fileURLToPath(import.meta.url));

// Load from root .env file
config({ path: resolve(here, '../../../.env') });

// Re-export for use in this package
export const DATABASE_URL = process.env.DATABASE_URL;
