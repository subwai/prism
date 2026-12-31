import { moveWithoutReplacing } from '@prism/fs-native';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';

// These tests do real disk work, which takes well under a second on an idle computer. On Windows in
// CI, where Rust compiles at the same time, it has taken over 5 seconds, Vitest's own limit.
vi.setConfig({ testTimeout: 30_000 });

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'prism-fs-native-'));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  return root;
}

function errorCode(error: unknown) {
  return (error as NodeJS.ErrnoException).code;
}

test('two writers racing on the same target file never overwrite each other', async () => {
  const root = await fixture();
  const rounds = 50;

  for (let round = 0; round < rounds; round += 1) {
    const first = path.join(root, `a-${round}.jpg`);
    const second = path.join(root, `b-${round}.jpg`);
    const target = path.join(root, `target-${round}.jpg`);
    await Promise.all([writeFile(first, `a-${round}`), writeFile(second, `b-${round}`)]);

    const [firstResult, secondResult] = await Promise.allSettled([
      moveWithoutReplacing(first, target),
      moveWithoutReplacing(second, target),
    ]);

    if (firstResult.status === 'fulfilled') {
      expect(secondResult.status).toBe('rejected');
      expect(errorCode((secondResult as PromiseRejectedResult).reason)).toBe('EEXIST');
      await expect(readFile(target, 'utf8')).resolves.toBe(`a-${round}`);
      await expect(readFile(second, 'utf8')).resolves.toBe(`b-${round}`);
      await expect(lstat(first)).rejects.toThrow();
    } else {
      expect(errorCode(firstResult.reason)).toBe('EEXIST');
      expect(secondResult.status).toBe('fulfilled');
      await expect(readFile(target, 'utf8')).resolves.toBe(`b-${round}`);
      await expect(readFile(first, 'utf8')).resolves.toBe(`a-${round}`);
      await expect(lstat(second)).rejects.toThrow();
    }
  }
});

test('two writers racing on the same target folder never overwrite each other', async () => {
  const root = await fixture();
  const rounds = 40;

  for (let round = 0; round < rounds; round += 1) {
    const first = path.join(root, `dir-a-${round}`);
    const second = path.join(root, `dir-b-${round}`);
    const target = path.join(root, `dir-target-${round}`);
    await Promise.all([mkdir(first), mkdir(second)]);
    await Promise.all([
      writeFile(path.join(first, 'item.txt'), `a-${round}`),
      writeFile(path.join(second, 'item.txt'), `b-${round}`),
    ]);

    const [firstResult, secondResult] = await Promise.allSettled([
      moveWithoutReplacing(first, target),
      moveWithoutReplacing(second, target),
    ]);

    if (firstResult.status === 'fulfilled') {
      expect(secondResult.status).toBe('rejected');
      expect(errorCode((secondResult as PromiseRejectedResult).reason)).toBe('EEXIST');
      await expect(readFile(path.join(target, 'item.txt'), 'utf8')).resolves.toBe(`a-${round}`);
      await expect(readFile(path.join(second, 'item.txt'), 'utf8')).resolves.toBe(`b-${round}`);
      await expect(lstat(first)).rejects.toThrow();
    } else {
      expect(errorCode(firstResult.reason)).toBe('EEXIST');
      expect(secondResult.status).toBe('fulfilled');
      await expect(readFile(path.join(target, 'item.txt'), 'utf8')).resolves.toBe(`b-${round}`);
      await expect(readFile(path.join(first, 'item.txt'), 'utf8')).resolves.toBe(`a-${round}`);
      await expect(lstat(second)).rejects.toThrow();
    }
  }
});
