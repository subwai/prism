import { findCases } from '#find-cases';
import { type CalibrationCommand, readCommandLine } from '#read-command-line';
import { ACCELERATION_TEXT } from '#report/acceleration-text';
import { writeContactSheet } from '#report/contact-sheet';
import { summaryTable } from '#report/summary-table';
import { type CaseResult, scoreCase } from '#score-case';
import path from 'node:path';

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
 * page to compare them by eye. The command fails when it can't be followed, there is no photo, or one
 * couldn't be scored.
 */
export async function calibrate(words: string[]): Promise<void> {
  let command: CalibrationCommand;
  try {
    command = readCommandLine(words, process.env.PRISM_CALIBRATION_DIR);
  } catch (error) {
    printProblem(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  const { acceleration, folder, out = DEFAULT_OUT } = command;

  const { cases, problems } = await findCases(fromCallersFolder(folder));
  for (const problem of problems) {
    printProblem(problem);
  }

  // One at a time, as a full-size RAW photo takes hundreds of megabytes while it renders.
  const results: CaseResult[] = [];
  for (const photo of cases) {
    print(`Rendering ${photo.name}…`);
    const result = await scoreCase(photo, acceleration);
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
  print(ACCELERATION_TEXT[acceleration]);
  const report = await writeContactSheet(fromCallersFolder(out), results, acceleration);
  print(`Compare them by eye in ${report}`);
  if (results.some(({ kind }) => kind === 'failed')) {
    process.exitCode = 1;
  }
}
