import { debug, errorMessage } from '@prism/shared';
import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  array,
  type InferOutput,
  nullable,
  number,
  object,
  record,
  safeParse,
  string,
} from 'valibot';

const log = debug('host-worker:pinned');

const FoldersSchema = array(string());

const CountsSchema = object({
  heldBytes: number(),
  heldFiles: number(),
  wantedBytes: number(),
  wantedFiles: number(),
});

/**
 * How far the copies were brought up to date with the catalog, so a launch picks up from there
 * rather than going through every pinned folder again.
 */
const FolderRenameSchema = object({ from: string(), to: string() });

const PassProgressSchema = object({
  /** Every folder whose photos changed after this change number still needs a look. */
  checkedChangeNumber: number(),
  counts: CountsSchema,
  /** The catalog's epoch the progress is about; a new one means a new catalog. */
  epoch: string(),
  /** Folders renamed on the host since, whose copies move along before the next look. */
  renamedFolders: array(FolderRenameSchema),
  /** The vacated folders of every catch-up up to this change number are in `vacatedFolders`. */
  seenChangeNumber: number(),
  /**
   * The folders with downloads still to do, with what they were counted as. Every other folder
   * counted as exactly the copies it holds.
   */
  unfinishedFolders: record(string(), CountsSchema),
  /** Folders that photos or folders left since, which need a look. */
  vacatedFolders: array(string()),
});

const SavedPinsSchema = object({
  folders: FoldersSchema,
  progress: nullable(PassProgressSchema),
});

export type PassProgress = InferOutput<typeof PassProgressSchema>;

/** The pinned folders, and how far their copies were brought up to date, if that is known. */
export type SavedPins = InferOutput<typeof SavedPinsSchema>;

const NOTHING_SAVED: SavedPins = { folders: [], progress: null };

/**
 * Where the pinned folders of a host library are remembered on this Mac: a small JSON file beside
 * the library's catalog, as its outbox is, so a snapshot swap of the catalog leaves it alone.
 */
export function savedPinsFileBeside(catalogFile: string): string {
  const { dir, name } = path.parse(catalogFile);
  return path.join(dir, `${name}.pinned.json`);
}

/**
 * What `file` saved; nothing if it is missing or can't be read. A file of only the folders, as
 * the first build saved, gives no progress.
 */
export async function readSavedPins(file: string): Promise<SavedPins> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return NOTHING_SAVED;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    const onlyFolders = safeParse(FoldersSchema, parsed);
    if (onlyFolders.success) {
      return { folders: onlyFolders.output, progress: null };
    }
    const saved = safeParse(SavedPinsSchema, parsed);
    if (saved.success) {
      return saved.output;
    }
  } catch (error) {
    log('pinned folders unreadable: %s', errorMessage(error));
  }
  return NOTHING_SAVED;
}

/** Saves `saved` to `file`, whole: written beside it and then renamed over it. */
export async function writeSavedPins(file: string, saved: SavedPins): Promise<void> {
  const written = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(written, JSON.stringify(saved), 'utf8');
    await rename(written, file);
  } finally {
    await rm(written, { force: true });
  }
}
