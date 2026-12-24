import { useState } from 'react';

/** Something a button asked for that takes a while, for the button and the text beside it. */
export interface PendingAction {
  busy: boolean;
  /** Why the last action failed, or `null`. */
  error: string | null;
  clearError: () => void;
  /** Runs one action, keeping why it failed if it does. Answers whether it worked. */
  run: (action: () => Promise<unknown>) => Promise<boolean>;
}

/** Runs what a component's buttons ask for, one at a time. `describeError` words a failure. */
export function usePendingAction(describeError: (error: unknown) => string): PendingAction {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (actionError) {
      setError(describeError(actionError));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return { busy, clearError: () => setError(null), error, run };
}
