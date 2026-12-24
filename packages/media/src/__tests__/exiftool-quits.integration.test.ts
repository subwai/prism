import { exifToolProgram } from '#exiftool';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { text } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { expect, onTestFinished, test } from 'vitest';

// Prism closes its library with `closeExifTool`, but a worker that crashes or is stopped never gets
// that far, so ExifTool has to notice by itself that nobody is left to give it work.

/** A program that keeps ExifTool running, as Prism's workers do, and never closes it. */
const KEEPS_EXIFTOOL_RUNNING = `
  const { ExifTool } = require(process.env.EXIFTOOL_VENDORED);
  const exifTool = new ExifTool({
    exiftoolArgs: ['-userParam', 'name=' + process.env.MARK, '-stay_open', 'True', '-@', '-'],
    exiftoolPath: process.env.EXIFTOOL,
  });
  exifTool.version().then((version) => console.log(version));
  setInterval(() => {}, 1000);
`;

/** The commands of every running process, one on each line. */
async function runningCommands(): Promise<string> {
  const [program, args]: [string, string[]] =
    process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Process).CommandLine']]
      : ['ps', ['-axww', '-o', 'command']];
  const { stdout } = await promisify(execFile)(program, args, { maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}

test('ExifTool quits when the program that keeps it running is killed', async () => {
  // Tells this ExifTool from those of tests that run at the same time.
  const mark = randomUUID();
  const program = spawn(process.execPath, ['-e', KEEPS_EXIFTOOL_RUNNING], {
    env: {
      ...process.env,
      EXIFTOOL: await exifToolProgram(),
      EXIFTOOL_VENDORED: createRequire(import.meta.url).resolve('exiftool-vendored'),
      MARK: mark,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  onTestFinished(() => {
    program.kill('SIGKILL');
  });
  const problems = text(program.stderr);
  const started = await Promise.race([
    once(program.stdout, 'data').then(() => 'ExifTool started'),
    once(program, 'close').then(async () => `It stopped: ${await problems}`),
    wait(20_000, 'ExifTool took over 20 s to start'),
  ]);
  expect(started).toBe('ExifTool started');
  expect(await runningCommands()).toContain(mark);
  program.kill('SIGKILL');
  await expect.poll(runningCommands, { timeout: 15_000 }).not.toContain(mark);
}, 60_000);
