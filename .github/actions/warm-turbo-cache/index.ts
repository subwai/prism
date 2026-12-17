import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

interface RunSummary {
  execution: { attempted: number; cached: number };
  tasks: { hash: string }[];
}

const args = (process.env.TURBO_ARGS ?? '').trim().split(/\s+/u).filter(Boolean);
if (args.length === 0) {
  throw new Error('Pass Turbo arguments via TURBO_ARGS.');
}

const runsDir = path.join('.turbo', 'runs');
const cacheDir = path.join('.turbo', 'cache');
fs.rmSync(runsDir, { force: true, recursive: true });

// Run through the shell so Windows finds `pnpm`.
const result = spawnSync(`pnpm turbo ${args.join(' ')} --summarize`, {
  shell: true,
  stdio: 'inherit',
});
if (result.status !== 0) {
  throw new Error(`pnpm turbo ${args.join(' ')} exited with ${String(result.status ?? 1)}.`);
}

const summaryFile = fs.readdirSync(runsDir).find((name) => name.endsWith('.json'));
if (!summaryFile) {
  throw new Error('Turbo did not write a run summary.');
}
const summary = JSON.parse(fs.readFileSync(path.join(runsDir, summaryFile), 'utf8')) as RunSummary;
const changed = summary.execution.cached < summary.execution.attempted;

// Keep only the artifacts for this commit's hashes so `.turbo/cache` never grows across commits.
const keep = new Set(summary.tasks.map((task) => task.hash));
if (fs.existsSync(cacheDir)) {
  for (const entry of fs.readdirSync(cacheDir)) {
    const hash = entry.split(/[-.]/u)[0] ?? '';
    if (!keep.has(hash)) {
      fs.rmSync(path.join(cacheDir, entry), { force: true, recursive: true });
    }
  }
}
fs.rmSync(runsDir, { force: true, recursive: true });

if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, `changed=${String(changed)}\n`);
}
