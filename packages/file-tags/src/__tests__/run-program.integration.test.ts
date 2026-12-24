import { runProgram } from '#run-program';
import { bytesOf, fileOf } from './files.ts';
import { open } from 'node:fs/promises';
import { expect, onTestFinished, test } from 'vitest';

// Node stands in for the program, given a line of JavaScript to run.

/** `file` opened with `flags` until the test ends. */
async function opened(file: string, flags: string) {
  const handle = await open(file, flags);
  onTestFinished(() => handle.close());
  return handle;
}

test('a program reads the input file, and its output is given back or written to a file', async () => {
  const input = await fileOf('input.txt', Buffer.from('a photo'));
  const args = ['-e', 'process.stdin.pipe(process.stdout)'];
  const output = await runProgram({
    args,
    input: await opened(input, 'r'),
    program: process.execPath,
  });
  expect(output.toString()).toBe('a photo');
  const target = `${input}-new`;
  const none = await runProgram({
    args,
    input: await opened(input, 'r'),
    output: await opened(target, 'wx+'),
    program: process.execPath,
  });
  expect(none).toHaveLength(0);
  expect((await bytesOf(target)).toString()).toBe('a photo');
});

test('a program that fails, or isn’t there, rejects with what went wrong', async () => {
  const input = await opened(await fileOf('input.txt', Buffer.from('a photo')), 'r');
  const failing = (script: string) =>
    runProgram({ args: ['-e', script], input, program: process.execPath });
  await expect(
    failing(String.raw`console.error("Error: No\nmore"); process.exitCode = 1`),
  ).rejects.toThrow(/^Error: No$/u);
  await expect(failing('process.exitCode = 3')).rejects.toThrow('code 3');
  await expect(runProgram({ args: [], input, program: 'no-such-program' })).rejects.toThrow(
    'ENOENT',
  );
});
