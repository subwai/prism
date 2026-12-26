import { type ListVirtualizer, scrollOf } from '#components/capped-scroll/capped-scroll';
import { Unavailable } from '#components/viewer/unavailable';
import type { ReaderFit } from '#data/entries';
import { isHostLibrary } from '#data/hosts/host-media-urls';
import { useCachedThumbnail, useLibrary, useThumbnailResult } from '#hooks/use-library';
import { cn } from '@prism/design-system';
import type { PhotoEntry } from '@prism/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a long list
// stays light.

const IMAGE_CLASS: Record<ReaderFit, string> = {
  height: 'block h-full w-auto max-w-none',
  screen: 'block size-full object-contain',
  width: 'block w-full',
};

const PLACEHOLDER_CLASS: Record<ReaderFit, string> = {
  height: 'aspect-page h-full bg-fill',
  screen: 'aspect-page h-full max-w-full bg-fill',
  width: 'aspect-page w-full bg-fill',
};

const WRAPPER_CLASS: Record<ReaderFit, string> = {
  height: 'h-full',
  screen: 'flex size-full items-center justify-center',
  width: 'w-full',
};

const UNAVAILABLE_CLASS: Record<ReaderFit, string> = {
  height: 'aspect-page relative h-full',
  screen: 'relative size-full',
  width: 'aspect-page relative w-full',
};

/**
 * Sizes every page that is rendered now, once scrolling rests.
 *
 * While turning, the virtualizer ignores pages resizing far from the one it turns to,
 * and their observer does not report them again, so they would keep their estimated
 * height and leave a gap. Sizing the rendered pages directly whenever scrolling rests
 * catches them up.
 */
export function resizeRenderedPages(instance: ListVirtualizer) {
  for (const node of instance.elementsCache.values()) {
    if (node.isConnected) {
      instance.resizeItem(
        instance.indexFromElement(node),
        instance.options.measureElement(node, undefined, instance),
      );
    }
  }
}

/**
 * The page at the top of the reader, or the last once it has scrolled to the end. Unscrolled,
 * the first is at the top, however tall the pages are: before they have heights they all fit,
 * which would otherwise count as the end.
 */
export function pageAt(virtualizer: ListVirtualizer) {
  const offset = virtualizer.scrollOffset ?? 0;
  if (offset === 0) {
    return 0;
  }
  // At the end of the whole list, which a capped scroller is shorter than.
  if (offset >= virtualizer.getTotalSize() - scrollOf(virtualizer).viewport - 1) {
    return virtualizer.options.count - 1;
  }
  return virtualizer.getVirtualItemForOffset(offset + 1)?.index ?? 0;
}

/** The page's thumbnail, scaled to match `fit`: the cached one, or else one made now. */
function PageThumbnail({ entry, fit }: { entry: PhotoEntry; fit: ReaderFit }) {
  const cached = useCachedThumbnail(entry);
  const thumbnail = useThumbnailResult(entry.id);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  if (missing !== cached) {
    // Holds the page's shape until its image loads, so pages below keep their place.
    return (
      <img
        src={cached}
        alt=""
        draggable={false}
        className={loaded === cached ? IMAGE_CLASS[fit] : PLACEHOLDER_CLASS[fit]}
        onLoad={() => setLoaded(cached)}
        onError={() => setMissing(cached)}
      />
    );
  }
  return thumbnail?.status === 'ready' ? (
    <img src={thumbnail.url} alt="" draggable={false} className={IMAGE_CLASS[fit]} />
  ) : (
    <div className={PLACEHOLDER_CLASS[fit]} />
  );
}

/**
 * The page's photo sized according to `fit`, once it has a size. Until then the thumbnail stands
 * in, so the page never collapses: one with no height that then grows would count as above
 * the top, and the reader would scroll by the height it gained.
 */
function PagePhoto({ entry, fit, url }: { entry: PhotoEntry; fit: ReaderFit; url: string }) {
  const [loaded, setLoaded] = useState<string | null>(null);
  return (
    <>
      <img
        ref={(node) => {
          // A photo the browser already decoded has its size before its load event.
          if (node?.complete && node.naturalWidth > 0) {
            setLoaded(url);
          }
        }}
        src={url}
        alt={entry.name}
        draggable={false}
        className={cn(IMAGE_CLASS[fit], loaded !== url && 'hidden')}
        onLoad={() => setLoaded(url)}
      />
      {loaded !== url && <PageThumbnail entry={entry} fit={fit} />}
    </>
  );
}

function PageContent({
  entry,
  fit,
  url,
}: {
  entry: PhotoEntry;
  fit: ReaderFit;
  url: string | null | undefined;
}) {
  if (url) {
    return <PagePhoto entry={entry} fit={fit} url={url} />;
  }
  if (url === null) {
    return (
      <div className={UNAVAILABLE_CLASS[fit]}>
        <Unavailable
          title="Unable to display this page"
          shortTitle="Can’t open this page"
          description="The original may be missing or use an unsupported format."
        />
      </div>
    );
  }
  return <PageThumbnail entry={entry} fit={fit} />;
}

/** A page's photo sized according to `fit`, or its thumbnail until it has decoded. */
export function Page({ entry, fit }: { entry: PhotoEntry; fit: ReaderFit }) {
  const library = useLibrary();
  const isHostPhoto = isHostLibrary(library.root) && entry.kind === 'image';
  // The original and thumbnail are read only while the page is rendered, so pages scrolled
  // past quickly leave the queue to the one the reader stops on.
  const markOnScreen = () => library.markEntryOnScreen(entry.id);
  const preview = useQuery({
    ...library.media.previewQuery(library.root.session, entry),
    enabled: isHostPhoto,
  });
  const original = useQuery({
    ...library.originalQuery(entry),
    enabled: !isHostPhoto || preview.data === null,
  });
  const url = isHostPhoto ? (preview.data ?? original.data) : original.data;
  return (
    <div ref={markOnScreen} className={WRAPPER_CLASS[fit]}>
      <PageContent entry={entry} fit={fit} url={url} />
    </div>
  );
}
