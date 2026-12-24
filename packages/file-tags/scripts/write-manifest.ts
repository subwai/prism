import { copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Puts a `package.json` beside the compiled JavaScript that points at it, where this package's own
// points at the TypeScript source, and the README. See "Installing it elsewhere" there.

const packageFolder = path.join(import.meta.dirname, '..');
const installableFolder = path.join(packageFolder, 'out/installable');

const manifest: unknown = JSON.parse(
  await readFile(path.join(packageFolder, 'package.json'), 'utf8'),
);
if (typeof manifest !== 'object' || manifest === null) {
  throw new TypeError('package.json isn’t an object.');
}
const installableManifest = {
  ...manifest,
  // Only for working on the package, and with versions that only this repository can look up.
  devDependencies: undefined,
  // Not `internals`, which is Prism's own.
  exports: './dist/index.js',
  imports: { '#*': './dist/*.js' },
  scripts: undefined,
};
await writeFile(
  path.join(installableFolder, 'package.json'),
  `${JSON.stringify(installableManifest, null, 2)}\n`,
);
await copyFile(path.join(packageFolder, 'README.md'), path.join(installableFolder, 'README.md'));
