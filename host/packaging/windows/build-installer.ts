import { downloadPinnedFile, WINDOWS_DOWNLOADS } from '../pinned-downloads.ts';
import { readPrismVersion } from '../prism-version.ts';
import { runCommand } from '../run-command.ts';
import { stageHost } from '../stage-host.ts';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const WORK_FOLDER = path.join(REPO_ROOT, 'out', 'host-windows');
// The scripts and settings in this folder that the installer puts beside the host.
const INSTALLED_FILES = ['PrismHostService.xml', 'reset-ownership.ps1', 'show-setup-code.ps1'];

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

/**
 * Builds the Prism Host installer for 64-bit Windows into `out/release`, and returns its path.
 * Runs on Windows, since the host's packages are staged for the system they're staged on, and
 * needs NSIS's `makensis` on the path.
 */
async function buildWindowsInstaller(): Promise<string> {
  const payload = path.join(WORK_FOLDER, 'payload');
  rmSync(WORK_FOLDER, { force: true, recursive: true });
  stageHost(path.join(payload, 'app'));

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
  const installer = path.join(REPO_ROOT, 'out', 'release', `prism-host-${version}-win-x64.exe`);
  mkdirSync(path.dirname(installer), { recursive: true });
  runCommand('makensis', [
    '/V2',
    // Warnings fail the build: makensis keeps an unknown `$NAME` as plain text with only a warning.
    '/WX',
    `/DVERSION=${version}`,
    `/DFILE_VERSION=${windowsFileVersion(version)}`,
    `/DPAYLOAD=${payload}`,
    `/DLICENSE=${path.join(REPO_ROOT, 'LICENSE')}`,
    `/DOUTFILE=${installer}`,
    path.join(import.meta.dirname, 'prism-host.nsi'),
  ]);
  return installer;
}

if (import.meta.main) {
  const installer = await buildWindowsInstaller();
  process.stdout.write(`Built ${installer}.\n`);
}
