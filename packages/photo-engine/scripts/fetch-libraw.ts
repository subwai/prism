import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

/** The LibRaw release the addon is built with. */
const VERSION = '0.22.3';

/** The SHA-256 of that release's source archive. A changed file fails the build. */
const SHA256 = '7edf96c5b70cff88980a02ab0fc8af125cb6a4a377985573c654439d9d02355c';

const ARCHIVE_URL = `https://github.com/LibRaw/LibRaw/archive/refs/tags/${VERSION}.tar.gz`;

/** What the addon needs from the archive: the source, and LibRaw's licenses. */
const NEEDED_PATHS = ['src', 'internal', 'libraw', 'COPYRIGHT', 'LICENSE.CDDL', 'LICENSE.LGPL'];

const LIBRAW_FOLDER = path.resolve(import.meta.dirname, '../vendor/LibRaw');

/**
 * Says which release the folder holds. It is written last, so a folder without it is one whose
 * unpacking was cut short. `build.rs` looks for it too.
 */
const STAMP_FILE = path.join(LIBRAW_FOLDER, '.fetched');
const STAMP = `${VERSION} ${SHA256}\n`;

/** Puts LibRaw's source in `vendor/LibRaw`, unless this release is already there. */
export async function fetchLibRaw(): Promise<void> {
  if (existsSync(STAMP_FILE) && readFileSync(STAMP_FILE, 'utf8') === STAMP) {
    return;
  }
  const archive = await downloadArchive();
  rmSync(LIBRAW_FOLDER, { force: true, recursive: true });
  mkdirSync(LIBRAW_FOLDER, { recursive: true });
  unpackArchive(archive);
  writeFileSync(STAMP_FILE, STAMP);
}

/** Downloads the source archive, and throws unless it is the one expected. */
async function downloadArchive(): Promise<Uint8Array> {
  const response = await fetch(ARCHIVE_URL);
  if (!response.ok) {
    throw new Error(`Could not download ${ARCHIVE_URL}: HTTP ${response.status}.`);
  }
  const archive = new Uint8Array(await response.arrayBuffer());
  const actual = createHash('sha256').update(archive).digest('hex');
  if (actual !== SHA256) {
    throw new Error(
      `${ARCHIVE_URL} has SHA-256 ${actual}, not the expected ${SHA256}. ` +
        'Check the new file before changing the expected one.',
    );
  }
  return archive;
}

/** Unpacks what the addon needs from `archive` into `vendor/LibRaw`. */
function unpackArchive(archive: Uint8Array): void {
  // Windows, macOS and Linux each come with a different `tar`. All of them can read an archive that
  // is already decompressed from standard input, and unpack it into the folder they are started in.
  const members = NEEDED_PATHS.map((name) => `LibRaw-${VERSION}/${name}`);
  const { error, status } = spawnSync(
    'tar',
    ['-x', '-f', '-', '--strip-components=1', ...members],
    { cwd: LIBRAW_FOLDER, input: gunzipSync(archive), stdio: ['pipe', 'inherit', 'inherit'] },
  );
  if (status !== 0) {
    throw new Error(`Could not unpack LibRaw's source with tar (exit code ${status}).`, {
      cause: error,
    });
  }
}
