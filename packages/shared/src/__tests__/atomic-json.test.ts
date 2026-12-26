import { writeJsonAtomic, type WriteJsonAtomicOptions, writeJsonAtomicSync } from '#atomic-json';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, onTestFinished, test } from 'vitest';

function createTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-atomic-json-'));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

const VARIANTS = [
  ['writeJsonAtomic', writeJsonAtomic],
  [
    'writeJsonAtomicSync',
    (filePath: string, value: unknown, options?: WriteJsonAtomicOptions) =>
      Promise.resolve().then(() => writeJsonAtomicSync(filePath, value, options)),
  ],
] as const;

describe.each(VARIANTS)('%s', (_name, writeJson) => {
  test('creates missing parent directories, writes pretty JSON, and leaves no stray temp files', async () => {
    const target = path.join(createTempDir(), 'nested', 'state.json');

    await writeJson(target, { count: 2, ok: true });

    expect(readFileSync(target, 'utf8')).toBe('{\n  "count": 2,\n  "ok": true\n}\n');
    expect(readdirSync(path.dirname(target))).toEqual(['state.json']);
  });

  test('writes compact JSON when pretty is false and overwrites existing files cleanly', async () => {
    const dir = createTempDir();
    const target = path.join(dir, 'pins.json');

    await writeJson(target, { step: 1 });
    await writeJson(target, { step: 2 }, { pretty: false });

    expect(readFileSync(target, 'utf8')).toBe('{"step":2}');
    expect(readdirSync(dir)).toEqual(['pins.json']);
  });

  test.skipIf(process.platform === 'win32')('sets mode 0o600 when private is true', async () => {
    const target = path.join(createTempDir(), 'secret.json');

    await writeJson(target, { token: 'abc' }, { private: true });

    // oxlint-disable-next-line no-bitwise -- POSIX mode bits mask permission flags.
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  test('removes the temp file when rename fails because the target is a non-empty directory', async () => {
    const dir = createTempDir();
    const target = path.join(dir, 'occupied.json');
    mkdirSync(target);
    writeFileSync(path.join(target, 'child'), 'keep', 'utf8');

    await expect(writeJson(target, { step: 1 })).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(['occupied.json']);
  });

  test('rejects when write cannot create parent directory or value is unserializable', async () => {
    const dir = createTempDir();
    const blocker = path.join(dir, 'file-not-dir');
    writeFileSync(blocker, 'x', 'utf8');

    await expect(writeJson(path.join(blocker, 'child.json'), { step: 1 })).rejects.toThrow();

    const uncreated = path.join(dir, 'never-created', 'bad.json');
    await expect(writeJson(uncreated, Symbol('unserializable'))).rejects.toThrow(TypeError);
    expect(existsSync(path.dirname(uncreated))).toBe(false);
  });
});
