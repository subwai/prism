import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Returns the Prism release being packaged: the root `package.json`'s version, which the host ships on. */
export function readPrismVersion(): string {
  const rootPackage = path.resolve(import.meta.dirname, '../../../package.json');
  return (JSON.parse(readFileSync(rootPackage, 'utf8')) as { version: string }).version;
}
