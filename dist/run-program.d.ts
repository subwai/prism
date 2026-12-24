import type { FileHandle } from 'node:fs/promises';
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
/**
 * Runs a program and resolves with its output, empty if that goes to a file. Rejects with what the
 * program says went wrong if it fails, can't be started or takes too long.
 */
export declare function runProgram({ args, input, output, program }: ProgramRun): Promise<Buffer>;
