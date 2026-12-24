import { useHiddenActions } from '#components/hidden/hidden-provider';
import { useHiddenStatus } from '#data/hidden/hidden-store';
import { Banner, Button } from '@prism/design-system';
import { Eye } from 'lucide-react';

/** Shown across the top of the gallery while hidden folders are unlocked, with a quick Lock button. */
export function HiddenUnlockedBanner() {
  const status = useHiddenStatus();
  const hidden = useHiddenActions();
  if (!status.unlocked) {
    return null;
  }
  return (
    <Banner
      icon={<Eye size={14} aria-hidden />}
      action={
        <div className="flex items-center gap-1.5">
          <Button onClick={() => hidden.openSettings()}>Settings</Button>
          <Button variant="primary" onClick={() => hidden.lock()}>
            Lock
          </Button>
        </div>
      }
    >
      Hidden folders are visible
    </Banner>
  );
}
