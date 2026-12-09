import { stableFraction } from '#stable-fraction';
import type { ComponentProps } from 'react';

/**
 * The longest a card waits before it arrives. Each card waits its own share of this, so a
 * screenful of cards settles in a scattered way rather than moving as one block.
 */
const LONGEST_ARRIVAL_WAIT_MS = 160;

/**
 * A card in a grid of photos, videos and folders: hovered, selected, and filled in the accent
 * while the grid has keyboard focus, as a `SidebarRow` is in a list. The grid takes focus and
 * the keys, and points at its cells with `aria-activedescendant`, so a cell only handles the
 * pointer.
 *
 * A card fades in, its foot a little ahead of its top, as it arrives, whether its view just opened or its row was
 * just read. Nothing moves, so whatever measures the card, such as a context menu opened below
 * the selection, finds it where it will stay.
 */
export function GridCell({
  arrivalKey,
  children,
  id,
  role,
  title,
  onPointerDown,
  onDoubleClick,
  onContextMenu,
  'aria-selected': ariaSelected,
  'aria-label': ariaLabel,
  'aria-description': ariaDescription,
  'aria-setsize': ariaSetSize,
  'aria-posinset': ariaPosInSet,
}: {
  /** Text that picks how long the card waits to arrive, such as its entry's id. */
  arrivalKey: string;
} & Pick<
  ComponentProps<'div'>,
  | 'children'
  | 'id'
  | 'role'
  | 'title'
  | 'onPointerDown'
  | 'onDoubleClick'
  | 'onContextMenu'
  | 'aria-selected'
  | 'aria-label'
  | 'aria-description'
  | 'aria-setsize'
  | 'aria-posinset'
>) {
  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/interactive-supports-focus, jsx-a11y/no-static-element-interactions
    <div
      id={id}
      role={role}
      aria-selected={ariaSelected}
      aria-label={ariaLabel}
      // oxlint-disable-next-line jsx-a11y/role-supports-aria-props -- ARIA 1.3 allows it on any role; the rule predates it.
      aria-description={ariaDescription}
      aria-setsize={ariaSetSize}
      aria-posinset={ariaPosInSet}
      title={title}
      // The wait looks random but stays the same for a card as it is drawn again.
      style={{
        animationDelay: `${Math.round(stableFraction(arrivalKey) * LONGEST_ARRIVAL_WAIT_MS)}ms`,
      }}
      className="rounded-card motion-safe:animate-card-enter hover:bg-fill aria-selected:bg-fill-strong aria-selected:in-focus-visible:bg-fill-focused flex min-w-0 cursor-default flex-col p-1.5"
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
    >
      {children}
    </div>
  );
}
