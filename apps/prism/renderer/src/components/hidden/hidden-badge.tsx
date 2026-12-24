import { isDirectlyHidden, useHiddenStatus } from '#data/hidden/hidden-store';
import { EyeOff } from 'lucide-react';

/** Subtle badge on an explicitly hidden folder tile while hidden folders are unlocked. */
export function HiddenBadge({ folderId }: { folderId: string }) {
  const status = useHiddenStatus();
  if (!isDirectlyHidden(status, folderId)) {
    return null;
  }
  return (
    <span
      className="bg-hud/80 text-label-secondary pointer-events-none absolute top-1.5 left-1.5 flex size-5 items-center justify-center rounded-full backdrop-blur-sm"
      aria-label="Hidden folder"
    >
      <EyeOff size={12} aria-hidden />
    </span>
  );
}
