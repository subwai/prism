import { rememberedFile } from '#photos/main/remembered/remembered-file';
import { isViewPreferences } from '#photos/validate';
import type { ViewPreferences } from '@prism/shared';

const file = rememberedFile('view-preferences.json', isViewPreferences);

/** How folders were last viewed, in any library, if it remembers. */
export async function viewPreferences(): Promise<ViewPreferences | null> {
  return (await file.read()) ?? null;
}

/** Remembers how folders are viewed, for whichever folder opens next. */
export function rememberViewPreferences(preferences: ViewPreferences): Promise<void> {
  return file.write(preferences);
}
