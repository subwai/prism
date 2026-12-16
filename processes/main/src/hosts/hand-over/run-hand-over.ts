import type { HandOverThreadAPI } from '#hosts/hand-over/thread-api';
import { errorMessage, type HandOverActivity, type WorkerClient } from '@prism/shared';
import { handOverCatalog, type SyncTransportClient } from '@prism/sync';

/** What a hand-over runs with. */
export interface HandOverRun {
  hostName: string;
  /** Names the hand-over, the same each time for one share and host, so a new run carries on. */
  handOverId: string;
  /** Reads this Mac's catalog. */
  catalog: WorkerClient<HandOverThreadAPI>;
  /** Runs `send` with a connection to the host, again on a fresh one if the first closed. */
  withHost: <Result>(send: (client: SyncTransportClient) => Promise<Result>) => Promise<Result>;
  /** Hears each change of how it is going. */
  report: (activity: HandOverActivity) => void;
}

/**
 * Hands this Mac's catalog of the share to the host, page by page, reporting how far it has got.
 * Resolves with how it ended, never throwing: a hand-over that stopped says why in its activity.
 */
export async function runHandOver(run: HandOverRun): Promise<HandOverActivity> {
  const { catalog, hostName, report } = run;
  report({ hostName, kind: 'counting' });
  let total = 0;
  let sent = 0;
  let isFirstPage = true;
  const end = (activity: HandOverActivity) => {
    report(activity);
    return activity;
  };
  try {
    total = await catalog.call('countLeft', '');
    const ended = await run.withHost((client) =>
      handOverCatalog({
        client,
        handOverId: run.handOverId,
        onPageKept: (files) => {
          sent += files;
          report({ hostName, kind: 'sending', sent, total });
        },
        readPage: async (resumeFrom) => {
          // A hand-over carrying on from an earlier run starts where the host's last page stopped.
          if (isFirstPage) {
            isFirstPage = false;
            sent = total - (await catalog.call('countLeft', resumeFrom));
            report({ hostName, kind: 'sending', sent, total });
          }
          return catalog.call('readPage', resumeFrom);
        },
      }),
    );
    switch (ended.kind) {
      case 'handed-over': {
        return end({ hostName, kind: 'done', sent: total });
      }
      case 'host-needs-update': {
        return end({ hostName, kind: 'host-needs-update' });
      }
      default: {
        return ended satisfies never;
      }
    }
  } catch (error) {
    return end({ error: errorMessage(error), hostName, kind: 'failed', sent, total });
  }
}
