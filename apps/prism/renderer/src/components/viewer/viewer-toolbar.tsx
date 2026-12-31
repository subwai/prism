import { type EntryRating, EntryStars } from '#components/entry-stars';
import { FullScreenButton } from '#components/viewer/full-screen-button';
import type { ReaderFit } from '#data/entries';
import { useViewParams } from '#hooks/use-view-params';
import { runCommand } from '#keyboard/commands';
import { useShortcut } from '#keyboard/shortcuts';
import {
  FloatingToolbar,
  FloatingToolbarDivider,
  IconButton,
  SegmentedControl,
} from '@prism/design-system';
import {
  ChevronLeft,
  ChevronRight,
  Fullscreen,
  Info,
  Maximize2,
  Minimize2,
  MoveHorizontal,
  MoveVertical,
  Pause,
  Play,
  SquareSplitHorizontal,
} from 'lucide-react';

/**
 * Browsing, the slideshow, page fit, zoom and full screen, whose buttons run the commands their
 * keys do, for the viewer's photos or the reader's pages.
 */
export function ViewerToolbar({
  item = 'photo',
  index,
  count,
  pageFit,
  onPageFit,
  actualSize,
  zoomed = false,
  beforeAfter,
  showsBefore = false,
  fullScreen,
  onFullScreen,
  rating,
  showInfo,
}: {
  /** What the controls browse, as their labels name it. */
  item?: 'photo' | 'page';
  index: number;
  count: number;
  /** How reader pages fit the window; left out outside the reader. */
  pageFit?: ReaderFit;
  onPageFit?: (fit: ReaderFit) => void;
  /**
   * Whether what is shown has an actual size to switch to, as a photo has and a video has not;
   * without it, there is no zoom button.
   */
  actualSize?: 'available' | 'unavailable';
  /** Whether the shown photo or page is zoomed past its fitted size. */
  zoomed?: boolean;
  /**
   * Whether the shown photo has Lightroom edits to turn off and on. Without it, there is no button
   * for that. Where there are none the button stays, disabled, so browsing never moves the others.
   */
  beforeAfter?: 'available' | 'unavailable';
  /** Whether the photo shows as it was before its edits. */
  showsBefore?: boolean;
  fullScreen: boolean;
  onFullScreen: () => void;
  /** The rating of what is shown, to change with its stars; left out where nothing is rated. */
  rating?: EntryRating;
  /** Whether the Info panel shows, which its button toggles; left out where there is none. */
  showInfo?: boolean;
}) {
  const shortcut = useShortcut();
  const { slideshow } = useViewParams();
  return (
    <FloatingToolbar label={item === 'page' ? 'Page controls' : 'Photo controls'}>
      <IconButton
        label={`Previous ${item}`}
        shortcut={shortcut('previous')}
        disabled={index <= 0}
        onClick={() => runCommand('previous')}
      >
        <ChevronLeft />
      </IconButton>
      <IconButton
        label={slideshow ? 'Pause slideshow' : 'Start slideshow'}
        shortcut={shortcut('slideshow')}
        disabled={count < 2}
        onClick={() => runCommand('slideshow')}
      >
        {slideshow ? <Pause /> : <Play />}
      </IconButton>
      <IconButton
        label={`Next ${item}`}
        shortcut={shortcut('next')}
        disabled={index === -1 || index >= count - 1}
        onClick={() => runCommand('next')}
      >
        <ChevronRight />
      </IconButton>
      <FloatingToolbarDivider />
      <span className="min-w-14 text-center tabular-nums">
        {index === -1 ? '–' : `${index + 1} / ${count.toLocaleString()}`}
      </span>
      <FloatingToolbarDivider />
      {pageFit && onPageFit && (
        <>
          <SegmentedControl
            label="Page size"
            value={pageFit}
            onChange={onPageFit}
            segments={[
              {
                icon: <Fullscreen />,
                label: 'Fit to screen',
                shortcut: shortcut('togglePageFit'),
                value: 'screen',
              },
              {
                icon: <MoveHorizontal />,
                label: 'Fit to width',
                shortcut: shortcut('togglePageFit'),
                value: 'width',
              },
              {
                icon: <MoveVertical />,
                label: 'Fit to height',
                shortcut: shortcut('togglePageFit'),
                value: 'height',
              },
            ]}
          />
          <FloatingToolbarDivider />
        </>
      )}
      {rating && (
        <>
          <EntryStars rating={rating} />
          <FloatingToolbarDivider />
        </>
      )}
      {actualSize && (
        <IconButton
          label={zoomed ? 'Fit to window' : 'View at actual size'}
          shortcut={shortcut('actualSize')}
          disabled={actualSize === 'unavailable'}
          onClick={() => runCommand('actualSize')}
        >
          {zoomed ? <Minimize2 /> : <Maximize2 />}
        </IconButton>
      )}
      {beforeAfter && (
        <IconButton
          label={showsBefore ? 'Show Lightroom edits' : 'Show without Lightroom edits'}
          shortcut={shortcut('toggleBeforeAfter')}
          disabled={beforeAfter === 'unavailable'}
          pressed={showsBefore}
          onClick={() => runCommand('toggleBeforeAfter')}
        >
          <SquareSplitHorizontal />
        </IconButton>
      )}
      {showInfo !== undefined && (
        <IconButton
          label={showInfo ? 'Hide info' : 'Show info'}
          shortcut={shortcut('info')}
          pressed={showInfo}
          onClick={() => runCommand('info')}
        >
          <Info />
        </IconButton>
      )}
      <FullScreenButton fullScreen={fullScreen} onToggle={onFullScreen} />
    </FloatingToolbar>
  );
}
