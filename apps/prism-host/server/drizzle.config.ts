import { defineConfig } from 'drizzle-kit';

/** Where `drizzle-kit generate` reads the host database's schema, and writes its migrations. */
export default defineConfig({
  dialect: 'sqlite',
  out: './src/database/migrations',
  schema: './src/database/schema.ts',
});
