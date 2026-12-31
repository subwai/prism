import { readPrismVersion } from './prism-version.ts';
import { HOST_UPDATE_CHANNEL } from './update-metadata.ts';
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
const BUILT_DESKTOP_APP = path.join(REPO_ROOT, 'out', 'host-desktop');
const BUILDER_CONFIG = path.join(import.meta.dirname, 'electron-builder.yml');
const BRAND_ICONS = path.join(REPO_ROOT, 'packages', 'brand', 'icons');
const STAGE_WORK_FOLDER = path.join(REPO_ROOT, 'out', 'host-desktop-stage');

/** Supported desktop platforms for staging the Electron desktop app. */
export type DesktopAppPlatform = 'mac' | 'win';

/** Options passed to `desktopAppBuilderArgs` when invoking `electron-builder` for the desktop app. */
export interface DesktopAppBuilderArgsOptions {
  /** Minimal staged app folder holding `package.json`, `LICENSE`, and `out/host-desktop` bundles. */
  appDir: string;
  /** Folder holding `@prism/brand` icons (`host-icon.png`, `host-icon-mac.png`). */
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
  platform: DesktopAppPlatform;
  /** When true on macOS, enforce signing with `CSC_LINK`; when false, build unsigned. */
  signMac?: boolean;
}

/** Builds the CLI arguments passed to `electron-builder` to stage the desktop app bundle. */
export function desktopAppBuilderArgs(options: DesktopAppBuilderArgsOptions): string[] {
  let macSignArgs: string[] = [];
  if (options.platform === 'mac') {
    macSignArgs = options.signMac
      ? ['--config.forceCodeSigning=true']
      : ['--config.mac.identity=null'];
  }

  return [
    '--config',
    options.configPath,
    '--projectDir',
    options.appDir,
    '--publish',
    'never',
    ...(options.platform === 'win' ? ['--win', '--x64', '--dir'] : ['--mac', '--universal']),
    ...macSignArgs,
    `--config.electronVersion=${options.electronVersion}`,
    `--config.directories.output=${options.outputDir}`,
    `--config.directories.buildResources=${options.buildResources}`,
    ...(options.electronDist ? [`--config.electronDist=${options.electronDist}`] : []),
  ];
}

/** Builds the minimal runtime `package.json` embedded inside the desktop app's `app.asar`. */
export function buildDesktopAppManifest(version: string): Record<string, unknown> {
  return {
    license: 'GPL-3.0-only',
    main: 'main/index.js',
    name: 'prism-host-desktop',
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
  platform: DesktopAppPlatform;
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

/** Options for staging the Prism Host desktop app bundle (and macOS release artifacts). */
export interface StageDesktopAppOptions {
  /** Staged macOS host service folder bundled into `Prism Host.app/Contents/Resources/host`. */
  hostDir?: string;
  /** Destination for `win-unpacked/*` (Windows) or `Prism Host.app` (macOS). */
  outputDir: string;
  /** Target OS platform (`'win'` or `'mac'`). */
  platform: DesktopAppPlatform;
  /** Optional release folder receiving macOS `.dmg`, `.zip`, blockmaps, and `prism-host-mac.yml`. */
  releaseArtifactsDir?: string;
}

/** Returns the required and optional macOS release artifact filenames for `version`. */
export function macReleaseArtifacts(version: string): {
  optional: string[];
  required: string[];
} {
  const dmgName = `prism-host-${version}-mac-universal.dmg`;
  const zipName = `prism-host-${version}-mac-universal.zip`;
  return {
    optional: [`${dmgName}.blockmap`, `${zipName}.blockmap`],
    required: [dmgName, zipName, `${HOST_UPDATE_CHANNEL}-mac.yml`],
  };
}

/**
 * Stages the Prism Host desktop app for bundling inside the Windows NSIS installer (`outputDir`
 * receives `win-unpacked/*`) or macOS `.dmg` installer (`outputDir` receives `Prism Host.app`,
 * with `hostDir` bundled in `Contents/Resources/host/` and release `.dmg`, `.zip`, and YAML
 * copied into `releaseArtifactsDir`).
 */
export function stageDesktopApp(options: StageDesktopAppOptions): void {
  const mainEntry = path.join(BUILT_DESKTOP_APP, 'main', 'index.js');
  if (!existsSync(mainEntry)) {
    throw new Error(
      `Missing built desktop app bundle at ${mainEntry}. Run \`pnpm turbo build -F @prism/host-main -F @prism/host-preload -F @prism/host-renderer\` first.`,
    );
  }

  const version = readPrismVersion();
  const electronPkg = resolveElectronPackage();
  const electronDist = resolveLocalElectronDist({
    electronPackageDir: electronPkg.dir,
    platform: options.platform,
  });

  const workDir = path.join(STAGE_WORK_FOLDER, options.platform);
  const appDir = path.join(workDir, 'app');
  const builderOut = path.join(workDir, 'dist');
  rmSync(workDir, { force: true, recursive: true });
  mkdirSync(appDir, { recursive: true });

  cpSync(BUILT_DESKTOP_APP, appDir, { recursive: true });
  cpSync(path.join(REPO_ROOT, 'LICENSE'), path.join(appDir, 'LICENSE'));
  if (options.hostDir) {
    cpSync(options.hostDir, path.join(appDir, 'host'), { recursive: true, verbatimSymlinks: true });
  }
  writeFileSync(
    path.join(appDir, 'package.json'),
    `${JSON.stringify(buildDesktopAppManifest(version), null, 2)}\n`,
    'utf8',
  );

  const signMac = options.platform === 'mac' && Boolean(process.env.CSC_LINK?.trim());
  const cliPath = resolveElectronBuilderCli();
  const args = desktopAppBuilderArgs({
    appDir,
    buildResources: BRAND_ICONS,
    configPath: BUILDER_CONFIG,
    electronDist,
    electronVersion: electronPkg.version,
    outputDir: builderOut,
    platform: options.platform,
    signMac,
  });

  const env: NodeJS.ProcessEnv = { ...process.env };
  if (!signMac) {
    // Keep unsigned local builds from hanging on OS keychain / certificate discovery prompts.
    env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  }

  const { error, status } = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: appDir,
    env,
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
    throw new Error(
      `Expected staged desktop app output at ${stagedSource}, but it was not created.`,
    );
  }

  if (options.platform === 'mac' && options.releaseArtifactsDir) {
    mkdirSync(options.releaseArtifactsDir, { recursive: true });
    const artifacts = macReleaseArtifacts(version);
    for (const fileName of artifacts.required) {
      const source = path.join(builderOut, fileName);
      if (!existsSync(source)) {
        throw new Error(`Expected macOS release artifact at ${source}, but it was not created.`);
      }
      cpSync(source, path.join(options.releaseArtifactsDir, fileName));
    }
    for (const fileName of artifacts.optional) {
      const source = path.join(builderOut, fileName);
      if (existsSync(source)) {
        cpSync(source, path.join(options.releaseArtifactsDir, fileName));
      }
    }
  }

  moveOrCopyDirectory(stagedSource, options.outputDir);
}
