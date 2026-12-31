import { downloadPinnedFile, MAC_DOWNLOADS, NODE_VERSION } from '../pinned-downloads.ts';
import { readPrismVersion } from '../prism-version.ts';
import { runCommand } from '../run-command.ts';
import { stageDesktopApp } from '../stage-desktop-app.ts';
import { stageHost } from '../stage-host.ts';
import { chmodSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const WORK_FOLDER = path.join(REPO_ROOT, 'out', 'host-mac');
const RELEASE_FOLDER = path.join(REPO_ROOT, 'out', 'release');

/**
 * Builds the Prism Host macOS disk image (`.dmg`) and auto-update artifacts (`.zip`, `.blockmap`,
 * `prism-host-mac.yml`) into `out/release`, and returns the `.dmg` path. Both the desktop app and
 * the plain-Node host service live inside `Prism Host.app` so dragging the app installs both and
 * Squirrel.Mac updates them atomically together. Runs on a Mac.
 */
async function buildMacInstaller(): Promise<string> {
  rmSync(WORK_FOLDER, { force: true, recursive: true });
  const hostFolder = path.join(WORK_FOLDER, 'host');
  stageHost(path.join(hostFolder, 'app'));
  mkdirSync(path.join(hostFolder, 'runtime'));
  joinIntoUniversalProgram(
    [await extractNode('arm64'), await extractNode('x64')],
    path.join(hostFolder, 'runtime', 'node'),
  );
  joinIntoUniversalProgram(
    [
      await downloadPinnedFile(MAC_DOWNLOADS.arm64.ffmpeg),
      await downloadPinnedFile(MAC_DOWNLOADS.x64.ffmpeg),
    ],
    path.join(hostFolder, 'runtime', 'ffmpeg'),
  );

  stageDesktopApp({
    hostDir: hostFolder,
    outputDir: path.join(WORK_FOLDER, 'Prism Host.app'),
    platform: 'mac',
    releaseArtifactsDir: RELEASE_FOLDER,
  });

  const version = readPrismVersion();
  return path.join(RELEASE_FOLDER, `prism-host-${version}-mac-universal.dmg`);
}

/** Returns the path of the `node` program for `arch`, taken out of Node.js's download. */
async function extractNode(arch: keyof typeof MAC_DOWNLOADS): Promise<string> {
  const archive = await downloadPinnedFile(MAC_DOWNLOADS[arch].nodeArchive);
  const folder = path.join(WORK_FOLDER, `node-${arch}`);
  mkdirSync(folder, { recursive: true });
  const program = `node-v${NODE_VERSION}-darwin-${arch}/bin/node`;
  runCommand('tar', ['-xzf', archive, '-C', folder, '--strip-components', '2', program]);
  return path.join(folder, 'node');
}

/** Joins one program built for each kind of Mac into one that runs on both. */
function joinIntoUniversalProgram(programs: string[], output: string): void {
  runCommand('lipo', ['-create', ...programs, '-output', output]);
  chmodSync(output, 0o755);
}

if (import.meta.main) {
  const installer = await buildMacInstaller();
  process.stdout.write(`Built ${installer}.\n`);
}
