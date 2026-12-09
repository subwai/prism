import { tv } from '#cn';
import { IconButton } from '#components/buttons/button';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

const banner = tv({
  base: 'text-warning flex items-center',
  variants: {
    placement: {
      floating:
        'border-warning-border bg-warning-surface shadow-toast icon-xs gap-1.5 rounded-full border px-3 py-1 text-sm backdrop-blur-xl',
      inline: 'bg-warning-fill shrink-0 gap-2.5 px-5 py-2.25',
    },
  },
});

/**
 * Warning with optional actions, and a close button when it can be dismissed. `inline` runs
 * across the top of a view; `floating` is a card over media, such as a photo, placed by its
 * container, kept small as a pill so it covers little of the picture. Polite rather than an alert: its text can update as a scan goes on, and each
 * update would interrupt.
 */
export function Banner({
  children,
  icon,
  action,
  onDismiss,
  placement = 'inline',
}: {
  children: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  placement?: 'inline' | 'floating';
}) {
  return (
    <div role="status" className={banner({ placement })}>
      {icon}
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
