import type { HostDatabase } from '#database/open';
import { hostIdentity } from '#database/schema';
import type { HostRole } from '@prism/sync';
import { eq } from 'drizzle-orm';

const SINGLETON_ID = 1;

/** Stored host identity row from `host_identity`. */
export interface HostIdentityRecord {
  certificatePem: string;
  hostId: string;
  libraryId: string | null;
  libraryRootPath: string | null;
  name: string;
  privateKeyPem: string;
  role: HostRole;
  spkiFingerprint: string;
}

/** Reads the host's singleton identity row, or returns `null` before first initialization. */
export function readHostIdentity(db: HostDatabase): HostIdentityRecord | null {
  const row = db
    .select({
      certificatePem: hostIdentity.certificatePem,
      hostId: hostIdentity.hostId,
      libraryId: hostIdentity.libraryId,
      libraryRootPath: hostIdentity.libraryRootPath,
      name: hostIdentity.name,
      privateKeyPem: hostIdentity.privateKeyPem,
      role: hostIdentity.role,
      spkiFingerprint: hostIdentity.spkiFingerprint,
    })
    .from(hostIdentity)
    .where(eq(hostIdentity.id, SINGLETON_ID))
    .get();
  return row ?? null;
}

/** Inserts the initial singleton identity row for a newly initialized host. */
export function insertHostIdentity(db: HostDatabase, record: HostIdentityRecord): void {
  db.insert(hostIdentity)
    .values({
      certificatePem: record.certificatePem,
      hostId: record.hostId,
      id: SINGLETON_ID,
      libraryId: record.libraryId,
      libraryRootPath: record.libraryRootPath,
      name: record.name,
      privateKeyPem: record.privateKeyPem,
      role: record.role,
      spkiFingerprint: record.spkiFingerprint,
    })
    .run();
}

/** Updates the host's configured library folder path and library ID. */
export function updateHostLibraryRoot(
  db: HostDatabase,
  options: { libraryId: string; libraryRootPath: string },
): void {
  db.update(hostIdentity)
    .set({
      libraryId: options.libraryId,
      libraryRootPath: options.libraryRootPath,
    })
    .where(eq(hostIdentity.id, SINGLETON_ID))
    .run();
}

/** Updates the host's display name. */
export function updateHostName(db: HostDatabase, name: string): void {
  db.update(hostIdentity).set({ name }).where(eq(hostIdentity.id, SINGLETON_ID)).run();
}
