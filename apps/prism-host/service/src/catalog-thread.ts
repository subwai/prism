import { runCatalogThread } from '@prism/catalog';

// The catalog runs on its own threads, so its queries and change feeds never hold up the HTTP/2
// server's event loop.
runCatalogThread(import.meta.filename);
