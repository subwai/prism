import { normalizeLibraryPath } from '#paths/normalize';
import { NonEmptyShortText, PathText } from '#protocol/primitives';
import { check, pipe } from 'valibot';

/** A library-relative path to a file or folder, kept with its exact characters. */
export const LibraryPathSchema = pipe(
  PathText,
  check(
    (path) => normalizeLibraryPath(path).kind === 'valid',
    'Path must be a valid library-relative path.',
  ),
);

/** Like `LibraryPathSchema`, but `.` for the library's own root folder is allowed too. */
export const FolderPathSchema = pipe(
  PathText,
  check(
    (path) => normalizeLibraryPath(path, { allowRoot: true }).kind === 'valid',
    'Folder must be a valid library-relative path or ".".',
  ),
);

/** A single file or folder name, with no separators. */
export const NameSchema = pipe(
  NonEmptyShortText,
  check((name) => {
    const parsed = normalizeLibraryPath(name);
    return parsed.kind === 'valid' && parsed.value.segments.length === 1;
  }, 'Name must be one path segment.'),
);
