import { tv } from '#cn';
import { IconButton } from '#components/buttons/button';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

const banner = tv({
  base: 'text-warning flex items-center gap-2.5 px-5 py-2.25',
  variants: {
    placement: {
      floating:
        'rounded-card border-warning-border bg-warning-surface shadow-toast border backdrop-blur-xl',
      inline: 'bg-warning-fill shrink-0',
    },
  },
});

/**
 * Warning with optional actions, and a close button when it can be dismissed. `inline` runs
 * across the top of a view; `floating` is a card over media, such as a photo, placed by its
 * container. Polite rather than an alert: its text can update as a scan goes on, and each
 * update would interrupt.
 */
export function Banner({
  children,
  action,
  onDismiss,
  placement = 'inline',
}: {
  children: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  placement?: 'inline' | 'floating';
}) {
  return (
    <div role="status" className={banner({ placement })}>
      <div className="min-w-0 flex-1">{children}</div>
      {action}
      {onDismiss && (
        <IconButton label="Dismiss" onClick={onDismiss}>
          <X />
        </IconButton>
      )}
    </div>
  );
}
