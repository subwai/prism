import { MAX_ID_LENGTH, requireEntryId } from '@prism/library';
import {
  FILTER_FIELDS,
  type FilterField,
  isInsideLibrary,
  MAX_FILTER_VALUES,
  MAX_SEARCH_LENGTH,
  MAX_VIEW_ROWS,
  offeredFilterValues,
  type OpenedFolders,
  type ScreenContents,
  SORT_ORDERS,
  type ThumbnailStillImage,
  type TrashChoices,
  VIEW_DEPTHS,
  VIEW_ENTRY_KINDS,
  VIEW_MODES,
  type ViewPreferences,
  type ViewSpec,
} from '@prism/shared';
import { MAX_PATH_TEXT } from '@prism/sync';
import path from 'node:path';
import {
  array,
  boolean,
  check as checkThat,
  type GenericSchema,
  type InferOutput,
  maxLength,
  maxValue,
  minValue,
  nonEmpty,
  number,
  object,
  picklist,
  pipe,
  record,
  regex,
  safeInteger,
  safeParse,
  strictObject,
  string,
  tuple,
} from 'valibot';

// `tuple` checks an array of a fixed length, whose places stand for fields.

// Folders the tree may remember opening or closing, more than any tree has on screen.
const MAX_OPENED_FOLDERS = 65_536;
const INVALID_VIEW = 'Invalid view.';
// Entries and folders the window may say it shows at once, more than any screen holds, and the
// galleries it may show them in, as many as the worker keeps views open.
const MAX_SHOWN = 65_536;
const MAX_SCREEN_VIEWS = 16;
const INVALID_SCREEN_CONTENTS = 'Invalid screen contents.';

/** An ID or name the window sent, which may be anything. */
const ID = pipe(
  string('Expected a nonempty string.'),
  nonEmpty('Expected a nonempty string.'),
  maxLength(MAX_ID_LENGTH, 'Expected a nonempty string.'),
);

const NOT_IN_LIBRARY = 'Expected an entry inside the library.';

/** The ID of an entry or folder the window sent, which must be inside the library. */
const ENTRY_ID = pipe(ID, checkThat(isInsideLibrary, NOT_IN_LIBRARY));

const FLAG = boolean(INVALID_VIEW);

/** The values a view's filter chooses of `field`: any names, or of those it offers. */
function filterValues(field: FilterField) {
  const offered = offeredFilterValues(field);
  return offered
    ? pipe(array(picklist(offered, INVALID_VIEW)), maxLength(offered.length, INVALID_VIEW))
    : pipe(
        array(ID, INVALID_VIEW),
        maxLength(MAX_FILTER_VALUES, `Choose at most ${MAX_FILTER_VALUES} values to filter by.`),
      );
}

/** A view's filter, each of its fields as `filterValues` checks it. */
const FILTER = object(
  Object.fromEntries(FILTER_FIELDS.map((field) => [field, filterValues(field)])) as Record<
    FilterField,
    ReturnType<typeof filterValues>
  >,
  INVALID_VIEW,
);

const SORT_ORDER = picklist(SORT_ORDERS, INVALID_VIEW);

/** What a view the window opens shows; typed as `ViewSpec`, so the two cannot drift apart. */
const VIEW_SPEC: GenericSchema<unknown, ViewSpec> = object(
  {
    descending: FLAG,
    directoryId: ENTRY_ID,
    filter: FILTER,
    recursive: FLAG,
    search: pipe(string(INVALID_VIEW), maxLength(MAX_SEARCH_LENGTH, INVALID_VIEW)),
    show: picklist(VIEW_ENTRY_KINDS, INVALID_VIEW),
    sort: SORT_ORDER,
    suggesting: FLAG,
  },
  INVALID_VIEW,
);

const KEEP_OR_TRASH = picklist(['keep', 'trash'], INVALID_VIEW);
const TRASH_DECISION = picklist(['keep', 'only', 'rescue', 'trash'], INVALID_VIEW);

/** What the person chose in a plan to move entries to the Trash; typed as `TrashChoices` too. */
const TRASH_CHOICES: GenericSchema<unknown, TrashChoices> = object(
  {
    decisions: record(ID, TRASH_DECISION, INVALID_VIEW),
    defaults: object(
      {
        conflict: picklist(['keep', 'rescue', 'trash'], INVALID_VIEW),
        empty: KEEP_OR_TRASH,
        inside: KEEP_OR_TRASH,
        leftover: KEEP_OR_TRASH,
      },
      INVALID_VIEW,
    ),
    depth: picklist(VIEW_DEPTHS, INVALID_VIEW),
  },
  INVALID_VIEW,
);

/** A folder the tree opened, `true`, or closed by hand. */
const OPENED_FOLDER = tuple([ID, boolean()]);

/** The folders the tree opened or closed by hand; typed as `OpenedFolders` too. */
const OPENED_FOLDERS: GenericSchema<unknown, OpenedFolders> = pipe(
  array(OPENED_FOLDER),
  maxLength(MAX_OPENED_FOLDERS, `Remember at most ${MAX_OPENED_FOLDERS} folders.`),
);

/** How folders are viewed, with nothing else in it, as it is written to a file as it is. */
const VIEW_PREFERENCES: GenericSchema<unknown, ViewPreferences> = strictObject(
  { depth: picklist(VIEW_DEPTHS), descending: FLAG, mode: picklist(VIEW_MODES), sort: SORT_ORDER },
  INVALID_VIEW,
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

/** A version, or a place in a view's rows. */
const COUNT = pipe(number(INVALID_VIEW), safeInteger(INVALID_VIEW), minValue(0, INVALID_VIEW));

/** A range of a view's rows, of at most `MAX_VIEW_ROWS`. */
const VIEW_RANGE = tuple([
  COUNT,
  COUNT,
  pipe(COUNT, maxValue(MAX_VIEW_ROWS, `Ask for at most ${MAX_VIEW_ROWS} rows at a time.`)),
]);

/** The rows a gallery shows of its view. */
const VISIBLE_ROWS = object({ end: COUNT, start: COUNT, viewId: ID }, INVALID_SCREEN_CONTENTS);

/** What the window has on show; typed as `ScreenContents` too. */
const SCREEN_CONTENTS: GenericSchema<unknown, ScreenContents> = object(
  {
    foldersToRead: pipe(
      array(ENTRY_ID, INVALID_SCREEN_CONTENTS),
      maxLength(MAX_SHOWN, INVALID_SCREEN_CONTENTS),
    ),
    shown: pipe(
      array(ENTRY_ID, INVALID_SCREEN_CONTENTS),
      maxLength(MAX_SHOWN, INVALID_SCREEN_CONTENTS),
    ),
    views: pipe(
      array(VISIBLE_ROWS, INVALID_SCREEN_CONTENTS),
      maxLength(MAX_SCREEN_VIEWS, INVALID_SCREEN_CONTENTS),
    ),
  },
  INVALID_SCREEN_CONTENTS,
);

/** Checks `value` against `schema`, throwing the first problem as a plain error. */
function check<Schema extends GenericSchema>(
  schema: Schema,
  value: unknown,
): asserts value is InferOutput<Schema> {
  const result = safeParse(schema, value);
  if (!result.success) {
    throw new Error(result.issues[0].message);
  }
}

export { isString, requireEntryId, requireString } from '@prism/library';

export function requireBoolean(value: unknown): asserts value is boolean {
  check(boolean(), value);
}

/** Checks what a view the window opens shows. */
export function requireViewSpec(spec: unknown): asserts spec is ViewSpec {
  check(VIEW_SPEC, spec);
}

/** Checks what the person chose in a plan to move entries to the Trash. */
export function requireTrashChoices(choices: unknown): asserts choices is TrashChoices {
  check(TRASH_CHOICES, choices);
}

/** Checks the folders the tree opened or closed by hand, as the window sent or a file kept them. */
export function requireOpenedFolders(value: unknown): asserts value is OpenedFolders {
  check(OPENED_FOLDERS, value);
}

/** Checks what the window says it has on show. */
export function requireScreenContents(value: unknown): asserts value is ScreenContents {
  check(SCREEN_CONTENTS, value);
}

/** Checks the folders the window asks the subfolders of. */
export function requireFolderIds(value: unknown): asserts value is string[] {
  check(FOLDER_IDS, value);
}

/** Checks the files on this computer picked to add to a library. */
export function requireFilePaths(value: unknown): asserts value is string[] {
  check(FILE_PATHS, value);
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
  check(OP_IDS, value);
}

/** Whether `value`, say as a file kept it, is the folders the tree opened or closed by hand. */
export function isOpenedFolders(value: unknown): value is OpenedFolders {
  return safeParse(OPENED_FOLDERS, value).success;
}

/** Whether `value`, as the window sent it or a file kept it, is what a view shows. */
export function isViewSpec(value: unknown): value is ViewSpec {
  return safeParse(VIEW_SPEC, value).success;
}

/** Whether `value`, as the window sent it or a file kept it, is how folders are viewed. */
export function isViewPreferences(value: unknown): value is ViewPreferences {
  return safeParse(VIEW_PREFERENCES, value).success;
}

/** Checks a range of a view's rows the window asks for, of at most `MAX_VIEW_ROWS`. */
export function requireViewRange(version: unknown, start: unknown, count: unknown): void {
  check(VIEW_RANGE, [version, start, count]);
}
