import { exifToolProgram } from '#exiftool';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

// Prism closes its library with `closeExifTool`, but a worker that crashes or is stopped never gets
// that far, so ExifTool has to notice by itself that nobody is left to give it work.

/** A program that keeps ExifTool running, as Prism's workers do, and never closes it. */
const KEEPS_EXIFTOOL_RUNNING = `
  const { ExifTool } = require(process.env.EXIFTOOL_VENDORED);
  const exifTool = new ExifTool({
    exiftoolArgs: ['-userParam', 'name=' + process.cwd(), '-stay_open', 'True', '-@', '-'],
    exiftoolPath: process.env.EXIFTOOL,
  });
  exifTool.version().then((version) => console.log(version));
  setInterval(() => {}, 1000);
`;

/**
 * Whether no process started in `folder` is left. Listing the processes on Windows takes many
 * seconds, but it doesn't let a folder be deleted while a process that started there is running.
 */
async function haveAllQuit(folder: string): Promise<boolean> {
  if (process.platform === 'win32') {
    return rmdir(folder).then(
      () => true,
      () => false,
    );
  }
  const { stdout } = await promisify(execFile)('ps', ['-axww', '-o', 'command']);
  return !stdout.includes(path.basename(folder));
}

test('ExifTool quits when the program that keeps it running is killed', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'exiftool-quits-'));
  const program = spawn(process.execPath, ['-e', KEEPS_EXIFTOOL_RUNNING], {
    cwd: folder,
    env: {
      ...process.env,
      EXIFTOOL: await exifToolProgram(),
      EXIFTOOL_VENDORED: createRequire(import.meta.url).resolve('exiftool-vendored'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  onTestFinished(async () => {
    program.kill('SIGKILL');
    await rmdir(folder).catch(() => null);
  });
  const started = await Promise.race([
    once(program.stdout, 'data').then(() => 'ExifTool started'),
    text(program.stderr),
  ]);
  expect(started).toBe('ExifTool started');
  await expect(haveAllQuit(folder)).resolves.toBe(false);
  program.kill('SIGKILL');
  await expect.poll(() => haveAllQuit(folder), { timeout: 10_000 }).toBe(true);
}, 30_000);
