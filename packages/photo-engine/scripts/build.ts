import { fetchLibRaw } from './fetch-libraw.ts';
import { hasPrebuiltLibRaw } from './libraw-cache.ts';
import { spawnSync } from 'node:child_process';

// LibRaw is fetched here rather than in `build.rs`, which Cargo runs once for each kind of Mac.
// When a matching prebuilt archive and headers were restored from cache, skip downloading source.
if (!hasPrebuiltLibRaw()) {
  await fetchLibRaw();
}
const { status } = spawnSync(process.execPath, ['../../scripts/build-rust-addon.ts'], {
  stdio: 'inherit',
});
process.exitCode = status ?? 1;
