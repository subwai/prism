import { MAX_ID_LENGTH } from '@prism/library';
import { isInsideLibrary } from '@prism/shared';
import {
  check as checkThat,
  type GenericSchema,
  type InferOutput,
  maxLength,
  nonEmpty,
  pipe,
  safeParse,
  string,
} from 'valibot';

/** An ID or name the window sent, which may be anything. */
export const ID = pipe(
  string('Expected a nonempty string.'),
  nonEmpty('Expected a nonempty string.'),
  maxLength(MAX_ID_LENGTH, 'Expected a nonempty string.'),
);

const NOT_IN_LIBRARY = 'Expected an entry inside the library.';

/** The ID of an entry or folder the window sent, which must be inside the library. */
export const ENTRY_ID = pipe(ID, checkThat(isInsideLibrary, NOT_IN_LIBRARY));

/** Checks `value` against `schema`, throwing the first problem as a plain error. */
export function checkSchema<Schema extends GenericSchema>(
  schema: Schema,
  value: unknown,
): asserts value is InferOutput<Schema> {
  const result = safeParse(schema, value);
  if (!result.success) {
    throw new Error(result.issues[0].message);
  }
}
