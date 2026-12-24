import { spawn } from 'node:child_process';
import type { FileHandle } from 'node:fs/promises';
import type { Readable } from 'node:stream';

/** Longer than any photo takes, even across a slow network share. */
const TIMEOUT_MS = 120_000;

/** A program to run on a file. */
export interface ProgramRun {
  /** The program's path, or its name if the system knows where it is. */
  program: string;
  args: string[];
  /** The file it reads as its standard input, opened for this run, so it is read from the start. */
  input: FileHandle;
  /** The file its output is written to, or left out to be given the output instead. */
  output?: FileHandle;
}

async function readAll(stream: Readable | null): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream ?? []) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * Runs a program and resolves with its output, empty if that goes to a file. Rejects with what the
 * program says went wrong if it fails, can't be started or takes too long.
 */
export async function runProgram({ args, input, output, program }: ProgramRun): Promise<Buffer> {
  const child = spawn(program, args, {
    stdio: [input.fd, output?.fd ?? 'pipe', 'pipe'],
    timeout: TIMEOUT_MS,
    windowsHide: true,
  });
  const ending = new Promise<{ code: number | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve({ code }));
  });
  const [{ code }, written, problems] = await Promise.all([
    ending,
    readAll(child.stdout),
    readAll(child.stderr),
  ]);
  if (code !== 0) {
    const [problem = ''] = problems.toString('utf8').trim().split('\n');
    throw new Error(problem || `It stopped with ${code === null ? 'no result' : `code ${code}`}.`);
  }
  return written;
}
