import { PhotoZoom, ZoomedPhoto, zoomToFit } from '#components/viewer/photo-zoom';
import { Unavailable } from '#components/viewer/unavailable';
import { OriginalVideo } from '#components/viewer/video/original-video';
import { setViewerPreferences, useViewerPreferences } from '#data/preferences/viewer-preferences';
import { useCachedThumbnail, useLibrary, useThumbnailResult } from '#hooks/use-library';
import { runCommand, useCommands } from '#keyboard/commands';
import { cn, LoadingState } from '@prism/design-system';
import { HEIF_CODECS_MISSING_MESSAGE, isHeif, type PhotoEntry } from '@prism/shared';
import { useQuery } from '@tanstack/react-query';
import { type CSSProperties, useRef, useState } from 'react';
import type { ReactZoomPanPinchContentRef } from 'react-zoom-pan-pinch';

// A codec is the part of the system that decodes an image format.

/**
 * The photo, zoomable, which switches between fitting the window and actual size. `url` is
 * `undefined` while it resolves and `null` if the original is unavailable.
 */
function OriginalPhoto({
  entry,
  url,
  onShown,
}: {
  entry: PhotoEntry;
  url: string | null | undefined;
  onShown?: () => void;
}) {
  const { fit } = useViewerPreferences();
  const zoom = useRef<ReactZoomPanPinchContentRef>(null);
  const thumbnail = useThumbnailResult(entry.id);
  const cached = useCachedThumbnail(entry);
  // The thumbnail made this session, or else the cached one, until it fails to load.
  const [uncached, setUncached] = useState(false);
  let placeholder = thumbnail?.status === 'ready' ? thumbnail.url : null;
  if (!placeholder && !uncached) {
    placeholder = cached;
  }
  // The placeholder's width over its height, once it has loaded.
  const [ratio, setRatio] = useState<number>();
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const failed = status === 'error' || url === null;
  /** Between fit and actual size, zooming in around `point` when there is one. */
  function toggleFit(point?: { clientX: number; clientY: number }) {
    setViewerPreferences({ fit: !fit });
    if (zoom.current) {
      zoomToFit(zoom.current, !fit, point);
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
      {status === 'loading' &&
        !failed &&
        (placeholder ? (
          <span className="group-fullscreen:p-0 @container-size absolute inset-0 flex items-center justify-center p-5">
            <img
              ref={(node) => {
                // A thumbnail the browser already decoded has its size before its load event.
                if (node?.complete && node.naturalWidth > 0) {
                  setRatio(node.naturalWidth / node.naturalHeight);
                }
              }}
              src={placeholder}
              alt=""
              // Sized to the picture once its shape is known, so it casts the photo's shadow.
              style={{ '--ratio': ratio } as CSSProperties}
              className={cn('contain-media shadow-photo', !ratio && 'invisible')}
              draggable={false}
              onLoad={(event) =>
                setRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)
              }
              onError={() => setUncached(true)}
            />
          </span>
        ) : (
          <LoadingState label="Loading photo…" className="absolute inset-0" />
        ))}
      {failed ? (
        <Unavailable
          title="Unable to display this photo"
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
          <PhotoZoom ref={zoom} onFitChange={(fitted) => setViewerPreferences({ fit: fitted })}>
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
 */
export function Original({
  entry,
  active,
  onFinished,
  onShown,
}: {
  entry: PhotoEntry;
  active: boolean;
  onFinished?: () => void;
  onShown?: () => void;
}) {
  const library = useLibrary();
  const markOnScreen = () => library.markEntryOnScreen(entry.id);
  // Its original is read once it is wanted on screen, as a thumbnail is. It is not read through
  // Suspense: React holds back revealing a boundary's content until 300 ms after its fallback
  // showed, which only the next render cuts short, so the last photo of a held arrow key waited.
  const url = useQuery(library.originalQuery(entry)).data;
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
        <OriginalPhoto key={entry.id} entry={entry} url={url} onShown={onShown} />
      )}
    </span>
  );
}
