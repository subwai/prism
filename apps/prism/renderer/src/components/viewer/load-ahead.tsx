import { useLibrary } from '#hooks/use-library';
import { useOriginalURL } from '#hooks/use-original-url';
import type { PhotoEntry } from '@prism/shared';

/**
 * Loads `upcoming`, the photo the user likely steps to next, once the one on screen has loaded.
 *
 * Until then it loads `shown` alongside the viewer, so that stepping to a photo still loading here
 * carries on with it rather than starting again. Videos are left out.
 */
export function LoadAhead({
  shown,
  hasLoaded,
  upcoming,
}: {
  shown: PhotoEntry | null;
  /** Whether `shown` has loaded, or failed to. */
  hasLoaded: boolean;
  upcoming: PhotoEntry | undefined;
}) {
  const entry = hasLoaded ? upcoming : shown;
  // Keyed, so that going to another photo cancels the load of the one before.
  return entry?.kind === 'image' && <HiddenPhoto key={entry.id} entry={entry} />;
}

/**
 * Loads a photo as the viewer will first show it, fitted to the window, without showing it. One that
 * can't be read is left for the viewer to report, should the user step to it.
 *
 * Once this is gone, a load still under way is cancelled, unless the viewer shows the photo by then.
 */
function HiddenPhoto({ entry }: { entry: PhotoEntry }) {
  const library = useLibrary();
  const url = useOriginalURL(entry, false);
  // Photos load only while on screen, so this one counts as such.
  const markOnScreen = () => library.markEntryOnScreen(entry.id);
  return (
    <span ref={markOnScreen} hidden>
      {/* Chromium keeps a picture in memory for as long as an element shows it, even a hidden one. */}
      {url && <img src={url} alt="" />}
    </span>
  );
}
