import { spawn } from 'node:child_process';
/** Longer than any photo takes, even across a slow network share. */
const TIMEOUT_MS = 120_000;
async function readAll(stream) {
    const chunks = [];
    for await (const chunk of stream ?? []) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}
/**
 * Runs a program and resolves with its output, empty if that goes to a file. Rejects with what the
 * program says went wrong if it fails, can't be started or takes too long.
 */
export async function runProgram({ args, input, output, program }) {
    const child = spawn(program, args, {
        stdio: [input.fd, output?.fd ?? 'pipe', 'pipe'],
        timeout: TIMEOUT_MS,
        windowsHide: true,
    });
    const ending = new Promise((resolve, reject) => {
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
