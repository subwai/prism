import { defineConfig } from 'drizzle-kit';

/** Where `drizzle-kit generate` reads the outbox's schema, and writes its migrations. */
export default defineConfig({
  dialect: 'sqlite',
  out: './src/database/outbox/migrations',
  schema: './src/database/outbox/schema.ts',
});
