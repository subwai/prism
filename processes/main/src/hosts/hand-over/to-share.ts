import { reporterOf } from '#hosts/hand-over/report';
import type { ToShareThreadAPI } from '#hosts/hand-over/thread-api';
import { errorMessage, type HandOverActivity, type WorkerClient } from '@prism/shared';

/** What a hand-over from a host to the share runs with. */
export interface ToShareRun {
  hostName: string;
  /** Names the hand-over, the same each time for one host and share, so a new run carries on. */
  handOverId: string;
  /** Reads the host's catalog and keeps pages in the share's. */
  catalogs: WorkerClient<ToShareThreadAPI>;
  /** Hears each change of how it is going. */
  report: (activity: HandOverActivity) => void;
}

/**
 * Hands this Mac's copy of the host's catalog to its catalog of the share, page by page, carrying
 * on where the share's last kept page of the same hand-over stopped. Resolves with how it ended,
 * never throwing: a hand-over that stopped says why in its activity.
 */
export async function runHandOverToShare(run: ToShareRun): Promise<HandOverActivity> {
  const { catalogs, handOverId } = run;
  const report = reporterOf({ direction: 'from-host', hostName: run.hostName }, run.report);
  report({ kind: 'counting' });
  let total = 0;
  let sent = 0;
  try {
    total = await catalogs.call('countLeft', '');
    const state = await catalogs.call('state');
    const isUnfinished = state.handOverId === handOverId && !state.isFinished;
    let resumeFrom = isUnfinished ? (state.resumeFrom ?? '') : '';
    sent = total - (await catalogs.call('countLeft', resumeFrom));
    for (;;) {
      report({ kind: 'sending', sent, total });
      const page = await catalogs.call('copyPage', { handOverId, resumeFrom });
      sent += page.files;
      if (page.isLast) {
        return report({ kind: 'done', sent: total });
      }
      ({ resumeFrom } = page);
    }
  } catch (error) {
    return report({ error: errorMessage(error), kind: 'failed', sent, total });
  }
}
