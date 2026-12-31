import { PhotoZoom, ZoomedPhoto, zoomToFit } from '#components/viewer/photo-zoom';
import { PreviewImage } from '#components/viewer/preview-image';
import { Unavailable } from '#components/viewer/unavailable';
import { OriginalVideo } from '#components/viewer/video/original-video';
import { setViewerPreferences, useViewerPreferences } from '#data/preferences/viewer-preferences';
import { useCachedThumbnail, useLibrary, useThumbnailResult } from '#hooks/use-library';
import { useOriginalURL } from '#hooks/use-original-url';
import { runCommand, useCommands } from '#keyboard/commands';
import { cn, LoadingState } from '@prism/design-system';
import { HEIF_CODECS_MISSING_MESSAGE, isHeif, type PhotoEntry } from '@prism/shared';
import { useRef, useState } from 'react';
import type { ReactZoomPanPinchContentRef } from 'react-zoom-pan-pinch';

// A codec is the part of the system that decodes an image format.

/**
 * The photo, zoomable, which switches between fitting the window and actual size. `url` is
 * `undefined` while it resolves and `null` if the original is unavailable.
 */
function OriginalPhoto({
  entry,
  url,
  onZoomIn,
  onShown,
}: {
  entry: PhotoEntry;
  url: string | null | undefined;
  onZoomIn?: () => void;
  onShown?: () => void;
}) {
  const { fit } = useViewerPreferences();
  const zoom = useRef<ReactZoomPanPinchContentRef>(null);
  const thumbnail = useThumbnailResult(entry);
  const cached = useCachedThumbnail(entry);
  // The thumbnail made this session, or else the cached one.
  const placeholder = thumbnail?.status === 'ready' ? thumbnail.url : cached;
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const failed = status === 'error' || url === null;
  /** Between fit and actual size, zooming in around `point` when there is one. */
  function toggleFit(point?: { clientX: number; clientY: number }) {
    const nextFit = !fit;
    if (!nextFit) {
      onZoomIn?.();
    }
    setViewerPreferences({ fit: nextFit });
    if (zoom.current) {
      zoomToFit(zoom.current, nextFit, point);
    }
  }
  const commands = useCommands({ actualSize: () => toggleFit() }, { fallback: true });
  return (
    // Double-clicking goes full screen, or with Option (Alt) zooms around the pointer: pointer
    // shortcuts for what the keymap and the controls do from the keyboard.
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions
    <div
      ref={commands}
      className={cn('absolute inset-0', !fit && 'cursor-grab active:cursor-grabbing')}
      onDoubleClick={(event) => (event.altKey ? toggleFit(event) : runCommand('fullScreen'))}
    >
      {/*
        When the viewer opens, the grid thumbnail stands in, scaled up, until the original has
        decoded.
      */}
      {status === 'loading' && !failed && (
        <PreviewImage
          src={placeholder}
          fallback={<LoadingState label="Loading photo…" className="absolute inset-0" />}
        />
      )}
      {failed ? (
        <Unavailable
          preview={placeholder}
          title="Unable to display this photo"
          shortTitle="Can’t open this photo"
          description={
            // Windows reads HEIF only with codecs from the Store, which are often missing.
            globalThis.app.platform === 'win32' && isHeif(entry.name)
              ? HEIF_CODECS_MISSING_MESSAGE
              : 'The original may be missing or use an unsupported format.'
          }
          onShown={onShown}
        />
      ) : (
        url && (
          <PhotoZoom
            ref={zoom}
            onZoomIn={onZoomIn}
            onFitChange={(fitted) => {
              if (!fitted) {
                onZoomIn?.();
              }
              setViewerPreferences({ fit: fitted });
            }}
          >
            <ZoomedPhoto
              fit={fit}
              className={status === 'ready' ? '' : 'invisible'}
              src={url}
              alt={entry.name}
              onReady={() => {
                setStatus('ready');
                onShown?.();
              }}
              onError={() => {
                setStatus('error');
                onShown?.();
              }}
            />
          </PhotoZoom>
        )
      )}
    </div>
  );
}

/**
 * The selected photo or video. `active` is false while something covers it; `onFinished`,
 * during a slideshow, moves on once a video has played through. `onShown` is called once the
 * photo has decoded or the video has a frame to show, or either has failed.
 *
 * A photo whose original is slow to get, such as a RAW one, shows a screen-sized preview while it
 * fits the window, and its original as soon as the user zooms in; see `useOriginalURL`.
 */
export function Original({
  entry,
  active,
  isUnedited = false,
  onFinished,
  onShown,
}: {
  entry: PhotoEntry;
  active: boolean;
  /** Shows a photo as it was before the edits made to it in Lightroom. */
  isUnedited?: boolean;
  onFinished?: () => void;
  onShown?: () => void;
}) {
  const library = useLibrary();
  const { fit } = useViewerPreferences();
  const [zoomedEntryId, setZoomedEntryId] = useState<string | null>(null);
  const markOnScreen = () => library.markEntryOnScreen(entry.id);

  // Its preview or original is read once it is wanted on screen, as a thumbnail is. It is not read
  // through Suspense: React holds back revealing a boundary's content until 300 ms after its
  // fallback showed, which only the next render cuts short, so the last photo of a held arrow key
  // waited.
  const url = useOriginalURL(entry, !fit || zoomedEntryId === entry.id, isUnedited);

  return (
    <span ref={markOnScreen} className="contents">
      {entry.kind === 'video' ? (
        <OriginalVideo
          key={entry.id}
          entry={entry}
          url={url}
          active={active}
          onFinished={onFinished}
          onShown={onShown}
        />
      ) : (
        <OriginalPhoto
          key={entry.id}
          entry={entry}
          url={url}
          onZoomIn={() => setZoomedEntryId(entry.id)}
          onShown={onShown}
        />
      )}
    </span>
  );
}
