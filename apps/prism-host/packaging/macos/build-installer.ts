import { downloadPinnedFile, MAC_DOWNLOADS, NODE_VERSION } from '../pinned-downloads.ts';
import { readPrismVersion } from '../prism-version.ts';
import { runCommand } from '../run-command.ts';
import { stageDesktopApp } from '../stage-desktop-app.ts';
import { stageHost } from '../stage-host.ts';
import { chmodSync, cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const WORK_FOLDER = path.join(REPO_ROOT, 'out', 'host-mac');
// Where the package installs Prism Host, which the agent's plist and `prism-host` name too.
const INSTALL_FOLDER = 'Library/Application Support/Prism Host';
// The package's ID, which is also the launchd agent's label.
const PACKAGE_ID = 'com.subwai.prism.host';

/**
 * Builds the Prism Host installer for Macs into `out/release`, and returns its path. One package
 * serves both kinds of Mac: Node.js and ffmpeg are joined into universal programs with `lipo`,
 * as Prism's native addons already are. Runs on a Mac.
 */
async function buildMacInstaller(): Promise<string> {
  rmSync(WORK_FOLDER, { force: true, recursive: true });
  const installFolder = path.join(WORK_FOLDER, 'root', INSTALL_FOLDER);
  stageHost(path.join(installFolder, 'app'));
  stageDesktopApp({
    outputDir: path.join(WORK_FOLDER, 'root', 'Applications', 'Prism Host.app'),
    platform: 'mac',
  });
  mkdirSync(path.join(installFolder, 'runtime'));
  joinIntoUniversalProgram(
    [await extractNode('arm64'), await extractNode('x64')],
    path.join(installFolder, 'runtime', 'node'),
  );
  joinIntoUniversalProgram(
    [
      await downloadPinnedFile(MAC_DOWNLOADS.arm64.ffmpeg),
      await downloadPinnedFile(MAC_DOWNLOADS.x64.ffmpeg),
    ],
    path.join(installFolder, 'runtime', 'ffmpeg'),
  );
  cpSync(
    path.join(import.meta.dirname, `${PACKAGE_ID}.plist`),
    path.join(installFolder, `${PACKAGE_ID}.plist`),
  );
  mkdirSync(path.join(installFolder, 'bin'));
  cpSync(
    path.join(import.meta.dirname, 'prism-host'),
    path.join(installFolder, 'bin', 'prism-host'),
  );
  chmodSync(path.join(installFolder, 'bin', 'prism-host'), 0o755);

  const version = readPrismVersion();
  runCommand('pkgbuild', [
    '--root',
    path.join(WORK_FOLDER, 'root'),
    '--scripts',
    path.join(import.meta.dirname, 'scripts'),
    '--identifier',
    PACKAGE_ID,
    '--version',
    version,
    '--install-location',
    '/',
    path.join(WORK_FOLDER, 'prism-host.pkg'),
  ]);

  const resources = path.join(WORK_FOLDER, 'resources');
  cpSync(path.join(import.meta.dirname, 'resources'), resources, { recursive: true });
  cpSync(path.join(REPO_ROOT, 'LICENSE'), path.join(resources, 'LICENSE'));
  const installer = path.join(
    REPO_ROOT,
    'out',
    'release',
    `prism-host-${version}-mac-universal.pkg`,
  );
  mkdirSync(path.dirname(installer), { recursive: true });
  runCommand('productbuild', [
    '--distribution',
    path.join(import.meta.dirname, 'distribution.xml'),
    '--package-path',
    WORK_FOLDER,
    '--resources',
    resources,
    installer,
  ]);
  return installer;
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
