import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const PREBUILT_ROOT = path.join(PACKAGE_ROOT, 'vendor/libraw-prebuilt');
const NATIVE_DEPS = ['libz-sys', 'mozjpeg-sys'] as const;

const FNV_OFFSET = 0xcb_f2_9c_e4_84_22_23_25n;
const FNV_PRIME = 0x01_00_00_00_01_b3n;

/** 64-bit FNV-1a hash matching `fnv1a_64` in `build.rs`, so both compute the same source stamp. */
export function fnv1a64(text: string): string {
  const bytes = Buffer.from(text.replaceAll('\r\n', '\n'), 'utf8');
  let hash = FNV_OFFSET;
  for (const byte of bytes) {
    // oxlint-disable-next-line no-bitwise -- FNV-1a XOR step matching `build.rs`
    hash ^= BigInt(byte);
    hash = BigInt.asUintN(64, hash * FNV_PRIME);
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * Extracts the pinned `libz-sys` and `mozjpeg-sys` lines from `Cargo.toml`. Pure-Rust crates
 * added to `Cargo.toml` or `Cargo.lock` are left out so they never bust the LibRaw cache.
 */
export function extractNativeDependencyLines(manifest: string): string {
  const lines = manifest
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) =>
      NATIVE_DEPS.some(
        (name) => line.startsWith(name) && line.slice(name.length).trimStart().startsWith('='),
      ),
    )
    .toSorted();
  if (lines.length !== NATIVE_DEPS.length) {
    throw new Error(`Expected pinned ${NATIVE_DEPS.join(' and ')} lines in Cargo.toml.`);
  }
  return lines.join('\n');
}

/** Parses `key=value` lines written to `.stamp` by `build.rs`. */
export function parseStamp(contents: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const line of contents.replaceAll('\r\n', '\n').split('\n')) {
    const separator = line.indexOf('=');
    if (separator > 0) {
      entries[line.slice(0, separator)] = line.slice(separator + 1);
    }
  }
  return entries;
}

/** Matches `libraw_source_hash()` in `build.rs`. */
export function librawSourceHash(packageRoot = PACKAGE_ROOT): string {
  const fetch = readNormalized(path.join(packageRoot, 'scripts/fetch-libraw.ts'));
  const build = readNormalized(path.join(packageRoot, 'build.rs'));
  const deps = extractNativeDependencyLines(readNormalized(path.join(packageRoot, 'Cargo.toml')));
  return fnv1a64(`${fetch}\n---\n${build}\n---\n${deps}`);
}

/**
 * True when `vendor/libraw-prebuilt` already holds LibRaw's headers and a matching release
 * archive for every target `scripts/build-rust-addon.ts` is about to build.
 */
export function hasPrebuiltLibRaw(
  options: {
    arch?: string;
    packageRoot?: string;
    platform?: NodeJS.Platform;
    prebuiltRoot?: string;
  } = {},
): boolean {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const packageRoot = options.packageRoot ?? PACKAGE_ROOT;
  const prebuiltRoot = options.prebuiltRoot ?? PREBUILT_ROOT;
  const targets = releaseTargets(platform, arch);
  if (targets.length === 0) {
    return false;
  }
  const includeRoot = path.join(prebuiltRoot, 'include');
  if (
    !existsSync(path.join(includeRoot, 'libraw/libraw.h')) ||
    !existsSync(path.join(includeRoot, 'internal/libraw_internal_funcs.h'))
  ) {
    return false;
  }
  const expectedSource = librawSourceHash(packageRoot);
  const archiveName = platform === 'win32' ? 'prism_libraw.lib' : 'libprism_libraw.a';
  return targets.every((target) => {
    const targetDir = path.join(prebuiltRoot, target, 'release');
    const stampPath = path.join(targetDir, '.stamp');
    if (!existsSync(path.join(targetDir, archiveName)) || !existsSync(stampPath)) {
      return false;
    }
    const stamp = parseStamp(readFileSync(stampPath, 'utf8'));
    return stamp.source === expectedSource;
  });
}

/**
 * Computes the GitHub Actions cache key suffix for `vendor/libraw-prebuilt`, combining the LibRaw
 * source inputs with the host C++ compiler version so runner image upgrades rebuild cleanly.
 */
function librawCacheKey(): string {
  const source = librawSourceHash();
  const compiler = hostCompilerVersion();
  return createHash('sha256').update(`${source}\n${compiler}`).digest('hex').slice(0, 16);
}

function releaseTargets(platform: NodeJS.Platform, arch: string): string[] {
  if (platform === 'darwin') {
    return ['aarch64-apple-darwin', 'x86_64-apple-darwin'];
  }
  if (platform === 'win32' && arch === 'x64') {
    return ['x86_64-pc-windows-msvc'];
  }
  if (platform === 'win32' && arch === 'arm64') {
    return ['aarch64-pc-windows-msvc'];
  }
  if (platform === 'linux' && arch === 'x64') {
    return ['x86_64-unknown-linux-gnu'];
  }
  if (platform === 'linux' && arch === 'arm64') {
    return ['aarch64-unknown-linux-gnu'];
  }
  return [];
}

function hostCompilerVersion(): string {
  if (process.platform === 'win32') {
    return msvcToolsetVersion();
  }
  const compiler = process.env.CXX || 'c++';
  const { status, stdout } = spawnSync(compiler, ['--version'], { encoding: 'utf8' });
  if (status !== 0) {
    return 'cxx-unknown';
  }
  return firstNonEmptyLine(stdout) ?? 'cxx-unknown';
}

function msvcToolsetVersion(): string {
  const vswhere = path.join(
    process.env['ProgramFiles(x86)'] ?? String.raw`C:\Program Files (x86)`,
    'Microsoft Visual Studio/Installer/vswhere.exe',
  );
  if (!existsSync(vswhere)) {
    return 'msvc-unknown';
  }
  const { status, stdout } = spawnSync(
    vswhere,
    [
      '-latest',
      '-products',
      '*',
      '-requires',
      'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property',
      'installationPath',
    ],
    { encoding: 'utf8' },
  );
  const installPath = status === 0 ? firstNonEmptyLine(stdout) : undefined;
  if (!installPath) {
    return 'msvc-unknown';
  }
  const versionFile = path.join(
    installPath,
    'VC/Auxiliary/Build/Microsoft.VCToolsVersion.default.txt',
  );
  return existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : 'msvc-unknown';
}

function readNormalized(filePath: string): string {
  return readFileSync(filePath, 'utf8').replaceAll('\r\n', '\n');
}

function firstNonEmptyLine(text: string): string | undefined {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === import.meta.filename &&
  process.argv.includes('--key')
) {
  process.stdout.write(`${librawCacheKey()}\n`);
}
