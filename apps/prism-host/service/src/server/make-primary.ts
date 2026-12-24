import { keepFirstPrimaryRecord, readNewestPrimaryRecord } from '#auth/primary-records';
import { runHostTransaction } from '#database/open';
import { updateHostRole } from '#repositories/host-identity';
import type { HostRoleContext } from '#server/host-role-context';
import type { HostRole } from '@prism/shared';
import { hashPrimaryRecord, type SignedPrimaryRecord, signFirstPrimaryRecord } from '@prism/sync';

// Making this host its library's first primary. An owner's device asks for it over the network,
// and Prism Host's own window through the control API.

/** Why this host can't be made the library's primary now, or `null` if it can. */
export function refusalToMakePrimary(context: HostRoleContext): string | null {
  const { libraryId, role } = context.getHostIdentity();
  if (!libraryId) {
    return 'Choose the library folder on this host first.';
  }
  switch (role) {
    case 'read-only': {
      // It was the primary until an owner moved the role.
      return readNewestPrimaryRecord(context.db) && 'Another host is the library’s primary now.';
    }
    case 'primary': {
      return 'This host is already the library’s primary.';
    }
    case 'mirror': {
      // Its primary has to stop first; see `handleMovePrimaryRoute`.
      return 'A mirror takes over once its primary hands it the role.';
    }
    default: {
      return role satisfies never;
    }
  }
}

/**
 * Keeps the library's first primary record, which starts the operation log, and opens the library
 * again as a primary's. The record must have passed its checks, and nothing may refuse it.
 */
export async function becomePrimary(
  context: HostRoleContext,
  signedRecord: SignedPrimaryRecord,
): Promise<{ hostRole: HostRole }> {
  runHostTransaction(context.db, () => {
    keepFirstPrimaryRecord(context.db, {
      recordHash: hashPrimaryRecord(signedRecord.recordText),
      signedRecord,
    });
    updateHostRole(context.db, 'primary');
  });
  const updated = context.refreshHostIdentity();
  await context.onLibraryConfigured(updated);
  context.logBuffer?.info('library', 'This host is now the library’s primary.');
  context.onHostStateChanged();
  return { hostRole: updated.role };
}

export type MakePrimaryAtHostResult =
  | { hostRole: HostRole; kind: 'ok' }
  | { kind: 'refused'; reason: string };

/**
 * Makes this host the primary for someone at the host itself, who needs no owner's device: they
 * could reset who the owners are too. With no such device to sign the record, the host does.
 */
export async function makePrimaryAtHost(
  context: HostRoleContext,
  nowMs: number,
): Promise<MakePrimaryAtHostResult> {
  const identity = context.getHostIdentity();
  const reason = refusalToMakePrimary(context);
  if (reason !== null) {
    return { kind: 'refused', reason };
  }
  const signedRecord = signFirstPrimaryRecord({
    confirmedAtMs: nowMs,
    hostKey: identity.spkiFingerprint,
    libraryId: identity.libraryId ?? '',
    signer: { deviceId: identity.hostId, identity },
  });
  return { ...(await becomePrimary(context, signedRecord)), kind: 'ok' };
}
