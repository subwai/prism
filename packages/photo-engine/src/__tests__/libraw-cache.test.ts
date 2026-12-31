import {
  extractNativeDependencyLines,
  fnv1a64,
  hasPrebuiltLibRaw,
  librawSourceHash,
  parseStamp,
} from '../../scripts/libraw-cache.ts';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'prism-libraw-cache-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe('libraw cache key helpers', () => {
  it('hashes LF and CRLF inputs identically', () => {
    expect(fnv1a64('a\r\nb\r\n')).toBe(fnv1a64('a\nb\n'));
    expect(fnv1a64('a\nb')).not.toBe(fnv1a64('a\nc'));
  });

  it('extracts only the C library lines so pure-Rust crates do not bust the LibRaw cache', () => {
    const base = [
      '[dependencies]',
      'libz-sys = { version = "=1.1.31", default-features = false, features = ["libc", "static"] }',
      'mozjpeg-sys = { version = "=2.2.3", default-features = false, features = ["parallel", "unwinding"] }',
      'napi = { workspace = true }',
    ].join('\n');
    const withExtraRust = `${base}\nrayon = "=1.10.0"\nserde = "=1.0.219"\n`;
    const withBumpedJpeg = base.replace('=2.2.3', '=2.2.4');

    expect(extractNativeDependencyLines(withExtraRust)).toBe(extractNativeDependencyLines(base));
    expect(extractNativeDependencyLines(withBumpedJpeg)).not.toBe(
      extractNativeDependencyLines(base),
    );
    expect(() => extractNativeDependencyLines('[dependencies]\nnapi = "1"\n')).toThrow();
  });

  it('parses stamp files written by build.rs', () => {
    expect(parseStamp('source=0123456789abcdef\r\ntarget=x86_64-pc-windows-msvc\r\n')).toEqual({
      source: '0123456789abcdef',
      target: 'x86_64-pc-windows-msvc',
    });
  });

  it('recognizes a complete prebuilt cache and rejects stale or partial ones', () => {
    const prebuiltRoot = makeTempDir();
    const sourceHash = librawSourceHash();
    const stamp = `source=${sourceHash}\ntarget=x86_64-pc-windows-msvc\nprofile=release\n`;

    mkdirSync(path.join(prebuiltRoot, 'include/libraw'), { recursive: true });
    mkdirSync(path.join(prebuiltRoot, 'include/internal'), { recursive: true });
    mkdirSync(path.join(prebuiltRoot, 'x86_64-pc-windows-msvc/release'), { recursive: true });
    writeFileSync(path.join(prebuiltRoot, 'include/libraw/libraw.h'), '// header');
    writeFileSync(
      path.join(prebuiltRoot, 'include/internal/libraw_internal_funcs.h'),
      '// internal',
    );
    writeFileSync(path.join(prebuiltRoot, 'x86_64-pc-windows-msvc/release/prism_libraw.lib'), '');
    writeFileSync(path.join(prebuiltRoot, 'x86_64-pc-windows-msvc/release/.stamp'), stamp);

    expect(hasPrebuiltLibRaw({ arch: 'x64', platform: 'win32', prebuiltRoot })).toBe(true);

    // macOS universal builds require both arm64 and x64 archives.
    expect(hasPrebuiltLibRaw({ arch: 'arm64', platform: 'darwin', prebuiltRoot })).toBe(false);

    // A stale stamp invalidates the cache.
    writeFileSync(
      path.join(prebuiltRoot, 'x86_64-pc-windows-msvc/release/.stamp'),
      'source=deadbeefdeadbeef\n',
    );
    expect(hasPrebuiltLibRaw({ arch: 'x64', platform: 'win32', prebuiltRoot })).toBe(false);
  });
});
