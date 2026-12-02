import { cn } from '#cn';
import type { ReactNode } from 'react';

/**
 * A panel of details down the right of what it describes, such as the viewer's Info panel. Its
 * title stays put while its body scrolls. Like the sidebar, its background lets the window's
 * vibrancy through.
 */
export function Inspector({
  title,
  label,
  accessory,
  className,
  children,
}: {
  /** What it shows at its top, such as the name of the photo it describes. */
  title: ReactNode;
  /** What assistive technology calls the panel, such as "Info". */
  label: string;
  /** Controls at the end of the title, such as a button to copy what it shows. */
  accessory?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <aside
      aria-label={label}
      className={cn(
        'w-inspector border-separator bg-sidebar flex max-w-[40vw] min-w-0 shrink-0 flex-col overflow-hidden border-l',
        className,
      )}
    >
      <div className="border-separator flex min-h-11 items-center gap-2 border-b py-2 pr-2 pl-4">
        <h2 className="text-label min-w-0 flex-1 truncate text-base font-semibold">{title}</h2>
        {accessory}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto py-3">{children}</div>
    </aside>
  );
}

/** A titled part of an inspector's body. */
export function InspectorSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5 px-4">
      <h3 className="eyebrow">{title}</h3>
      {children}
    </section>
  );
}
