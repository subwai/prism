import { cn } from '#cn';
import { Spinner } from '#components/feedback/spinner';
import { Pause } from 'lucide-react';
import { type ReactNode, type ToggleEvent, useId, useState } from 'react';

/** A row of a status's details: a kind of work, what of it is under way, and how far it is. */
export interface StatusDetail {
  label: string;
  value: string;
  /** Whether it is under way; a row that is not shows dimmed, keeping its place. */
  active: boolean;
  /** How far it has got, from 0 to 1, as a bar under the row. */
  progress?: number;
}

/** What a status's hint and panel show. */
export interface StatusDetails {
  title: string;
  items: readonly StatusDetail[];
  /** A control for the work, such as a button that pauses it, shown in the panel only. */
  action?: ReactNode;
}

/** The rows of a status's details, under its title and beside its `action`. */
function Details({ title, items, action }: StatusDetails) {
  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-4">
        <p className="eyebrow">{title}</p>
        {action}
      </div>
      <ul className="flex flex-col gap-1.5">
        {items.map(({ active, label, progress, value }) => (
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

/** Above, ending where the indicator ends, as it sits at the end of a bar at the bottom. */
const ABOVE = 'mb-1.5 w-80 [position-area:top_span-left] [position-try-fallbacks:flip-block]';

/**
 * Status text led by a spinner while work is in progress, a pause sign while it is `paused`,
 * and a quiet dot once idle. With `details`, hovering or focusing it shows them in a hint of a
 * fixed size: every row always there, in its place, so one can be followed as it changes.
 * Clicking it opens them as a panel that stays open, which holds the details' `action`, until
 * a click elsewhere or Escape closes it.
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
  const hint = useId();
  const panel = useId();
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  // While the panel is open, the hint would cover it, so it is closed and not shown again.
  function onPanelToggle(event: ToggleEvent<HTMLDivElement>) {
    const isOpen = event.newState === 'open';
    setIsPanelOpen(isOpen);
    const hintElement = document.querySelector<HTMLElement>(`[id="${hint}"]`);
    if (isOpen && hintElement?.matches(':popover-open')) {
      hintElement.hidePopover();
    }
  }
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
          // Only a button or a link shows a hint as it is hovered or focused.
          <button
            type="button"
            popoverTarget={panel}
            // oxlint-disable-next-line react/no-unknown-property -- Interest invokers; typed in tooltip.tsx.
            interestfor={isPanelOpen ? undefined : hint}
            className="rounded-control focus-visible:focus-ring flex cursor-default items-center gap-1.75"
          >
            {content}
          </button>
        ) : (
          content
        )}
      </span>
      {/* Outside the status, which would otherwise read out each change of what is running. */}
      {details && (
        <>
          <div id={hint} popover="hint" className={cn('hint px-3 py-2.5', ABOVE)}>
            <Details title={details.title} items={details.items} />
          </div>
          <div
            id={panel}
            popover="auto"
            onToggle={onPanelToggle}
            className={cn('popover-surface px-3 py-2.5', ABOVE)}
          >
            <Details title={details.title} items={details.items} action={details.action} />
          </div>
        </>
      )}
    </>
  );
}
