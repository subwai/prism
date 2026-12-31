import { SCORE_COLUMNS } from '#report/score-columns';
import type { CaseResult } from '#score-case';

/** The scores as lines of text in even columns, a photo each, with what went wrong for the others. */
export function summaryTable(results: CaseResult[]): string {
  const rows = [['Photo', ...SCORE_COLUMNS.map(({ heading }) => heading)]];
  const failures: string[] = [];
  for (const result of results) {
    if (result.kind === 'scored') {
      rows.push([result.name, ...SCORE_COLUMNS.map(({ text }) => text(result))]);
    } else {
      failures.push(`${result.name} couldn't be scored: ${result.reason}`);
    }
  }
  const widths = (rows[0] ?? []).map((_heading, column) =>
    Math.max(...rows.map((row) => row[column]?.length ?? 0)),
  );
  const lines = rows.map((row) =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join('  ')
      .trimEnd(),
  );
  return [...lines, ...failures].join('\n');
}
