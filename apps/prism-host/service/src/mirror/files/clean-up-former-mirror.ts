import type { HostDatabase } from '#database/open';
import { deleteExpiredKeptFiles } from '#mirror/files/kept-files';
import { debug, errorMessage, RepeatingRun } from '@prism/shared';

const log = debug('host:primary');

const LOOK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * Deletes the files this primary kept while it was a mirror, once each has been kept its time. It
 * keeps no new ones, so there is nothing left to do after that. Returns how to stop.
 */
export function cleanUpFormerMirror(options: {
  db: HostDatabase;
  /** The library's folder. */
  folder: string;
  nowMs: () => number;
}): { close: () => Promise<void> } {
  const run = new RepeatingRun(
    (signal) => deleteExpiredKeptFiles(options, signal),
    (error) => log('deleting old kept files failed: %s', errorMessage(error)),
  );
  const timer = setInterval(() => run.ask(), LOOK_INTERVAL_MS);
  timer.unref();
  run.ask();
  return {
    close: async () => {
      clearInterval(timer);
      run.close();
      await run.underWay;
    },
  };
}
