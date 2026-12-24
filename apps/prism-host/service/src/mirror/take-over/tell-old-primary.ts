import type { LoadedHostIdentity } from '#auth/identity';
import type { HostDatabase } from '#database/open';
import { connectToPrimary } from '#mirror/primary/connect-to-source';
import { describeUnreachablePrimary, findAnsweringOrigin } from '#mirror/primary/find-primary';
import {
  deleteMirrorSource,
  findMirrorSource,
  type MirrorSource,
} from '#repositories/mirror-source';
import { listPrimaryRecords } from '#repositories/primary-records';
import { debug, errorMessage, formatAddressWithPort, RepeatingRun } from '@prism/shared';
import {
  HostRoleSchema,
  MAX_PRIMARY_RECORDS,
  MdnsHostBrowser,
  OPERATION_API_PATHS,
  type PrimaryRecordsResponse,
  type SyncTransportClient,
} from '@prism/sync';
import { object } from 'valibot';

const log = debug('host:primary');

const TRY_INTERVAL_MS = 30_000;

/** Finds the hosts that announce themselves on the local network, from `start` until `stop`. */
export type HostFinder = Pick<MdnsHostBrowser, 'list' | 'start' | 'stop'>;

/**
 * Tells the old primary, once it is back, that an owner made this host the primary while it was
 * gone, so that it stops writing. It believes the owners' signed records, not this host. Until it
 * has heard, this tries again every 30 seconds, even after a restart: at the address this host knew,
 * then where the old primary announces itself on the local network, as its address may have changed.
 *
 * Returns how to stop trying, or `null` if there is no old primary left to tell.
 */
export function tellOldPrimary(options: {
  /** Optional custom transport connector (for tests); defaults to pinned HTTP/2 mTLS. */
  connectPrimary?: (source: MirrorSource) => Promise<SyncTransportClient>;
  db: HostDatabase;
  host: LoadedHostIdentity;
  hostFinder?: HostFinder;
  tryIntervalMs?: number;
}): { close: () => Promise<void> } | null {
  const { connectPrimary, db, host, tryIntervalMs = TRY_INTERVAL_MS } = options;
  // Only a promoted mirror still has it: one the primary was moved to forgets it.
  const oldPrimary = findMirrorSource(db);
  if (!oldPrimary) {
    return null;
  }
  // Not once the old primary has heard, or this host was made a mirror of another host, which can
  // happen during a try.
  const isStillToTell = () => findMirrorSource(db)?.hostKey === oldPrimary.hostKey;
  const hostFinder = options.hostFinder ?? new MdnsHostBrowser();
  const run = new RepeatingRun(
    async (signal) => {
      if (!isStillToTell()) {
        return;
      }
      const client = connectPrimary
        ? await connectFirstAnswering(oldPrimary, hostFinder, connectPrimary)
        : await connectToPrimary(
            { ...oldPrimary, origin: await findOldPrimary(oldPrimary, host, hostFinder) },
            host,
          );
      await sendPrimaryRecords(db, client, signal);
      if (isStillToTell()) {
        deleteMirrorSource(db);
      }
      hostFinder.stop();
    },
    (error) => log('the old primary hasn’t heard yet: %s', errorMessage(error)),
  );
  const timer = setInterval(() => run.ask(), tryIntervalMs);
  timer.unref();
  hostFinder.start();
  run.ask();
  return {
    close: async () => {
      clearInterval(timer);
      hostFinder.stop();
      run.close();
      await run.underWay;
    },
  };
}

function candidateOriginsOf(oldPrimary: MirrorSource, hostFinder: HostFinder): string[] {
  const announcedOrigins = hostFinder
    .list()
    .filter(({ fingerprint }) => fingerprint === oldPrimary.hostKey)
    .map(({ address, port }) => `https://${formatAddressWithPort(address, port)}`);
  return [...new Set([oldPrimary.origin, ...announcedOrigins])];
}

async function connectFirstAnswering(
  oldPrimary: MirrorSource,
  hostFinder: HostFinder,
  connectPrimary: (source: MirrorSource) => Promise<SyncTransportClient>,
): Promise<SyncTransportClient> {
  const primaryOrigins = candidateOriginsOf(oldPrimary, hostFinder);
  for (const origin of primaryOrigins) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- tries each candidate origin in order
      return await connectPrimary({ hostKey: oldPrimary.hostKey, origin });
    } catch {
      // Nothing answers there, or another host does.
    }
  }
  throw new Error(describeUnreachablePrimary(primaryOrigins));
}

/**
 * Where the old primary answers now, with its own key. Anyone on the network can announce that key,
 * so an address found that way is only used once the host there has proved it holds the key.
 */
async function findOldPrimary(
  oldPrimary: MirrorSource,
  host: LoadedHostIdentity,
  hostFinder: HostFinder,
): Promise<string> {
  const primaryOrigins = candidateOriginsOf(oldPrimary, hostFinder);
  const origin = await findAnsweringOrigin({
    host,
    primaryKey: oldPrimary.hostKey,
    primaryOrigins,
  });
  if (origin === null) {
    throw new Error(describeUnreachablePrimary(primaryOrigins));
  }
  return origin;
}

/**
 * Sends the old primary every signed record over `client`, and closes that. Throws unless it then is
 * no longer a primary.
 */
async function sendPrimaryRecords(
  db: HostDatabase,
  client: SyncTransportClient,
  signal: AbortSignal,
): Promise<void> {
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
