import { type ListVirtualizer, scrollOf } from '#components/capped-scroll/capped-scroll';
import { Unavailable } from '#components/viewer/unavailable';
import { isHostLibrary } from '#data/hosts/host-media-urls';
import { useCachedThumbnail, useLibrary, useThumbnailResult } from '#hooks/use-library';
import { cn } from '@prism/design-system';
import type { PhotoEntry } from '@prism/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a long list
// stays light.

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

/** The page's thumbnail, scaled up: the cached one, or else one made now. */
function PageThumbnail({ entry }: { entry: PhotoEntry }) {
  const cached = useCachedThumbnail(entry);
  const thumbnail = useThumbnailResult(entry.id);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  if (missing !== cached) {
    // A page's height until it loads, as the reader places the pages below it by their heights.
    return (
      <img
        src={cached}
        alt=""
        draggable={false}
        className={cn('block w-full', loaded !== cached && 'aspect-page bg-fill')}
        onLoad={() => setLoaded(cached)}
        onError={() => setMissing(cached)}
      />
    );
  }
  return thumbnail?.status === 'ready' ? (
    <img src={thumbnail.url} alt="" draggable={false} className="block w-full" />
  ) : (
    <div className="aspect-page bg-fill" />
  );
}

/**
 * The page's photo at the column's width, once it has a size. Until then the thumbnail stands
 * in, so the page never collapses: one with no height that then grows would count as above
 * the top, and the reader would scroll by the height it gained.
 */
function PagePhoto({ entry, url }: { entry: PhotoEntry; url: string }) {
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
        className={cn('block w-full', loaded !== url && 'hidden')}
        onLoad={() => setLoaded(url)}
      />
      {loaded !== url && <PageThumbnail entry={entry} />}
    </>
  );
}

function PageContent({ entry, url }: { entry: PhotoEntry; url: string | null | undefined }) {
  if (url) {
    return <PagePhoto entry={entry} url={url} />;
  }
  if (url === null) {
    return (
      <div className="aspect-page relative">
        <Unavailable
          title="Unable to display this page"
          shortTitle="Can’t open this page"
          description="The original may be missing or use an unsupported format."
        />
      </div>
    );
  }
  return <PageThumbnail entry={entry} />;
}

/** A page's photo at the column's width, or its thumbnail, scaled up, until it has decoded. */
export function Page({ entry }: { entry: PhotoEntry }) {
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
    <div ref={markOnScreen}>
      <PageContent entry={entry} url={url} />
    </div>
  );
}
