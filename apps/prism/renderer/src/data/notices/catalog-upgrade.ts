import { useFollowedValue } from '#data/use-followed-value';
import { FollowedValue } from '@prism/shared';

/** What the window says while the catalog is being upgraded. */
export const UPGRADING_LABEL = 'Updating the catalog…';

/**
 * Whether the catalog is being upgraded as a folder opens, as the main process last told. The
 * loading screen shows it at launch, then the browser for as long as the window is open.
 */
const upgrading = new FollowedValue(false, ({ show }) => globalThis.app.photos.onUpgrading(show));

/**
 * Whether the catalog is being upgraded, which on a large one takes a minute or so. The build
 * prerenders the loading screen, before any folder opens.
 */
export function useCatalogUpgrading(): boolean {
  return useFollowedValue(upgrading);
}
