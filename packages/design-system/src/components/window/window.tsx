import { cn } from '#cn';
import type { ReactNode } from 'react';

/**
 * Root of a window: fills it, and keeps text from being selected like native chrome. Screens
 * mark their own `main`, so a sidebar beside it stays a landmark of its own.
 */
export function Window({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex h-dvh flex-col overflow-hidden select-none', className)}>
      {children}
    </div>
  );
}

/**
 * The start of a title bar, as wide as the traffic lights macOS draws there. Where the system
 * draws none, it holds the app's own `menuButton` in their place.
 */
export function TitleBarStart({ menuButton }: { menuButton?: ReactNode }) {
  return <div className="w-traffic-lights flex shrink-0 items-center pl-2.5">{menuButton}</div>;
}

/** Invisible title bar for screens without a toolbar, so the window can still be dragged. */
export function TitleBar({ menuButton }: { menuButton?: ReactNode }) {
  return (
    <div className="drag h-titlebar absolute inset-x-0 top-0 flex items-center">
      <TitleBarStart menuButton={menuButton} />
    </div>
  );
}
