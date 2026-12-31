import { HiddenBadge } from '#components/hidden/hidden-badge';
import { LoadedImage } from '#components/loaded-image';
import { useVisible } from '#components/use-visible';
import { mayTileChange } from '#data/tree/folder-summary';
import { useCachedThumbnail, useLibrary, useThumbnailResult } from '#hooks/use-library';
import { useRating } from '#hooks/use-rating';
import { cn, EditedBadge, MediaCaption, RatingBadge } from '@prism/design-system';
import type { FolderCover, FolderSummary, PhotoEntry } from '@prism/shared';
import { File, Film, Folder, Image, ImageOff, Video } from 'lucide-react';
import { type ReactNode, useState } from 'react';

interface ThumbnailImageProps {
  /** A photo or video, or one of a folder's covers. */
  entry: PhotoEntry | FolderCover;
  iconSize: number;
  /** Whether the tile is on screen, which a thumbnail not cached yet waits for to be made. */
  visible: boolean;
  /** Shown in turn instead, while this one has no thumbnail, as a folder's other covers. */
  fallbacks?: FolderCover[];
  placeholder?: ReactNode;
  /** Shown instead of `placeholder` while the worker makes a thumbnail that was not cached. */
  whileMaking?: ReactNode;
}

/**
 * The cached thumbnail, which shows on the first frame it can, with no call to make it first.
 * One that is not cached fails to load, and is made once the tile is on screen instead.
 */
function ThumbnailImage({
  entry,
  iconSize,
  visible,
  fallbacks,
  placeholder,
  whileMaking,
}: ThumbnailImageProps) {
  const cached = useCachedThumbnail(entry);
  // The URL that failed, so a new one, as the file changes or a refresh reads it again, is tried.
  const [missing, setMissing] = useState<string | null>(null);
  // The last cached URL that painted for this entry, kept up while a replacement thumbnail streams
  // (such as after rating a photo on Prism Host changes its file size or modified time).
  const [lastLoaded, setLastLoaded] = useState<string | null>(null);
  const keptWhileMaking = lastLoaded ? (
    <LoadedImage src={lastLoaded} placeholder={whileMaking} fade={false} />
  ) : (
    whileMaking
  );
  // One made this session shows at once, as a tile scrolled back on screen would stand empty while
  // its cached one fails. A tile with an icon keeps it until the image made for it has loaded.
  const madeThisSession = useThumbnailResult(entry);
  if (madeThisSession?.status === 'ready') {
    const icon = missing === cached ? keptWhileMaking : placeholder;
    return <LoadedImage src={madeThisSession.url} placeholder={icon} fade={!lastLoaded} />;
  }
  if (missing === cached) {
    return (
      <MadeThumbnail
        entry={entry}
        iconSize={iconSize}
        visible={visible}
        fallbacks={fallbacks}
        placeholder={placeholder}
        whileMaking={keptWhileMaking}
      />
    );
  }
  return (
    <LoadedImage
      src={cached}
      placeholder={placeholder}
      onLoad={() => setLastLoaded(cached)}
      onError={() => setMissing(cached)}
    />
  );
}

/**
 * A thumbnail that was not cached. The worker makes it once the tile is on screen, also when it
 * is one of a folder's covers, and sends the result. Until then the tile shows `whileMaking`, or
 * else the placeholder, if any. An icon explains a picture that could not be made.
 */
function MadeThumbnail({
  entry,
  iconSize,
  visible,
  fallbacks,
  placeholder = null,
  whileMaking = placeholder,
}: ThumbnailImageProps) {
  const library = useLibrary();
  const markOnScreen = visible ? () => library.markEntryOnScreen(entry.id) : undefined;
  const result = useThumbnailResult(entry);
  let shown: ReactNode = whileMaking;
  const [next, ...rest] = fallbacks ?? [];
  if (result?.status === 'ready') {
    shown = <LoadedImage src={result.url} placeholder={whileMaking} />;
  } else if (result && next) {
    shown = (
      <ThumbnailImage
        key={next.id}
        entry={next}
        iconSize={iconSize}
        visible={visible}
        fallbacks={rest}
        placeholder={placeholder}
        whileMaking={whileMaking}
      />
    );
  } else if (result) {
    // A video that will not decode has no still image.
    const Icon = entry.kind === 'video' ? Film : ImageOff;
    shown = <Icon size={iconSize} strokeWidth={1.25} />;
  }
  return (
    <span ref={markOnScreen} className="contents">
      {shown}
    </span>
  );
}

/** What kind of entry a card is, beside its name in the caption and in place of a picture. */
const KIND_ICONS = { directory: Folder, file: File, image: Image, video: Video };

function placeholderIconSize(compact: boolean) {
  return compact ? 16 : 40;
}
function KindIcon({ kind, compact }: { kind: PhotoEntry['kind']; compact: boolean }) {
  const Icon = KIND_ICONS[kind];
  return <Icon size={placeholderIconSize(compact)} strokeWidth={1.25} />;
}

function FolderCoverContents({
  summary,
  compact,
  visible,
}: {
  /** `undefined` until the catalog has worked out the folder's tile. */
  summary: FolderSummary | undefined;
  compact: boolean;
  visible: boolean;
}) {
  const iconSize = placeholderIconSize(compact);
  const folderIcon = <KindIcon kind="directory" compact={compact} />;
  // Gallery tiles mark the folder in their caption; sidebar icons have none, so they show a
  // folder until the cover arrives. Both show one while a cover that was not cached is made, as
  // photos and videos do.
  const placeholder = compact ? folderIcon : null;
  let cover = placeholder;
  const [first, ...fallbacks] = summary?.covers ?? [];
  if (first) {
    cover = (
      <ThumbnailImage
        key={first.id}
        entry={first}
        iconSize={iconSize}
        visible={visible}
        fallbacks={fallbacks}
        placeholder={placeholder}
        whileMaking={folderIcon}
      />
    );
  } else if (summary && !summary.hasEntries && !compact) {
    // The caption names the folder, so the tile itself says there is nothing in it.
    cover = (
      <span className="flex flex-col items-center gap-1 text-xs">
        <KindIcon kind="directory" compact={false} />
        Empty
      </span>
    );
  } else if (summary !== undefined) {
    cover = folderIcon;
  }
  return cover;
}

/**
 * A folder's cover, from the folder's row in the catalog. The row may not have the whole cover
 * yet, as for a folder not read or with no photos of its own. While such a tile is on screen,
 * the worker reads the folder in the background, and the cover shows once the row is read again.
 */
function FolderThumbnail({
  entry,
  compact,
  visible,
}: {
  entry: PhotoEntry;
  compact: boolean;
  visible: boolean;
}) {
  const library = useLibrary();
  const readCoverWhileOnScreen =
    visible && mayTileChange(entry.summary)
      ? () => library.readTileWhileOnScreen(entry.id)
      : undefined;
  return (
    <span ref={readCoverWhileOnScreen} className="contents">
      <FolderCoverContents summary={entry.summary} compact={compact} visible={visible} />
    </span>
  );
}

/**
 * `card` fills a square grid cell; `icon` is the cover beside sidebar rows, as large as the
 * tree's `--folder-cover`. A `named` card captions its name beside an icon for its kind; the
 * filmstrip's are too small for names, so only its videos and folders are marked.
 */
export function Thumbnail({
  entry,
  size = 'card',
  named = false,
}: {
  entry: PhotoEntry;
  size?: 'card' | 'icon';
  named?: boolean;
}) {
  const { ref, visible } = useVisible(entry.id);
  const compact = size === 'icon';
  // Cached thumbnails paint on the first frame, as do folders' covers, which their rows hold;
  // thumbnails not cached wait to scroll into view to be made, and show an icon for the photo or
  // video meanwhile. A cached one shows no icon while it loads, which would flash on every scroll.
  const folder = entry.kind === 'directory';
  return (
    <div
      ref={ref}
      className={cn(
        'relative flex items-center justify-center overflow-hidden rounded-inner bg-fill text-label-quaternary',
        compact
          ? 'size-(--folder-cover) shrink-0 inset-ring inset-ring-separator'
          : 'aspect-square',
      )}
    >
      {folder && (
        <FolderThumbnail key={entry.id} entry={entry} compact={compact} visible={visible} />
      )}
      {!folder && (
        <ThumbnailImage
          key={entry.id}
          entry={entry}
          iconSize={placeholderIconSize(compact)}
          visible={visible}
          whileMaking={<KindIcon kind={entry.kind} compact={compact} />}
        />
      )}
      {!compact && <Caption entry={entry} named={named} />}
      {!compact && folder && <HiddenBadge folderId={entry.id} />}
      {!compact && <Stars entry={entry} />}
      {!compact && entry.adjustmentsHash && <EditedBadge />}
    </div>
  );
}

/** The stars a card's entry is rated, as soon as they are chosen. */
function Stars({ entry }: { entry: PhotoEntry }) {
  const { rating } = useRating(entry);
  return rating === undefined ? null : <RatingBadge stars={rating} />;
}

function Caption({ entry, named }: { entry: PhotoEntry; named: boolean }) {
  if (!named && entry.kind !== 'video' && entry.kind !== 'directory') {
    return null;
  }
  const Icon = KIND_ICONS[entry.kind];
  return <MediaCaption icon={<Icon />}>{named && entry.name}</MediaCaption>;
}
