import { writeJsonAtomic, writeJsonAtomicSync } from '#atomic-json';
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

const onWindows = process.platform === 'win32';

function createTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-atomic-json-'));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

describe('writeJsonAtomic', () => {
  test('creates missing parent directories, writes pretty JSON, and leaves no stray temp files', async () => {
    const dir = createTempDir();
    const target = path.join(dir, 'nested', 'state.json');

    await writeJsonAtomic(target, { count: 2, ok: true });

    expect(readFileSync(target, 'utf8')).toBe('{\n  "count": 2,\n  "ok": true\n}\n');
    expect(readdirSync(path.dirname(target))).toEqual(['state.json']);
  });

  test('writes compact JSON when pretty is false and overwrites existing files cleanly', async () => {
    const dir = createTempDir();
    const target = path.join(dir, 'pins.json');

    await writeJsonAtomic(target, { step: 1 });
    await writeJsonAtomic(target, { step: 2 }, { pretty: false });

    expect(readFileSync(target, 'utf8')).toBe('{"step":2}');
    expect(readdirSync(dir)).toEqual(['pins.json']);
  });

  test.skipIf(onWindows)('sets mode 0o600 when private is true', async () => {
    const dir = createTempDir();
    const target = path.join(dir, 'secret.json');

    await writeJsonAtomic(target, { token: 'abc' }, { private: true });

    // oxlint-disable-next-line no-bitwise -- POSIX mode bits mask permission flags.
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  test('removes the temp file when rename fails because the target is a non-empty directory', async () => {
    const dir = createTempDir();
    const target = path.join(dir, 'occupied.json');
    mkdirSync(target);
    writeFileSync(path.join(target, 'child'), 'keep', 'utf8');

    await expect(writeJsonAtomic(target, { step: 1 })).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(['occupied.json']);
  });

  test('rejects when write cannot create parent directory or value is unserializable', async () => {
    const dir = createTempDir();
    const blocker = path.join(dir, 'file-not-dir');
    writeFileSync(blocker, 'x', 'utf8');

    await expect(writeJsonAtomic(path.join(blocker, 'child.json'), { step: 1 })).rejects.toThrow();

    const uncreated = path.join(dir, 'never-created', 'bad.json');
    await expect(writeJsonAtomic(uncreated, Symbol('unserializable'))).rejects.toThrow(TypeError);
    expect(existsSync(path.dirname(uncreated))).toBe(false);
  });
});

describe('writeJsonAtomicSync', () => {
  test('creates missing parent directories, writes pretty JSON, and leaves no stray temp files', () => {
    const dir = createTempDir();
    const target = path.join(dir, 'nested', 'config.json');

    writeJsonAtomicSync(target, { port: 8443 });

    expect(readFileSync(target, 'utf8')).toBe('{\n  "port": 8443\n}\n');
    expect(readdirSync(path.dirname(target))).toEqual(['config.json']);
  });

  test('writes compact JSON when pretty is false and overwrites existing files cleanly', () => {
    const dir = createTempDir();
    const target = path.join(dir, 'compact.json');

    writeJsonAtomicSync(target, { step: 1 });
    writeJsonAtomicSync(target, { step: 2 }, { pretty: false });

    expect(readFileSync(target, 'utf8')).toBe('{"step":2}');
    expect(readdirSync(dir)).toEqual(['compact.json']);
  });

  test.skipIf(onWindows)('sets mode 0o600 when private is true', () => {
    const dir = createTempDir();
    const target = path.join(dir, 'private.json');

    writeJsonAtomicSync(target, { secret: 'xyz' }, { private: true });

    // oxlint-disable-next-line no-bitwise -- POSIX mode bits mask permission flags.
    expect(statSync(target).mode & 0o777).toBe(0o600);
  });

  test('removes the temp file when rename fails because the target is a non-empty directory', () => {
    const dir = createTempDir();
    const target = path.join(dir, 'occupied.json');
    mkdirSync(target);
    writeFileSync(path.join(target, 'child'), 'keep', 'utf8');

    expect(() => writeJsonAtomicSync(target, { step: 1 })).toThrow();
    expect(readdirSync(dir)).toEqual(['occupied.json']);
  });

  test('throws without creating folders when value is unserializable', () => {
    const dir = createTempDir();
    const uncreated = path.join(dir, 'never-created', 'bad.json');

    expect(() => writeJsonAtomicSync(uncreated, Symbol('unserializable'))).toThrow(TypeError);
    expect(existsSync(path.dirname(uncreated))).toBe(false);
  });
});
