import { spawnSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const BUILT_HOST = path.join(REPO_ROOT, 'out', 'host-service');

/** Where `pnpm turbo stage -F @prism/host-packaging` puts the staged host. */
export const DEFAULT_STAGE_FOLDER = path.join(REPO_ROOT, 'out', 'host-stage');

/**
 * Puts a Prism Host that runs with plain Node in `folder`, for an installer or the Docker image
 * to ship: the built `index.js` and its catalog thread, the packages the build leaves out and
 * loads at run time, and the license. Start it with `node <folder>/index.js`.
 */
export function stageHost(folder: string): void {
  rmSync(folder, { force: true, recursive: true });
  copyRuntimePackages(folder);
  cpSync(BUILT_HOST, folder, { recursive: true });
  // The GPL asks for the license to travel with every copy.
  cpSync(path.join(REPO_ROOT, 'LICENSE'), path.join(folder, 'LICENSE'));
}

/**
 * Copies the host's `dependencies`, which are exactly the packages its build leaves out (Sharp,
 * ExifTool and Prism's native addons), with what they depend on, for this computer's system.
 * `pnpm deploy` does this from the lockfile. The hoisted layout makes plain folders rather than
 * links, which every installer format copies as they are.
 */
function copyRuntimePackages(folder: string): void {
  // Through the shell, which finds pnpm's command on Windows.
  const command = `pnpm --config.node-linker=hoisted --filter @prism/host-service deploy --prod ${JSON.stringify(folder)}`;
  const { status } = spawnSync(command, { cwd: REPO_ROOT, shell: true, stdio: 'inherit' });
  if (status !== 0) {
    throw new Error(`${command} failed with ${status}.`);
  }
}

if (import.meta.main) {
  const folder = path.resolve(process.argv[2] ?? DEFAULT_STAGE_FOLDER);
  stageHost(folder);
  process.stdout.write(`Staged Prism Host in ${folder}.\n`);
}
