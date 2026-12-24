import type { HostDatabase } from '#database/open';
import { hostIdentity } from '#database/schema';
import type { HostRole } from '@prism/shared';
import { eq } from 'drizzle-orm';

const SINGLETON_ID = 1;

/** Stored host identity row from `host_identity`. */
export interface HostIdentityRecord {
  certificatePem: string;
  hostId: string;
  libraryId: string | null;
  libraryRootFileId: string | null;
  libraryRootPath: string | null;
  libraryVolumeId: string | null;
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
      libraryRootFileId: hostIdentity.libraryRootFileId,
      libraryRootPath: hostIdentity.libraryRootPath,
      libraryVolumeId: hostIdentity.libraryVolumeId,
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
      libraryRootFileId: record.libraryRootFileId,
      libraryRootPath: record.libraryRootPath,
      libraryVolumeId: record.libraryVolumeId,
      name: record.name,
      privateKeyPem: record.privateKeyPem,
      role: record.role,
      spkiFingerprint: record.spkiFingerprint,
    })
    .run();
}

/** The folder a library is in: its path, and the IDs of the folder and its disk. */
export interface LibraryRoot {
  libraryRootFileId?: string | null;
  libraryRootPath: string;
  libraryVolumeId?: string | null;
}

/** Updates the host's configured library folder path, library ID, and read-only volume identity. */
export function updateHostLibraryRoot(
  db: HostDatabase,
  options: LibraryRoot & { libraryId: string },
): void {
  db.update(hostIdentity)
    .set({
      libraryId: options.libraryId,
      libraryRootFileId: options.libraryRootFileId ?? null,
      libraryRootPath: options.libraryRootPath,
      libraryVolumeId: options.libraryVolumeId ?? null,
    })
    .where(eq(hostIdentity.id, SINGLETON_ID))
    .run();
}

/** Updates the recorded volume identity for the currently configured library root. */
export function updateHostLibraryVolumeIdentity(
  db: HostDatabase,
  options: { libraryRootFileId: string; libraryVolumeId: string },
): void {
  db.update(hostIdentity)
    .set({
      libraryRootFileId: options.libraryRootFileId,
      libraryVolumeId: options.libraryVolumeId,
    })
    .where(eq(hostIdentity.id, SINGLETON_ID))
    .run();
}

/** Updates the host's display name. */
export function updateHostName(db: HostDatabase, name: string): void {
  db.update(hostIdentity).set({ name }).where(eq(hostIdentity.id, SINGLETON_ID)).run();
}

/** Sets what this host is for its library; only a `primary` writes into it. */
export function updateHostRole(db: HostDatabase, role: HostRole): void {
  db.update(hostIdentity).set({ role }).where(eq(hostIdentity.id, SINGLETON_ID)).run();
}
