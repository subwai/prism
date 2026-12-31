import { readdir } from 'node:fs/promises';
import path from 'node:path';

/** A photo to render, and Lightroom's export of it to compare with. */
export interface CalibrationCase {
  /** The file name the photo, its sidecar and its reference share, without an extension. */
  name: string;
  /** The path of the photo as the camera or scanner made it. */
  original: string;
  /** The path of the `.xmp` file with its edits. Left out when they are inside the photo. */
  sidecar?: string;
  /** The path of the image Lightroom exported. */
  reference: string;
}

/** What a folder of calibration photos holds. */
interface FoundCases {
  /** The photos to score, by name. */
  cases: CalibrationCase[];
  /** Why files were left out, a sentence each. */
  problems: string[];
}

const REFERENCE_NAME = /^(?<name>.+)\.reference\.(?:jpe?g|png)$/iu;
const SIDECAR_NAME = /\.xmp$/iu;

/** Pairs up the photos, sidecars and Lightroom exports in `folder` by their names. */
export async function findCases(folder: string): Promise<FoundCases> {
  const entries = await readdir(folder, { withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .toSorted((one, other) => one.localeCompare(other, 'en', { numeric: true }));
  const originals = files.filter((file) => !REFERENCE_NAME.test(file) && !SIDECAR_NAME.test(file));

  const found: FoundCases = { cases: [], problems: [] };
  const named = new Set<string>();
  for (const reference of files) {
    const name = REFERENCE_NAME.exec(reference)?.groups?.name;
    if (name === undefined) {
      continue;
    }
    named.add(name);
    const [original, ...others] = originals.filter((file) => path.parse(file).name === name);
    if (original === undefined) {
      found.problems.push(`Skipped ${reference}: there is no original named ${name}.`);
    } else if (others.length > 0) {
      const names = [original, ...others].join(', ');
      found.problems.push(`Skipped ${reference}: it could be of any of ${names}.`);
    } else {
      const sidecar = files.find(
        (file) => SIDECAR_NAME.test(file) && path.parse(file).name === name,
      );
      found.cases.push({
        name,
        original: path.join(folder, original),
        reference: path.join(folder, reference),
        ...(sidecar === undefined ? {} : { sidecar: path.join(folder, sidecar) }),
      });
    }
  }
  for (const original of originals.filter((file) => !named.has(path.parse(file).name))) {
    const { name } = path.parse(original);
    found.problems.push(`Skipped ${original}: there is no ${name}.reference.jpg.`);
  }
  return found;
}
