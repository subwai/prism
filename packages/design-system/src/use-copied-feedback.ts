import { useEffect, useRef, useState } from 'react';

/** How long a copy button says that it copied, unless a caller asks for another duration. */
const DEFAULT_COPIED_MS = 2000;

/**
 * Tracks temporary "Copied" button feedback: calling `markCopied` flips `copied` on, restarts any
 * earlier timer, and clears the timer on unmount.
 */
export function useCopiedFeedback(durationMs = DEFAULT_COPIED_MS) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, []);

  function markCopied() {
    if (!mounted.current) {
      return;
    }
    clearTimeout(timer.current);
    setCopied(true);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setCopied(false);
    }, durationMs);
  }

  return { copied, markCopied };
}
