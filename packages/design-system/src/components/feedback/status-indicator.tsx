import { cn } from '#cn';
import { Spinner } from '#components/feedback/spinner';
import { Pause } from 'lucide-react';
import { type ReactNode, useId } from 'react';

/** A row of a status's details: a kind of work, what of it is under way, and how far it is. */
export interface StatusDetail {
  label: string;
  value: string;
  /** Whether it is under way; a row that is not shows dimmed, keeping its place. */
  active: boolean;
  /** How far it has got, from 0 to 1, as a bar under the row. */
  progress?: number;
  /**
   * A short line under the bar, such as how long is left, for what does not fit beside the label.
   * A row that only sometimes has one gives `''` when it has none, so its height stays the same.
   */
  note?: string;
}

/** What a status's hint and panel show. */
export interface StatusDetails {
  title: string;
  items: readonly StatusDetail[];
  /** A control for the work, such as a button that pauses it. */
  action?: ReactNode;
}

/**
 * The rows of a status's details, under its title and beside its `action`. A long title wraps, to
 * two lines no taller than a button. An action too wide to leave the title 8rem goes below it.
 */
function Details({ title, items, action }: StatusDetails) {
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
        <p className="eyebrow flex-1 basis-32 text-balance whitespace-normal">{title}</p>
        {action}
      </div>
      <ul className="flex flex-col gap-1.5">
        {items.map(({ active, label, note, progress, value }) => (
          <li key={label} className={cn('flex flex-col gap-1', !active && 'text-label-tertiary')}>
            <span className="flex items-baseline justify-between gap-4">
              <span>{label}</span>
              <span className={cn('truncate tabular-nums', active && 'text-label-secondary')}>
                {value}
              </span>
            </span>
            {progress !== undefined && (
              <progress className="progress-bar" value={progress} aria-label={label} />
            )}
            {note !== undefined && (
              <span className={cn('min-h-lh self-end text-xs', active && 'text-label-secondary')}>
                {note}
              </span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/** What leads the status text: a pause sign while paused, a spinner while busy, else a dot. */
function StatusIcon({ busy, paused }: { busy: boolean; paused: boolean }) {
  if (paused) {
    return (
      <>
        <Pause size={11} className="fill-current" aria-hidden />
        <span className="sr-only">Paused:</span>
      </>
    );
  }
  return busy ? <Spinner size={11} /> : <span className="size-1.25 rounded-full bg-current" />;
}

/**
 * Status text led by a spinner while work is in progress, a pause sign while it is `paused`,
 * and a quiet dot once idle. With `details`, hovering or focusing it shows them in a popover of
 * a fixed size: every row always there, in its place, so one can be followed as it changes. The
 * popover stays open while the pointer is over it, so its `action` can be clicked.
 */
export function StatusIndicator({
  busy,
  paused = false,
  children,
  details,
}: {
  busy: boolean;
  paused?: boolean;
  children: ReactNode;
  details?: StatusDetails;
}) {
  const popover = useId();
  const content = (
    <>
      <StatusIcon busy={busy} paused={paused} />
      {children}
    </>
  );
  return (
    <>
      <span
        role="status"
        aria-busy={busy}
        className="text-label-secondary flex items-center gap-1.75 text-sm whitespace-nowrap"
      >
        {details ? (
          // Only a button or a link shows a popover as it is hovered or focused.
          <button
            type="button"
            // oxlint-disable-next-line react/no-unknown-property -- Interest invokers; typed in tooltip.tsx.
            interestfor={popover}
            className="rounded-control focus-visible:focus-ring flex cursor-default items-center gap-1.75"
          >
            {content}
          </button>
        ) : (
          content
        )}
      </span>
      {/*
       * Above, ending where the indicator ends, as it sits at the end of a bar at the bottom.
       * Unlike a tooltip's hint, the pointer can move into it: the browser keeps it open while
       * either the indicator or the popover is hovered. Outside the status, which would
       * otherwise read out each change of what is running.
       */}
      {details && (
        <div
          id={popover}
          popover="hint"
          className="popover-surface mb-1.5 w-80 px-3 py-2.5 [position-area:top_span-left] [position-try-fallbacks:flip-block]"
        >
          <Details title={details.title} items={details.items} action={details.action} />
        </div>
      )}
    </>
  );
}
