import type { Browsing } from '#hooks/use-browsing';
import { useDeferredValue, useState } from 'react';

/** Steps through what the viewer browses, and says which entry the user likely steps to next. */
export function useStepping(browsing: Browsing) {
  // Which way the user last stepped, as they likely go on that way.
  const [direction, setDirection] = useState<-1 | 1>(1);
  // Deferred like the entry on screen, which it must be beside.
  const upcoming = useDeferredValue(browsing.neighbor?.(direction));
  return {
    /** Goes on to the next entry, and from the last to the first. */
    advance() {
      setDirection(1);
      browsing.step?.(1, true);
    },
    move(offset: -1 | 1) {
      setDirection(offset);
      browsing.step?.(offset);
    },
    upcoming,
  };
}
