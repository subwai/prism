/**
 * A file whose tags can't be read or written safely: one laid out otherwise than its format
 * allows, or in a way this package doesn't write. Nothing in the file was changed.
 */
export class TagsError extends Error {
  override name = 'TagsError';
}

/** Throws a `TagsError` that says what is wrong with the file. */
export function refuse(reason: string): never {
  throw new TagsError(reason);
}
