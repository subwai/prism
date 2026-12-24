import { closeHostDatabase, openHostDatabase } from '#database/open';
import { findEditedFile, moveEditedFiles, saveEditedFile } from '#repositories/edited-files';
import {
  insertHostIdentity,
  readHostIdentity,
  updateHostLibraryRoot,
  updateHostName,
} from '#repositories/host-identity';
import {
  countActiveOwners,
  countActivePairedDevices,
  findPairedDeviceByFingerprint,
  findPairedDeviceById,
  insertPairedDevice,
  listPairedDevices,
  renamePairedDevice,
  revokeAllActiveOwners,
  revokePairedDevice,
  touchPairedDeviceLastSeen,
  updatePairedDeviceRole,
} from '#repositories/paired-devices';
import { describe, expect, it } from 'vitest';

describe('host repositories', () => {
  it('stores and updates the singleton host_identity row', () => {
    const db = openHostDatabase(':memory:');
    try {
      expect(readHostIdentity(db)).toBeNull();

      insertHostIdentity(db, {
        certificatePem: 'CERT',
        hostId: 'host-1',
        libraryId: null,
        libraryRootFileId: null,
        libraryRootPath: null,
        libraryVolumeId: null,
        name: 'Home NAS',
        privateKeyPem: 'KEY',
        role: 'read-only',
        spkiFingerprint: 'sha256:host1',
      });

      expect(readHostIdentity(db)).toEqual({
        certificatePem: 'CERT',
        hostId: 'host-1',
        libraryId: null,
        libraryRootFileId: null,
        libraryRootPath: null,
        libraryVolumeId: null,
        name: 'Home NAS',
        privateKeyPem: 'KEY',
        role: 'read-only',
        spkiFingerprint: 'sha256:host1',
      });

      updateHostLibraryRoot(db, {
        libraryId: 'lib-1',
        libraryRootFileId: '42',
        libraryRootPath: '/Photos',
        libraryVolumeId: 'vol-uuid-1',
      });
      updateHostName(db, 'Studio NAS');
      expect(readHostIdentity(db)).toMatchObject({
        libraryId: 'lib-1',
        libraryRootFileId: '42',
        libraryRootPath: '/Photos',
        libraryVolumeId: 'vol-uuid-1',
        name: 'Studio NAS',
      });
    } finally {
      closeHostDatabase(db);
    }
  });

  it('inserts, queries, updates, and revokes paired_devices rows', () => {
    const db = openHostDatabase(':memory:');
    try {
      insertPairedDevice(db, {
        deviceId: 'dev-1',
        lastSeenAtMs: null,
        name: 'Owner Mac',
        pairedAtMs: 1000,
        publicKeyFingerprint: 'sha256:aaa',
        revokedAtMs: null,
        role: 'owner',
      });
      insertPairedDevice(db, {
        deviceId: 'dev-2',
        lastSeenAtMs: 1500,
        name: 'Living Room iPad',
        pairedAtMs: 2000,
        publicKeyFingerprint: 'sha256:bbb',
        revokedAtMs: null,
        role: 'viewer',
      });

      // Duplicate SPKI fingerprint is rejected by the unique constraint.
      expect(() => {
        insertPairedDevice(db, {
          deviceId: 'dev-3',
          lastSeenAtMs: null,
          name: 'Impostor',
          pairedAtMs: 3000,
          publicKeyFingerprint: 'sha256:aaa',
          revokedAtMs: null,
          role: 'viewer',
        });
      }).toThrow();

      expect(countActiveOwners(db)).toBe(1);
      expect(countActivePairedDevices(db)).toBe(2);
      expect(findPairedDeviceById(db, 'dev-1')?.name).toBe('Owner Mac');
      expect(findPairedDeviceByFingerprint(db, 'sha256:bbb')?.deviceId).toBe('dev-2');
      expect(listPairedDevices(db).map((row) => row.deviceId)).toEqual(['dev-1', 'dev-2']);

      expect(renamePairedDevice(db, 'dev-2', 'Kitchen Mac')).toBe(true);
      expect(renamePairedDevice(db, 'missing', 'Nope')).toBe(false);
      expect(updatePairedDeviceRole(db, 'dev-2', 'member')).toBe(true);
      touchPairedDeviceLastSeen(db, 'dev-1', 5000);

      expect(findPairedDeviceById(db, 'dev-1')?.lastSeenAtMs).toBe(5000);
      expect(findPairedDeviceById(db, 'dev-2')).toMatchObject({
        name: 'Kitchen Mac',
        role: 'member',
      });

      expect(revokePairedDevice(db, 'dev-2', 6000)).toBe(true);
      expect(revokePairedDevice(db, 'dev-2', 7000)).toBe(false);
      expect(countActivePairedDevices(db)).toBe(1);

      expect(revokeAllActiveOwners(db, 8000)).toBe(1);
      expect(countActiveOwners(db)).toBe(0);
    } finally {
      closeHostDatabase(db);
    }
  });

  it('moves edited-file paths in a folder whose name has an emoji', () => {
    const db = openHostDatabase(':memory:');
    try {
      const write = { modifiedTimeMs: 1, opId: 'note-1', sizeBytes: 2 };
      saveEditedFile(db, 'Party 🎉/cake.jpg', write);
      moveEditedFiles(db, { from: 'Party 🎉', to: 'Birthday' });
      expect(findEditedFile(db, 'Birthday/cake.jpg')).toEqual(write);
    } finally {
      closeHostDatabase(db);
    }
  });
});
