import { downloadPinnedFile, WINDOWS_DOWNLOADS } from '../pinned-downloads.ts';
import { readPrismVersion } from '../prism-version.ts';
import { runCommand } from '../run-command.ts';
import { stageDesktopApp } from '../stage-desktop-app.ts';
import { stageHost } from '../stage-host.ts';
import {
  buildAppUpdateConfigYaml,
  HOST_UPDATE_CHANNEL,
  writeWindowsUpdateMetadata,
} from '../update-metadata.ts';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const WORK_FOLDER = path.join(REPO_ROOT, 'out', 'host-windows');
const RELEASE_FOLDER = path.join(REPO_ROOT, 'out', 'release');
// The scripts and settings in this folder that the installer puts beside the host.
const INSTALLED_FILES = ['PrismHostService.xml', 'reset-ownership.ps1', 'show-setup-code.ps1'];

/** Resolves `electron-builder`'s checksum-verified `elevate.exe` so `electron-updater` can elevate UAC. */
function resolveElevateExe(): Promise<string> {
  const rootRequire = createRequire(path.join(REPO_ROOT, 'package.json'));
  const builderPkgPath = rootRequire.resolve('electron-builder/package.json');
  const builderRequire = createRequire(builderPkgPath);
  const windowsToolset = builderRequire('app-builder-lib/out/toolsets/windows.js') as {
    getNsisElevatePath: (nsis?: string) => Promise<string>;
  };
  return windowsToolset.getNsisElevatePath('1.2.1');
}

/**
 * Turns a release such as `0.21.0` or `0.21.0-beta.1` into the four numbers Windows shows as a
 * program's file version, `0.21.0.0`.
 */
export function windowsFileVersion(version: string): string {
  const numbers = /^\d+\.\d+\.\d+/u.exec(version)?.[0];
  if (!numbers) {
    throw new Error(`${version} is not a version Windows can show.`);
  }
  return `${numbers}.0`;
}

/** Options passed to `makensis` when compiling `prism-host.nsi`. */
export interface MakensisOptions {
  /** Skip LZMA compression; used by CI checks that only verify the installer compiles. */
  fast: boolean;
  /** Output path for the compiled installer `.exe`. */
  installer: string;
  /** Path to the repository's `LICENSE` file. */
  license: string;
  /** Folder holding the staged host, runtime and service files. */
  payload: string;
  /** Path to `prism-host.nsi`. */
  script: string;
  /** Prism release version written into the installer metadata. */
  version: string;
}

/** Builds the argument list passed to `makensis`. */
export function makensisArgs(options: MakensisOptions): string[] {
  return [
    '/V2',
    // Warnings fail the build: makensis keeps an unknown `$NAME` as plain text with only a warning.
    '/WX',
    ...(options.fast ? ['/DFAST_COMPRESS'] : []),
    `/DVERSION=${options.version}`,
    `/DFILE_VERSION=${windowsFileVersion(options.version)}`,
    `/DPAYLOAD=${options.payload}`,
    `/DLICENSE=${options.license}`,
    `/DOUTFILE=${options.installer}`,
    options.script,
  ];
}

/**
 * Builds the Prism Host installer for 64-bit Windows into `out/release`, and returns its path.
 * Runs on Windows, since the host's packages are staged for the system they're staged on, and
 * needs NSIS's `makensis` on the path.
 */
async function buildWindowsInstaller({ fast }: { fast: boolean }): Promise<string> {
  const payload = path.join(WORK_FOLDER, 'payload');
  rmSync(WORK_FOLDER, { force: true, recursive: true });
  stageHost(path.join(payload, 'app'));
  const desktopDir = path.join(payload, 'desktop');
  stageDesktopApp({ outputDir: desktopDir, platform: 'win' });
  const desktopResources = path.join(desktopDir, 'resources');
  mkdirSync(desktopResources, { recursive: true });
  writeFileSync(path.join(desktopResources, 'app-update.yml'), buildAppUpdateConfigYaml(), 'utf8');
  cpSync(await resolveElevateExe(), path.join(desktopResources, 'elevate.exe'));

  mkdirSync(path.join(payload, 'runtime'));
  cpSync(
    await downloadPinnedFile(WINDOWS_DOWNLOADS.node),
    path.join(payload, 'runtime', 'node.exe'),
  );
  cpSync(
    await downloadPinnedFile(WINDOWS_DOWNLOADS.ffmpeg),
    path.join(payload, 'runtime', 'ffmpeg.exe'),
  );
  // WinSW reads its settings from the XML file with its own name.
  cpSync(
    await downloadPinnedFile(WINDOWS_DOWNLOADS.winsw),
    path.join(payload, 'PrismHostService.exe'),
  );
  for (const file of INSTALLED_FILES) {
    cpSync(path.join(import.meta.dirname, file), path.join(payload, file));
  }

  const version = readPrismVersion();
  const installer = path.join(RELEASE_FOLDER, `prism-host-${version}-win-x64.exe`);
  mkdirSync(RELEASE_FOLDER, { recursive: true });
  runCommand(
    'makensis',
    makensisArgs({
      fast,
      installer,
      license: path.join(REPO_ROOT, 'LICENSE'),
      payload,
      script: path.join(import.meta.dirname, 'prism-host.nsi'),
      version,
    }),
  );
  writeWindowsUpdateMetadata({
    installerPath: installer,
    outputPath: path.join(RELEASE_FOLDER, `${HOST_UPDATE_CHANNEL}.yml`),
    version,
  });
  return installer;
}

if (import.meta.main) {
  const installer = await buildWindowsInstaller({ fast: process.argv.includes('--fast') });
  process.stdout.write(`Built ${installer}.\n`);
}
