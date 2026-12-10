import { tv } from '#cn';
import { IconButton } from '#components/buttons/button';
import { X } from 'lucide-react';
import type { ReactNode } from 'react';

const banner = tv({
  base: 'flex items-center',
  variants: {
    placement: {
      floating:
        'material bg-hud/80 text-label icon-xs [&>svg]:text-warning/80 gap-2 rounded-full py-1.5 ps-2.5 pe-3.5 text-sm',
      inline: 'bg-warning-fill text-warning shrink-0 gap-2.5 px-5 py-2.25',
    },
  },
});

/**
 * Warning with optional actions, and a close button when it can be dismissed. `inline` runs
 * across the top of a view; `floating` sits over media, such as a photo, placed by its
 * container. It is a small pill of the same dark glass as the viewer's controls, so it covers
 * little of the picture and doesn't shout; only its icon keeps the warning colour. Polite rather
 * than an alert: its text can update as a scan goes on, and each update would interrupt.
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
