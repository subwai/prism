import { defineConfig } from 'drizzle-kit';

/** Where `drizzle-kit generate` reads the packed thumbnail index's schema, and writes its migrations. */
export default defineConfig({
  dialect: 'sqlite',
  out: './src/thumbnails/pack/migrations',
  schema: './src/thumbnails/pack/schema.ts',
});
