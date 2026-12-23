import { rememberedFile } from '#photos/main/remembered/remembered-file';
import { type InferOutput, literal, object, safeParse, string, variant } from 'valibot';

const LAST_LIBRARY = variant('kind', [
  object({
    kind: literal('folder'),
    /**
     * The folder the user picked, by its canonical path. Nothing looks for it on the disk, which
     * may be a share that is slow or offline.
     */
    root: string(),
  }),
  object({
    /** The paired Prism Host that serves the library. */
    hostId: string(),
    kind: literal('host'),
    /** The library's ID on that host. */
    libraryId: string(),
  }),
]);

/** The library opened last: a folder on this computer or a share, or one a Prism Host serves. */
export type LastLibrary = InferOutput<typeof LAST_LIBRARY>;

/**
 * The last library as the file keeps it. Versions before host libraries were remembered kept
 * only a folder's `root`, with no `kind`.
 */
export function readLastLibrary(value: unknown): LastLibrary | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const result = safeParse(LAST_LIBRARY, { kind: 'folder', ...value });
  return result.success ? result.output : undefined;
}

// Named from when only folders were remembered, and kept so an update still finds the last one.
const file = rememberedFile('last-folder.json', readLastLibrary);

/** The library to reopen after a reload or on the next launch, if it remembers one. */
export async function lastLibrary(): Promise<LastLibrary | null> {
  return (await file.read()) ?? null;
}

/** Remembers the library the user opened; losing it only means opening it by hand again. */
export function rememberLibrary(library: LastLibrary): Promise<void> {
  return file.write(library);
}
