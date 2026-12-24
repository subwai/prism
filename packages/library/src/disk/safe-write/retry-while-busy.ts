import { isBusy } from '@prism/shared/fs-errors';
import { setTimeout as sleep } from 'node:timers/promises';

// Another writer can hold a file for a moment: a host writing under its narrow write lock for
// about 10 ms, or a Mac's SMB client sending the writes it held in its cache. A call that meets
// one waits a little and tries again, a few times, and then says the file is busy rather than
// failing or giving up quietly.

/** How often to try a call that finds its file busy, and how long to wait between tries. */
export interface BusyRetries {
  /** How many times to try in all, the first included. */
  attempts: number;
  /** How long to wait before each new try. */
  delayMs: number;
}

/** What a call tried again while its file was busy gave: its value, or that it stayed busy. */
export type Retried<Value> = { kind: 'done'; value: Value } | { kind: 'busy' };

/**
 * Runs `work`, and runs it again after `delayMs` each time it fails because its file is busy, up
 * to `attempts` tries in all. Any other failure is thrown at once.
 */
export async function retryWhileBusy<Value>(
  work: () => Promise<Value>,
  { attempts, delayMs }: BusyRetries,
): Promise<Retried<Value>> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return { kind: 'done', value: await work() };
    } catch (error) {
      if (!isBusy(error)) {
        throw error;
      }
    }
    if (attempt < attempts) {
      await sleep(delayMs);
    }
  }
  return { kind: 'busy' };
}
