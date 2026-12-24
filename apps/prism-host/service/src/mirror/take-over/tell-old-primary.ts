import type { LoadedHostIdentity } from '#auth/identity';
import type { HostDatabase } from '#database/open';
import { connectToSource } from '#mirror/primary/connect-to-source';
import { deleteMirrorSource, findMirrorSource } from '#repositories/mirror-source';
import { listPrimaryRecords } from '#repositories/primary-records';
import { debug, errorMessage, RepeatingRun } from '@prism/shared';
import {
  HostRoleSchema,
  MAX_PRIMARY_RECORDS,
  OPERATION_API_PATHS,
  type PrimaryRecordsResponse,
} from '@prism/sync';
import { object } from 'valibot';

const log = debug('host:primary');

const TRY_INTERVAL_MS = 30_000;

/**
 * Tells the old primary, once it is back, that an owner made this host the primary while it was
 * gone, so that it stops writing. It believes the owners' signed records, not this host. Until it
 * has heard, this tries again every 30 seconds, even after a restart.
 *
 * Returns how to stop trying, or `null` if there is no old primary left to tell.
 */
export function tellOldPrimary(options: {
  db: HostDatabase;
  host: LoadedHostIdentity;
  tryIntervalMs?: number;
}): { close: () => Promise<void> } | null {
  const { db, host, tryIntervalMs = TRY_INTERVAL_MS } = options;
  // Only a promoted mirror still has it: one the primary was moved to forgets it.
  if (!findMirrorSource(db)) {
    return null;
  }
  const run = new RepeatingRun(
    async (signal) => {
      // Gone once the old primary has heard.
      if (findMirrorSource(db)) {
        await sendPrimaryRecords(db, host, signal);
        deleteMirrorSource(db);
      }
    },
    (error) => log('the old primary hasn’t heard yet: %s', errorMessage(error)),
  );
  const timer = setInterval(() => run.ask(), tryIntervalMs);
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

/** Sends the old primary every signed record. Throws unless it then is no longer a primary. */
async function sendPrimaryRecords(
  db: HostDatabase,
  host: LoadedHostIdentity,
  signal: AbortSignal,
): Promise<void> {
  const client = await connectToSource(db, host);
  try {
    const records = listPrimaryRecords(db, MAX_PRIMARY_RECORDS).map(({ signed }) => signed);
    const { body } = await client.requestJson({
      body: { records } satisfies PrimaryRecordsResponse,
      method: 'POST',
      path: OPERATION_API_PATHS.primaryRecords,
      schema: object({ hostRole: HostRoleSchema }),
      signal,
    });
    if (body.hostRole === 'primary') {
      throw new Error('It is still a primary.');
    }
  } finally {
    await client.close();
  }
}
