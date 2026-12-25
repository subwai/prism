import { checkSchema, ENTRY_ID, ID } from '#photos/id-schemas';
import { requireEntryId } from '@prism/library';
import type { EntryMenuOptions, OpenedFolders, ThumbnailStillImage } from '@prism/shared';
import { MAX_PATH_TEXT } from '@prism/sync';
import path from 'node:path';
import {
  array,
  boolean,
  check as checkThat,
  finite,
  type GenericSchema,
  maxLength,
  nonEmpty,
  number,
  object,
  optional,
  picklist,
  pipe,
  regex,
  safeParse,
  string,
  tuple,
} from 'valibot';

// `tuple` checks an array of a fixed length, whose places stand for fields.

// Folders the tree may remember opening or closing, more than any tree has on screen.
const MAX_OPENED_FOLDERS = 65_536;
const INVALID_ENTRY_MENU = 'Invalid entry menu options.';

/** A folder the tree opened, `true`, or closed by hand. */
const OPENED_FOLDER = tuple([ID, boolean()]);

/** The folders the tree opened or closed by hand; typed as `OpenedFolders` too. */
const OPENED_FOLDERS: GenericSchema<unknown, OpenedFolders> = pipe(
  array(OPENED_FOLDER),
  maxLength(MAX_OPENED_FOLDERS, `Remember at most ${MAX_OPENED_FOLDERS} folders.`),
);

/** Folders the tree asks about at once, or none for every folder. */
const FOLDER_IDS = pipe(
  array(ENTRY_ID),
  maxLength(MAX_OPENED_FOLDERS, `Ask about at most ${MAX_OPENED_FOLDERS} folders.`),
);

// Files added to a host library at once, more than anyone picks in one go.
const MAX_ADDED_FILES = 10_000;

/** A file on this computer, by its full path. */
const FILE_PATH = pipe(
  string(),
  nonEmpty(),
  maxLength(MAX_PATH_TEXT),
  checkThat((value) => path.isAbsolute(value) && !value.includes('\0'), 'Expected a full path.'),
);

/** Files on this computer that the person picked to add to a library. */
const FILE_PATHS = pipe(
  array(FILE_PATH),
  maxLength(MAX_ADDED_FILES, `Add at most ${MAX_ADDED_FILES} files at once.`),
);

/** A note's op ID: 32 hex digits. */
const OP_ID = pipe(string(), regex(/^[0-9a-f]{32}$/u, 'Expected an op ID.'));

/** Notes the window names by their op IDs. */
const OP_IDS = pipe(
  array(OP_ID),
  maxLength(MAX_ADDED_FILES, `Name at most ${MAX_ADDED_FILES} notes at once.`),
);

const FINITE_NUMBER = pipe(number(INVALID_ENTRY_MENU), finite(INVALID_ENTRY_MENU));

/** Where in the window to open an entry's right-click menu, in CSS pixels. */
const MENU_POSITION = object({ left: FINITE_NUMBER, top: FINITE_NUMBER }, INVALID_ENTRY_MENU);

/** How to show an entry's right-click menu; typed as `EntryMenuOptions` too. */
const ENTRY_MENU_OPTIONS: GenericSchema<unknown, EntryMenuOptions> = object(
  {
    isReadOnly: boolean(INVALID_ENTRY_MENU),
    kind: optional(picklist(['directory', 'image', 'video', 'file'], INVALID_ENTRY_MENU)),
    position: optional(MENU_POSITION),
  },
  INVALID_ENTRY_MENU,
);

export {
  isViewPreferences,
  isViewSpec,
  requireScreenContents,
  requireTrashChoices,
  requireViewRange,
  requireViewSpec,
} from '#photos/view-schemas';
export { isString, requireEntryId, requireString } from '@prism/library';

export function requireBoolean(value: unknown): asserts value is boolean {
  checkSchema(boolean(), value);
}

/** Checks the options the window sent to open an entry's right-click menu. */
export function requireEntryMenuOptions(value: unknown): asserts value is EntryMenuOptions {
  checkSchema(ENTRY_MENU_OPTIONS, value);
}

/** Checks the folders the tree opened or closed by hand, as the window sent or a file kept them. */
export function requireOpenedFolders(value: unknown): asserts value is OpenedFolders {
  checkSchema(OPENED_FOLDERS, value);
}

/** Checks the folders the window asks the subfolders of. */
export function requireFolderIds(value: unknown): asserts value is string[] {
  checkSchema(FOLDER_IDS, value);
}

/** Checks the files on this computer picked to add to a library. */
export function requireFilePaths(value: unknown): asserts value is string[] {
  checkSchema(FILE_PATHS, value);
}

// The largest still image of a video the window may send.
const MAX_STILL_IMAGE_BYTES = 32 * 1024 * 1024;

/** Checks a still image of a video that the window took, for the worker to make a thumbnail of. */
export function requireStillImage(value: unknown): asserts value is ThumbnailStillImage {
  const still = value as Partial<ThumbnailStillImage> | null;
  if (
    !still ||
    typeof still !== 'object' ||
    !(still.image instanceof Uint8Array) ||
    still.image.byteLength > MAX_STILL_IMAGE_BYTES
  ) {
    throw new Error('Invalid video still image.');
  }
  requireEntryId(still.entryId);
}

/** Checks the notes the window names by their op IDs. */
export function requireOpIds(value: unknown): asserts value is string[] {
  checkSchema(OP_IDS, value);
}

/** Whether `value`, say as a file kept it, is the folders the tree opened or closed by hand. */
export function isOpenedFolders(value: unknown): value is OpenedFolders {
  return safeParse(OPENED_FOLDERS, value).success;
}
