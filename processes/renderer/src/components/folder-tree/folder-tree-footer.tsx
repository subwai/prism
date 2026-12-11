import { COVER_SIZE } from '#data/entries';
import { SidebarFooter, Slider } from '@prism/design-system';
import { FolderOpen, Server, SlidersHorizontal } from 'lucide-react';

/** Names the open library and sizes the tree's folder covers. */
export function FolderTreeFooter({
  name,
  isHost = false,
  coverSize,
  onCoverSize,
}: {
  name: string;
  isHost?: boolean;
  coverSize: number;
  onCoverSize: (size: number) => void;
}) {
  return (
    <SidebarFooter>
      {isHost ? (
        <Server size={14} className="shrink-0" aria-hidden />
      ) : (
        <FolderOpen size={14} className="shrink-0" aria-hidden />
      )}
      <span className="truncate">{name}</span>
      <span className="ml-auto shrink-0">
        <Slider
          label="Folder cover size"
          icon={<SlidersHorizontal size={13} />}
          min={COVER_SIZE.min}
          max={COVER_SIZE.max}
          step={2}
          value={coverSize}
          defaultValue={COVER_SIZE.default}
          onChange={onCoverSize}
        />
      </span>
    </SidebarFooter>
  );
}
