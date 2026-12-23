import { listPersonalFolders } from '#disk/starting-places';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-host-places-'));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

it('starts from a person’s home and Pictures, but not a system service’s home', async () => {
  const home = path.join(makeTempDir(), 'Users', 'alice');
  const pictures = path.join(home, 'Pictures');
  mkdirSync(pictures, { recursive: true });
  expect(await listPersonalFolders(home)).toEqual([
    { name: 'alice', path: home },
    { name: 'Pictures', path: pictures },
  ]);
  expect(await listPersonalFolders(makeTempDir())).toEqual([]);
});
