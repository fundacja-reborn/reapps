import { defineConfig, env } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations'
  },
  datasource: {
    // Migrations, `db:studio` and the shadow database need the owner of the
    // schema. The applications connect as a runtime role without those rights
    // (DATABASE_URL); when no separate owner URL is set, both are the same role.
    url: process.env.DATABASE_MIGRATION_URL || env('DATABASE_URL')
  }
});
