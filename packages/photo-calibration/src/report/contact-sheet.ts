import { ACCELERATION_TEXT } from '#report/acceleration-text';
import { HEATMAP_COLORS, HEATMAP_LIMIT } from '#report/heatmap';
import { SCORE_COLUMNS } from '#report/score-columns';
import type { CaseResult, ScoredCase } from '#score-case';
import type { RenderAcceleration } from '@prism/photo-engine';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Photos are judged on a neutral grey page, as colors around them change how they look.
const STYLES = `
  body { background: #3a3a3a; color: #f2f2f2; font: 14px/1.5 system-ui, sans-serif; margin: 24px; }
  table { border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { padding: 4px 16px 4px 0; text-align: left; white-space: nowrap; }
  th { color: #c4c4c4; font-weight: 500; }
  a { color: inherit; }
  section { margin-top: 40px; }
  .images { display: grid; gap: 8px; grid-template-columns: repeat(4, minmax(0, 1fr)); }
  figure { margin: 0; }
  img { display: block; width: 100%; }
  figcaption, summary { color: #c4c4c4; }
  .scale { height: 12px; width: 240px; }
`;

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function scoresTable(results: ScoredCase[], firstCell: (result: ScoredCase) => string): string {
  const headings = ['Photo', ...SCORE_COLUMNS.map(({ heading }) => heading)];
  const rows = results.map((result) => [
    firstCell(result),
    ...SCORE_COLUMNS.map(({ text }) => escapeHtml(text(result))),
  ]);
  return `<table>
    <tr>${headings.map((heading) => `<th>${heading}</th>`).join('')}</tr>
    ${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('\n')}
  </table>`;
}

/** An image held in the page itself, so the page is one file. */
function figure(caption: string, image: Buffer, type: 'image/jpeg' | 'image/png'): string {
  const source = `data:${type};base64,${image.toString('base64')}`;
  return `<figure><img src="${source}" alt="${caption}"><figcaption>${caption}</figcaption></figure>`;
}

function caseSection(result: ScoredCase): string {
  const { adjustments, images, name } = result;
  const unsupported = adjustments.unsupported?.join(', ');
  return `<section id="${escapeHtml(name)}">
    <h2>${escapeHtml(name)}</h2>
    <div class="images">
      ${figure('Original', images.original, 'image/jpeg')}
      ${figure('Lightroom reference', images.reference, 'image/jpeg')}
      ${figure('Prism output', images.rendered, 'image/jpeg')}
      ${figure('ΔE heatmap', images.heatmap, 'image/png')}
    </div>
    ${scoresTable([result], () => escapeHtml(name))}
    ${unsupported === undefined ? '' : `<p>Prism can't show these edits: ${escapeHtml(unsupported)}.</p>`}
    <details><summary>Edits</summary><pre>${escapeHtml(JSON.stringify(adjustments, null, 2))}</pre></details>
  </section>`;
}

function heatmapScale(): string {
  const colors = HEATMAP_COLORS.map((color) => `rgb(${color.join(' ')})`).join(', ');
  return `<p>Heatmap: ΔE from 0 (dark) to ${HEATMAP_LIMIT} or more (light)</p>
  <div class="scale" style="background: linear-gradient(to right, ${colors})"></div>`;
}

function page(results: CaseResult[], acceleration: RenderAcceleration): string {
  const scored = results.filter((result) => result.kind === 'scored');
  const failed = results.filter((result) => result.kind === 'failed');
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Lightroom calibration</title>
<style>${STYLES}</style>
<h1>Lightroom calibration</h1>
<p>${ACCELERATION_TEXT[acceleration]}</p>
${scoresTable(scored, ({ name }) => `<a href="#${encodeURIComponent(name)}">${escapeHtml(name)}</a>`)}
${failed.map(({ name, reason }) => `<p>${escapeHtml(name)} couldn't be scored: ${escapeHtml(reason)}</p>`).join('\n')}
${heatmapScale()}
${scored.map((result) => caseSection(result)).join('\n')}
</html>
`;
}

/**
 * Writes `report.html` into `folder`, and gives its path. The page needs no other file. `acceleration`
 * says what ran the edits.
 */
export async function writeContactSheet(
  folder: string,
  results: CaseResult[],
  acceleration: RenderAcceleration,
): Promise<string> {
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, 'report.html');
  await writeFile(file, page(results, acceleration));
  return file;
}
