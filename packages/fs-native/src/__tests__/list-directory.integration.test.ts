import { type DirectoryEntry, listDirectory } from '@prism/fs-native';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

const execFileAsync = promisify(execFile);

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'prism-fs-native-list-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

function entryOf(entries: DirectoryEntry[], name: string) {
  const entry = entries.find((each) => each.name === name);
  if (!entry) {
    throw new Error(`Expected directory entry ${name}`);
  }
  return entry;
}

test.skipIf(process.platform === 'win32')('lists a named pipe as kind other', async () => {
  const root = await fixture();
  const pipe = path.join(root, 'events.fifo');
  await execFileAsync('mkfifo', [pipe]);

  const entry = entryOf(await listDirectory(root), 'events.fifo');
  expect(entry.kind).toBe('other');
  expect(entry.size).toBe(0);
  expect(entry.fileId).toMatch(/^\d+$/u);
});

test('lists large folders spanning multiple kernel batches', async () => {
  const root = await fixture();
  // 800 entries with ~40-char names exceed a single 64 KiB Windows directory-info buffer.
  const count = 800;
  const expectedNames: string[] = [];
  for (let index = 0; index < count; index += 1) {
    expectedNames.push(`IMG_${String(index).padStart(4, '0')}_batch_check_entry.jpg`);
  }
  await Promise.all(expectedNames.map((name) => writeFile(path.join(root, name), 'x')));

  const entries = await listDirectory(root);
  expect(entries).toHaveLength(count);
  expect(entries.map((entry) => entry.name).toSorted()).toEqual(expectedNames);
  expect(entries.every((entry) => entry.kind === 'file' && entry.size === 1)).toBe(true);
});
