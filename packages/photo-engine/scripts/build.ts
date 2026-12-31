import { fetchLibRaw } from './fetch-libraw.ts';
import { spawnSync } from 'node:child_process';

// LibRaw is fetched here rather than in `build.rs`, which Cargo runs once for each kind of Mac.
await fetchLibRaw();
const { status } = spawnSync(process.execPath, ['../../scripts/build-rust-addon.ts'], {
  stdio: 'inherit',
});
process.exitCode = status ?? 1;
