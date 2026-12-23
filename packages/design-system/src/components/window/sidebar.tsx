import { cn } from '#cn';
import { ResizeHandle } from '#components/window/resize-handle';
import { TitleBarStart } from '#components/window/window';
import { ChevronRight } from 'lucide-react';
import { type ComponentProps, type ReactNode, useId, useState } from 'react';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a long list
// stays light.

const MIN_WIDTH = 176;

/** The widest the sidebar may be: 35% of the window, as its `max-w-[35vw]` says. */
function maxWidth() {
  return Math.round(window.innerWidth * 0.35);
}

function clampWidth(width: number) {
  return Math.round(Math.min(Math.max(width, MIN_WIDTH), maxWidth()));
}

/**
 * Full-height source list, resized by dragging its right edge, and back to the theme's width
 * with a double-click on it. Its background lets the window's vibrancy through.
 *
 * Its caller keeps its width, `width`, say across launches; `undefined` is the theme's width.
 */
export function Sidebar({
  label,
  width,
  onWidthChange,
  children,
}: {
  label: string;
  width: number | undefined;
  /** Asks for a new width, or with none, for the theme's. */
  onWidthChange: (width?: number) => void;
  children: ReactNode;
}) {
  const id = useId();
  // The width it shows, which the window's size can hold below the one asked for.
  const [shown, setShown] = useState(MIN_WIDTH);

  return (
    <aside
      ref={(aside) => {
        if (!aside) {
          return;
        }
        // Measured while committing, so the first frame already says how wide it is.
        setShown(aside.offsetWidth);
        const observer = new ResizeObserver(() => setShown(aside.offsetWidth));
        observer.observe(aside);
        return () => observer.disconnect();
      }}
      id={id}
      aria-label={label}
      className="w-sidebar border-separator bg-sidebar relative flex max-w-[35vw] min-w-44 shrink-0 flex-col overflow-hidden border-r"
      style={width === undefined ? undefined : { width }}
    >
      {children}
      <ResizeHandle
        edge="right"
        label={`Resize ${label}`}
        controls={id}
        value={shown}
        min={MIN_WIDTH}
        max={maxWidth()}
        onResize={(next) => onWidthChange(clampWidth(next))}
        onReset={() => onWidthChange()}
      />
    </aside>
  );
}

/** Top of the sidebar, level with the traffic lights or `menuButton`; its controls align right. */
export function SidebarTitleBar({
  menuButton,
  children,
}: {
  menuButton?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="drag h-titlebar flex shrink-0 items-center justify-between pr-2.5">
      <TitleBarStart menuButton={menuButton} />
      <div className="flex items-center">{children}</div>
    </div>
  );
}

export function SidebarHeading({
  children,
  accessory,
}: {
  children: ReactNode;
  accessory?: ReactNode;
}) {
  return (
    <div className="text-label-tertiary flex items-center justify-between pt-1 pr-3 pb-1.5 pl-4.5 text-sm font-semibold">
      <span>{children}</span>
      {accessory}
    </div>
  );
}

/**
 * A selectable sidebar row. Positioning props let virtualized lists place rows; `active` marks
 * the keyboard position in a list that holds focus itself. `selected` is only exposed as
 * `aria-selected` when the row has a role that supports it, such as `treeitem`.
 */
export function SidebarRow({
  children,
  id,
  selected = false,
  active = false,
  className,
  style,
  role,
  onContextMenu,
  'aria-label': ariaLabel,
  'aria-level': ariaLevel,
  'aria-expanded': ariaExpanded,
  'aria-posinset': ariaPosInSet,
  'aria-setsize': ariaSetSize,
}: Pick<
  ComponentProps<'div'>,
  | 'children'
  | 'id'
  | 'className'
  | 'style'
  | 'role'
  | 'onContextMenu'
  | 'aria-label'
  | 'aria-level'
  | 'aria-expanded'
  | 'aria-posinset'
  | 'aria-setsize'
> & { selected?: boolean; active?: boolean }) {
  return (
    <div
      id={id}
      onContextMenu={onContextMenu}
      role={role}
      data-active={active || undefined}
      data-selected={selected || undefined}
      aria-selected={role ? selected : undefined}
      aria-label={ariaLabel}
      aria-level={ariaLevel}
      aria-expanded={ariaExpanded}
      aria-posinset={ariaPosInSet}
      aria-setsize={ariaSetSize}
      className={cn(
        // Controls inside draw no ring of their own; the row shows focus by filling, as the
        // selection does, in the accent. High contrast themes drop fills, so it keeps a ring.
        'flex h-8 items-center gap-0.5 rounded-control pr-2 data-selected:bg-fill-strong has-focus-visible:bg-fill-focused data-active:in-focus-visible:bg-fill-focused forced-colors:has-focus-visible:focus-ring forced-colors:data-active:in-focus-visible:focus-ring [&_button]:focus-visible:outline-none',
        className,
      )}
      style={style}
    >
      {children}
    </div>
  );
}

/**
 * The disclosure triangle at the start of a tree row, which turns down as the row expands. It
 * is only for the pointer: the tree, one tab stop, expands rows from the keyboard and tells
 * screen readers with `aria-expanded`. Without `onToggle` it holds the row's place, empty.
 */
export function SidebarDisclosure({
  expanded,
  onToggle,
}: {
  expanded: boolean;
  onToggle?: () => void;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex h-7 w-4 shrink-0 items-center justify-center text-label-tertiary',
        onToggle && 'cursor-pointer hover:text-label-secondary',
      )}
      onClick={onToggle}
    >
      {onToggle && (
        <ChevronRight
          size={13}
          className={cn(
            'transition-[rotate] duration-150 ease-swift motion-reduce:transition-none',
            expanded && 'rotate-90',
          )}
        />
      )}
    </span>
  );
}

export function SidebarFooter({ children }: { children: ReactNode }) {
  return (
    <div className="h-statusbar border-separator text-label-secondary flex shrink-0 items-center gap-2 border-t px-4.5 text-sm">
      {children}
    </div>
  );
}
