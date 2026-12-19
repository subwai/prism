import { readPrismVersion } from './prism-version.ts';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const BUILT_TRAY = path.join(REPO_ROOT, 'out', 'host-tray');
const TRAY_BUILDER_CONFIG = path.join(import.meta.dirname, 'electron-builder.yml');
const BRAND_ICONS = path.join(REPO_ROOT, 'packages', 'brand', 'icons');
const TRAY_WORK_FOLDER = path.join(REPO_ROOT, 'out', 'host-tray-stage');

/** Supported desktop platforms for staging the Electron tray application. */
export type TrayStagePlatform = 'mac' | 'win';

/** Options passed to `trayBuilderArgs` when invoking `electron-builder` for the tray app. */
export interface TrayBuilderArgsOptions {
  /** Minimal staged app folder holding `package.json`, `LICENSE`, and `out/host-tray` bundles. */
  appDir: string;
  /** Folder holding `@prism/brand` icons (`icon.png`, `icon-mac.png`). */
  buildResources: string;
  /** Path to `apps/prism-host/packaging/electron-builder.yml`. */
  configPath: string;
  /** Optional local `node_modules/electron/dist` directory to avoid re-downloading Electron. */
  electronDist: string | null;
  /** Pinned Electron version from the workspace lockfile. */
  electronVersion: string;
  /** Folder where `electron-builder` writes `win-unpacked` or `mac-universal`. */
  outputDir: string;
  /** Target OS installer format (`'win'` or `'mac'`). */
  platform: TrayStagePlatform;
}

/** Builds the CLI arguments passed to `electron-builder` to stage an unpacked tray bundle. */
export function trayBuilderArgs(options: TrayBuilderArgsOptions): string[] {
  return [
    '--config',
    options.configPath,
    '--projectDir',
    options.appDir,
    '--publish',
    'never',
    ...(options.platform === 'win'
      ? ['--win', '--x64', '--dir']
      : ['--mac', '--universal', '--dir']),
    `--config.electronVersion=${options.electronVersion}`,
    `--config.directories.output=${options.outputDir}`,
    `--config.directories.buildResources=${options.buildResources}`,
    ...(options.electronDist ? [`--config.electronDist=${options.electronDist}`] : []),
  ];
}

/** Builds the minimal runtime `package.json` embedded inside the tray app's `app.asar`. */
export function buildTrayAppManifest(version: string): Record<string, unknown> {
  return {
    license: 'GPL-3.0-only',
    main: 'main/index.js',
    name: 'prism-host-tray',
    private: true,
    productName: 'Prism Host',
    type: 'module',
    version,
  };
}

/** Resolves the workspace's pinned Electron package directory and version. */
function resolveElectronPackage(): { dir: string; version: string } {
  const rootRequire = createRequire(path.join(REPO_ROOT, 'package.json'));
  const pkgPath = rootRequire.resolve('electron/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version: string };
  return { dir: path.dirname(pkgPath), version: pkg.version };
}

/** Resolves `electron-builder`'s Node CLI entry point from the workspace root. */
function resolveElectronBuilderCli(): string {
  const rootRequire = createRequire(path.join(REPO_ROOT, 'package.json'));
  const pkgPath = rootRequire.resolve('electron-builder/package.json');
  return path.join(path.dirname(pkgPath), 'cli.js');
}

/**
 * Returns a reusable `node_modules/electron/dist` folder when it matches the single-arch target
 * (macOS universal merges arm64 and x64 Electron archives, so it never uses a single-arch `dist`).
 */
export function resolveLocalElectronDist(options: {
  electronPackageDir: string;
  fileExists?: (filePath: string) => boolean;
  hostArch?: string;
  hostPlatform?: NodeJS.Platform;
  platform: TrayStagePlatform;
}): string | null {
  const hostPlatform = options.hostPlatform ?? process.platform;
  const hostArch = options.hostArch ?? process.arch;
  const fileExists = options.fileExists ?? existsSync;
  if (options.platform !== 'win' || hostPlatform !== 'win32' || hostArch !== 'x64') {
    return null;
  }
  const distDir = path.join(options.electronPackageDir, 'dist');
  return fileExists(path.join(distDir, 'electron.exe')) ? distDir : null;
}

function moveOrCopyDirectory(source: string, destination: string): void {
  rmSync(destination, { force: true, recursive: true });
  mkdirSync(path.dirname(destination), { recursive: true });
  try {
    renameSync(source, destination);
  } catch {
    cpSync(source, destination, { recursive: true, verbatimSymlinks: true });
  }
}

/**
 * Stages the unpacked Prism Host tray Electron application for bundling inside the Windows
 * NSIS installer (`outputDir` receives `win-unpacked/*`) or macOS `.pkg` installer (`outputDir`
 * receives `Prism Host.app`).
 */
export function stageTray(options: { outputDir: string; platform: TrayStagePlatform }): void {
  const mainEntry = path.join(BUILT_TRAY, 'main', 'index.js');
  if (!existsSync(mainEntry)) {
    throw new Error(
      `Missing built tray bundle at ${mainEntry}. Run \`pnpm turbo build -F @prism/host-tray-main -F @prism/host-tray-preload -F @prism/host-tray-renderer\` first.`,
    );
  }

  const version = readPrismVersion();
  const electronPkg = resolveElectronPackage();
  const electronDist = resolveLocalElectronDist({
    electronPackageDir: electronPkg.dir,
    platform: options.platform,
  });

  const workDir = path.join(TRAY_WORK_FOLDER, options.platform);
  const appDir = path.join(workDir, 'app');
  const builderOut = path.join(workDir, 'dist');
  rmSync(workDir, { force: true, recursive: true });
  mkdirSync(appDir, { recursive: true });

  cpSync(BUILT_TRAY, appDir, { recursive: true });
  cpSync(path.join(REPO_ROOT, 'LICENSE'), path.join(appDir, 'LICENSE'));
  writeFileSync(
    path.join(appDir, 'package.json'),
    `${JSON.stringify(buildTrayAppManifest(version), null, 2)}\n`,
    'utf8',
  );

  const cliPath = resolveElectronBuilderCli();
  const args = trayBuilderArgs({
    appDir,
    buildResources: BRAND_ICONS,
    configPath: TRAY_BUILDER_CONFIG,
    electronDist,
    electronVersion: electronPkg.version,
    outputDir: builderOut,
    platform: options.platform,
  });

  const { error, status } = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: appDir,
    env: {
      ...process.env,
      // Keep Prism Host installers unsigned and avoid hangs waiting on OS keychains/cert stores.
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
    },
    stdio: 'inherit',
  });
  if (error) {
    throw new Error(`Could not run electron-builder: ${error.message}`, { cause: error });
  }
  if (status !== 0) {
    throw new Error(`electron-builder failed with ${status}.`);
  }

  const stagedSource =
    options.platform === 'win'
      ? path.join(builderOut, 'win-unpacked')
      : path.join(builderOut, 'mac-universal', 'Prism Host.app');
  if (!existsSync(stagedSource)) {
    throw new Error(`Expected staged tray output at ${stagedSource}, but it was not created.`);
  }
  moveOrCopyDirectory(stagedSource, options.outputDir);
}
