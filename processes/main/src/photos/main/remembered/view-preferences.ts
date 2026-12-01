import { rememberedFile } from '#photos/main/remembered/remembered-file';
import { isViewPreferences } from '#photos/validate';
import type { ViewPreferences } from '@prism/shared';

/**
 * How folders are viewed as the file keeps them. Versions before views had a depth kept none,
 * and those views open direct, on each folder's own entries, as every view starts.
 */
function readPreferences(value: unknown): ViewPreferences | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const preferences = { depth: 'direct', ...value };
  return isViewPreferences(preferences) ? preferences : undefined;
}

const file = rememberedFile('view-preferences.json', readPreferences);

/** How folders were last viewed, in any library, if it remembers. */
export async function viewPreferences(): Promise<ViewPreferences | null> {
  return (await file.read()) ?? null;
}

/** Remembers how folders are viewed, for whichever folder opens next. */
export function rememberViewPreferences(preferences: ViewPreferences): Promise<void> {
  return file.write(preferences);
}
