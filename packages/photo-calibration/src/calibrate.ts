import { findCases } from '#find-cases';
import { writeContactSheet } from '#report/contact-sheet';
import { summaryTable } from '#report/summary-table';
import { type CaseResult, scoreCase } from '#score-case';
import path from 'node:path';
import { parseArgs } from 'node:util';

const USAGE =
  'Usage: pnpm -F @prism/photo-calibration calibrate <folder> [--out <folder>]\n' +
  'PRISM_CALIBRATION_DIR can name the folder of photos instead.';

/** Git ignores folders named `out`. */
const DEFAULT_OUT = path.resolve(import.meta.dirname, '../out');

function print(line: string): void {
  process.stdout.write(`${line}\n`);
}

function printProblem(line: string): void {
  process.stderr.write(`${line}\n`);
}

/** The folder a command names, from where the command was typed: pnpm moves to the package first. */
function fromCallersFolder(folder: string): string {
  return path.resolve(process.env.INIT_CWD ?? process.cwd(), folder);
}

/**
 * Scores every photo in a folder against Lightroom's export of it, then prints a table and writes a
 * page to compare them by eye. The command fails when there is no photo, or one couldn't be scored.
 */
export async function calibrate(commandLine: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: commandLine,
    options: { out: { type: 'string' } },
  });
  const [folder = process.env.PRISM_CALIBRATION_DIR] = positionals;
  if (!folder) {
    printProblem(USAGE);
    process.exitCode = 1;
    return;
  }

  const { cases, problems } = await findCases(fromCallersFolder(folder));
  for (const problem of problems) {
    printProblem(problem);
  }

  // One at a time, as a full-size RAW photo takes hundreds of megabytes while it renders.
  const results: CaseResult[] = [];
  for (const photo of cases) {
    print(`Rendering ${photo.name}…`);
    const result = await scoreCase(photo);
    if (result.kind === 'scored' && result.isReferenceConverted) {
      print('  Its reference is not in Display P3, so it was converted.');
    }
    results.push(result);
  }
  if (results.length === 0) {
    printProblem('Found no photo with a Lightroom export beside it.');
    process.exitCode = 1;
    return;
  }

  print(`\n${summaryTable(results)}\n`);
  const out = values.out === undefined ? DEFAULT_OUT : fromCallersFolder(values.out);
  print(`Compare them by eye in ${await writeContactSheet(out, results)}`);
  if (results.some(({ kind }) => kind === 'failed')) {
    process.exitCode = 1;
  }
}
