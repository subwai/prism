import type { HostDatabase } from '#database/open';
import { saveMirrorConfirmation } from '#repositories/mirror-confirmations';
import { findOperationLogHead } from '#repositories/operation-log-head';
import { findOldestOperationSequence, listOperationTextsAfter } from '#repositories/operations';
import {
  MAX_OPERATION_PAGE_TEXT,
  MAX_OPERATIONS_PER_PAGE,
  type OperationPageRequest,
  type OperationPageResponse,
} from '@prism/sync';

/**
 * Answers a mirror's request for the entries after `afterSequence`, and records that the mirror
 * has applied those up to it; see `@prism/sync`'s `protocol/operations.ts`. A mirror that names a
 * sequence past the log's last entry gets no entries; settling a mirror ahead of its primary is
 * the switching of primaries' work.
 */
export function readOperationPage(
  db: HostDatabase,
  options: { deviceId: string; nowMs: number; request: OperationPageRequest },
): OperationPageResponse {
  const { afterSequence, maxEntries = MAX_OPERATIONS_PER_PAGE } = options.request;
  const lastSequence = findOperationLogHead(db)?.lastSequence ?? 0;
  saveMirrorConfirmation(db, {
    confirmedAtMs: options.nowMs,
    confirmedSequence: Math.min(afterSequence, lastSequence),
    deviceId: options.deviceId,
  });
  if (afterSequence >= lastSequence) {
    return { entries: [], kind: 'entries', lastSequence };
  }
  const oldestSequence = findOldestOperationSequence(db) ?? lastSequence + 1;
  if (oldestSequence > afterSequence + 1) {
    return { kind: 'trimmed', oldestSequence };
  }
  const texts = listOperationTextsAfter(db, { afterSequence, limit: maxEntries });
  return { entries: fillPage(texts), kind: 'entries', lastSequence };
}

/** The entry texts that fit one page by size, and always the first, however long. */
function fillPage(texts: readonly { entryText: string }[]): string[] {
  const page: string[] = [];
  let length = 0;
  for (const { entryText } of texts) {
    length += entryText.length;
    if (page.length > 0 && length > MAX_OPERATION_PAGE_TEXT) {
      break;
    }
    page.push(entryText);
  }
  return page;
}
