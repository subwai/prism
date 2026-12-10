import { listDirectory, volumeIdentity } from '@prism/fs-native';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'prism-fs-native-vol-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

test('returns a stable volumeId and rootFileId across repeated calls', async () => {
  const root = await fixture();
  const first = await volumeIdentity(root);
  await writeFile(path.join(root, 'photo.jpg'), 'pixels');
  const second = await volumeIdentity(root);

  expect(first).toEqual(second);
  expect(first.volumeId.length).toBeGreaterThan(0);
  expect(first.rootFileId).toMatch(/^\d+$/u);

  const info = await lstat(root, { bigint: true });
  expect(first.rootFileId).toBe(info.ino.toString());
  if (process.platform === 'darwin') {
    // Local macOS APFS/HFS+ volumes expose a persistent UUID via `getattrlist(ATTR_VOL_UUID)`.
    expect(first.volumeId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
    );
  }
});

test('returns the same volumeId and distinct rootFileIds for sibling folders', async () => {
  const root = await fixture();
  const alpha = path.join(root, 'alpha');
  const beta = path.join(root, 'beta');
  await Promise.all([mkdir(alpha), mkdir(beta)]);

  const [alphaId, betaId] = await Promise.all([volumeIdentity(alpha), volumeIdentity(beta)]);

  expect(alphaId.volumeId).toBe(betaId.volumeId);
  expect(alphaId.rootFileId).not.toBe(betaId.rootFileId);
});

test('matches the fileId reported by listDirectory for the same folder', async () => {
  const root = await fixture();
  const child = path.join(root, 'Library');
  await mkdir(child);

  const [entries, identity] = await Promise.all([listDirectory(root), volumeIdentity(child)]);
  const listed = entries.find((entry) => entry.name === 'Library');

  expect(listed).toBeDefined();
  if (listed?.fileId !== null) {
    expect(identity.rootFileId).toBe(listed?.fileId);
  }
});

test('rejects with ENOENT for a missing path', async () => {
  const root = await fixture();
  const missing = path.join(root, 'missing-library');

  await expect(volumeIdentity(missing)).rejects.toMatchObject({ code: 'ENOENT' });
});
