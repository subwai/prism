import { SlideshowForm } from '#components/frame-tv/slideshow-form';
import { SlideshowStatus } from '#components/frame-tv/slideshow-status';
import { useFrameTVStatus } from '#data/frame-tv/frame-tv-status';
import { useGlobalCommands } from '#keyboard/commands';
import { Dialog, DialogTitle, LoadingState } from '@prism/design-system';
import type { FrameTVStatus, ViewSpec } from '@prism/shared';
import { useId, useState } from 'react';

/** The view on show, whose photos the TV would show. */
interface ShownView {
  folderName: string;
  spec: ViewSpec;
}

function DialogContents({
  folderName,
  spec,
  status,
  onClose,
}: ShownView & { status: FrameTVStatus | null; onClose: () => void }) {
  switch (status?.kind) {
    case 'on': {
      return <SlideshowStatus status={status} onClose={onClose} />;
    }
    case 'off': {
      return (
        <SlideshowForm
          folderName={folderName}
          spec={spec}
          lastTV={status.lastTV}
          onClose={onClose}
        />
      );
    }
    default: {
      return <LoadingState label="Loading…" />;
    }
  }
}

function ShowOnTVDialog({ folderName, spec, onClose }: ShownView & { onClose: () => void }) {
  const titleId = useId();
  const status = useFrameTVStatus();
  return (
    <Dialog labelledBy={titleId} onClose={onClose} size="small">
      <DialogTitle id={titleId}>Show on Frame TV</DialogTitle>
      <DialogContents folderName={folderName} spec={spec} status={status} onClose={onClose} />
    </Dialog>
  );
}

/** Opens the dialog to show the current view's photos on a Frame TV, from the View menu. */
export function ShowOnTV({ folderName, spec }: ShownView) {
  const [isOpen, setIsOpen] = useState(false);
  useGlobalCommands({ showOnTV: () => setIsOpen(true) });
  return (
    isOpen && (
      <ShowOnTVDialog folderName={folderName} spec={spec} onClose={() => setIsOpen(false)} />
    )
  );
}
