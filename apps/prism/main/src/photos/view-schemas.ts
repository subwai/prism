import { checkSchema, ENTRY_ID, ID } from '#photos/id-schemas';
import {
  FILTER_FIELDS,
  type FilterField,
  MAX_FILTER_VALUES,
  MAX_SEARCH_LENGTH,
  MAX_VIEW_ROWS,
  offeredFilterValues,
  type ScreenContents,
  SORT_ORDERS,
  type TrashChoices,
  VIEW_DEPTHS,
  VIEW_ENTRY_KINDS,
  VIEW_MODES,
  type ViewPreferences,
  type ViewSpec,
} from '@prism/shared';
import {
  array,
  boolean,
  type GenericSchema,
  maxLength,
  maxValue,
  minValue,
  number,
  object,
  picklist,
  pipe,
  record,
  safeInteger,
  safeParse,
  strictObject,
  string,
  tuple,
} from 'valibot';

// `tuple` checks an array of a fixed length, whose places stand for fields.

const INVALID_VIEW = 'Invalid view.';
// Entries and folders the window may say it shows at once, more than any screen holds, and the
// galleries it may show them in, as many as the worker keeps views open.
const MAX_SHOWN = 65_536;
const MAX_SCREEN_VIEWS = 16;
const INVALID_SCREEN_CONTENTS = 'Invalid screen contents.';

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

/** How folders are viewed, with nothing else in it, as it is written to a file as it is. */
const VIEW_PREFERENCES: GenericSchema<unknown, ViewPreferences> = strictObject(
  { depth: picklist(VIEW_DEPTHS), descending: FLAG, mode: picklist(VIEW_MODES), sort: SORT_ORDER },
  INVALID_VIEW,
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

/** Checks what a view the window opens shows. */
export function requireViewSpec(spec: unknown): asserts spec is ViewSpec {
  checkSchema(VIEW_SPEC, spec);
}

/** Checks what the person chose in a plan to move entries to the Trash. */
export function requireTrashChoices(choices: unknown): asserts choices is TrashChoices {
  checkSchema(TRASH_CHOICES, choices);
}

/** Checks what the window says it has on show. */
export function requireScreenContents(value: unknown): asserts value is ScreenContents {
  checkSchema(SCREEN_CONTENTS, value);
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
  checkSchema(VIEW_RANGE, [version, start, count]);
}
