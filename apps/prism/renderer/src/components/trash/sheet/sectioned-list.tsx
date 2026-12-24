import { useVirtualizer } from '@tanstack/react-virtual';
import { type Key, type ReactNode, useRef } from 'react';

// A virtualizer, here TanStack Virtual's, mounts only the rows near the screen, so a long list
// stays light.
// Overscan is the rows past the edges of the screen that stay mounted, so a scroll finds them
// ready.

const HEADING_HEIGHT = 34;

/** The sheet's list of rows under headings, as many as there are, which fills the space left. */
export function SectionedList<Line>({
  lines,
  rowHeight,
  isHeading,
  keyOf,
  renderLine,
}: {
  /** The headings and the rows, in the order they show. */
  lines: Line[];
  /** How tall every row is, in pixels. */
  rowHeight: number;
  isHeading: (line: Line) => boolean;
  /** What tells a line from the others as the list changes. */
  keyOf: (line: Line, index: number) => Key;
  renderLine: (line: Line) => ReactNode;
}) {
  // TanStack Virtual's virtualizer changes in place, so React Compiler would keep showing
  // the lines it first rendered.
  'use no memo';
  const container = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: lines.length,
    estimateSize: (index) => {
      const line = lines[index];
      return line !== undefined && isHeading(line) ? HEADING_HEIGHT : rowHeight;
    },
    getItemKey: (index) => {
      const line = lines[index];
      return line === undefined ? index : keyOf(line, index);
    },
    getScrollElement: () => container.current,
    overscan: 10,
  });
  return (
    <div ref={container} className="min-h-0 flex-1 overflow-y-auto [--folder-cover:--spacing(8)]">
      <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => {
          const line = lines[item.index];
          return (
            line !== undefined && (
              <div
                key={item.key}
                className="absolute inset-x-0 top-0"
                style={{ height: item.size, transform: `translateY(${item.start}px)` }}
              >
                {renderLine(line)}
              </div>
            )
          );
        })}
      </div>
    </div>
  );
}
