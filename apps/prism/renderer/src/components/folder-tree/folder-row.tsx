import { useEntryMenu } from '#components/entry-menu';
import type { TreeRow } from '#components/folder-tree/tree-rows';
import type { Slide } from '#components/folder-tree/use-tree-motion';
import { Thumbnail } from '#components/thumbnail';
import { isDirectlyHidden, useHiddenStatus } from '#data/hidden/hidden-store';
import { useShownEntry } from '#hooks/use-library';
import { cn, SidebarDisclosure, SidebarRow } from '@prism/design-system';
import { EyeOff } from 'lucide-react';
import type { CSSProperties } from 'react';

export function FolderRow({
  id,
  row,
  active,
  selected,
  expanded,
  expandable,
  onToggle,
  onNavigate,
  top,
  slide,
  leaving = false,
}: {
  id?: string;
  row: TreeRow;
  active: boolean;
  selected: boolean;
  expanded: boolean;
  expandable: boolean;
  onToggle: () => void;
  onNavigate: () => void;
  top: number;
  /** How it slides out from under the folder above it as it appears, or back as it leaves. */
  slide?: Slide;
  /** Hidden by closing a folder above it, so it slides away from `top`. */
  leaving?: boolean;
}) {
  const showEntryMenu = useEntryMenu();
  const hiddenStatus = useHiddenStatus();
  const isHidden = isDirectlyHidden(hiddenStatus, row.entry.id);
  // A rename shows at once, before the folder's contents are read again.
  const { name } = useShownEntry(row.entry);
  return (
    <SidebarRow
      id={id}
      role="treeitem"
      active={active}
      selected={selected}
      aria-label={name}
      aria-expanded={expandable ? expanded : undefined}
      aria-level={row.depth + 1}
      aria-posinset={row.position}
      aria-setsize={row.siblings}
      // Rows only move while the tree opens or closes a folder, so rows that appear for
      // any other reason, such as scrolling, stay put. Rows the folder shows or hides
      // slide in step with the rows below, clipped where they pass under the folder.
      className={cn(
        'absolute inset-x-2.5 top-0 h-[calc(var(--folder-cover)+--spacing(2.5))] duration-200 ease-swift motion-reduce:transition-none',
        slide
          ? 'transition-[--slide]'
          : 'translate-y-(--top) transition-none group-data-moving/tree:transition-[translate]',
        slide && (leaving ? '[--slide:1] starting:[--slide:0]' : 'starting:[--slide:1]'),
      )}
      onContextMenu={(event) => showEntryMenu(event, row.entry)}
      style={
        {
          '--top': `${top}px`,
          clipPath:
            slide && `inset(max(0px, ${slide.height}px * var(--slide) - ${slide.depth}px) 0 0)`,
          paddingLeft: 4 + Math.min(row.depth, 8) * 14,
          translate: slide && `0 calc(${top}px - ${slide.shift}px * var(--slide))`,
        } as CSSProperties
      }
    >
      <SidebarDisclosure expanded={expanded} onToggle={expandable ? onToggle : undefined} />
      {/* Not a button: a button would take focus from the tree when clicked, and the keys
          would then move the tree's row with nothing on screen showing it. Pressing here
          focuses the tree, which the keyboard uses. */}
      <div
        className="flex h-full min-w-0 flex-1 items-center gap-2 text-left"
        // Opens on press rather than release, as the collection selects.
        onPointerDown={(event) => event.button === 0 && onNavigate()}
        title={name}
      >
        <Thumbnail entry={row.entry} size="icon" />
        <span className="truncate">{name}</span>
        {isHidden && (
          <EyeOff
            size={13}
            className="text-label-tertiary ml-auto shrink-0"
            aria-label="Hidden folder"
          />
        )}
      </div>
    </SidebarRow>
  );
}
