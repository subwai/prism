import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';

// Builds the Rust addon of the package this runs in, as `build` in the package's `package.json`
// starts it.

/** Runs `command` through the shell, which finds pnpm's `napi` script on Windows. */
function run(command: string) {
  const { status } = spawnSync(command, { shell: true, stdio: 'inherit' });
  if (status !== 0) {
    throw new Error(`${command} failed with ${status}.`);
  }
}

/** The addon's name, which `napi` gives its files. */
function readAddonName(): string {
  const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
    napi: { binaryName: string };
  };
  return manifest.napi.binaryName;
}

if (process.platform === 'darwin') {
  // One addon for both kinds of Mac, as the app is built for each from the same checkout.
  const targets = ['aarch64-apple-darwin', 'x86_64-apple-darwin'];
  for (const target of targets) {
    run(`napi build --platform --release --no-js --target ${target}`);
  }
  const name = readAddonName();
  const built = [`${name}.darwin-arm64.node`, `${name}.darwin-x64.node`];
  run(`lipo -create ${built.join(' ')} -output ${name}.darwin-universal.node`);
  // Only the one the app ships.
  for (const file of built) {
    rmSync(file);
  }
} else {
  run('napi build --platform --release --no-js');
}
