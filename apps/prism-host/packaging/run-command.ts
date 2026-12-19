import { spawnSync } from 'node:child_process';

/** Runs a packaging tool, such as makensis or pkgbuild, showing its output, and throws if it fails. */
export function runCommand(command: string, args: readonly string[]): void {
  const { error, status } = spawnSync(command, args, { stdio: 'inherit' });
  if (error) {
    throw new Error(`Could not run ${command}: ${error.message}`, { cause: error });
  }
  if (status !== 0) {
    throw new Error(`${command} failed with ${status}.`);
  }
}
