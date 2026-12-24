import { formatHostActionError } from '#data/hosts/host-formatting';
import { useState } from 'react';

/** A change under way on a host, for the buttons that ask for it and the text beside them. */
export interface HostChange {
  busy: boolean;
  /** Why the last change failed, or `null`. */
  error: string | null;
  clearError: () => void;
  /** Runs one change, keeping why it failed if it does. Answers whether it worked. */
  run: (change: () => Promise<unknown>) => Promise<boolean>;
}

/** Runs a section's changes to a host, one at a time. */
export function useHostChange(): HostChange {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(change: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await change();
      return true;
    } catch (changeError) {
      setError(formatHostActionError(changeError));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { busy, clearError: () => setError(null), error, run };
}
