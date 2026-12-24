import { revokeAllOwners } from '#auth/devices';
import { loadOrCreateHostIdentity } from '#auth/identity';
import { createPairingState } from '#auth/pairing-window';
import { removeSetupCodeFile, updateSetupCodeFile } from '#auth/setup-code-file';
import { closeHostDatabase, openHostDatabase } from '#database/open';
import { insertPairedDevice } from '#repositories/paired-devices';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { openInitialSetupWindowIfNeeded } from '#server/host-server-helpers';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

function readSetupCodeFile(dataDir: string): { code: string; hostName: string } | null {
  const file = path.join(dataDir, 'setup-code.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

describe('the setup-code file the installers show', () => {
  it('holds the setup code only while the host waits for an owner and removes it on stop', () => {
    const dataDir = makeTrackedTempDir(tempDirs);
    const db = openHostDatabase(':memory:');
    try {
      const identity = loadOrCreateHostIdentity(db, { name: 'Studio Host' });
      const pairingState = createPairingState();
      let nowMs = 1_700_000_000_000;
      const host = { db, nowMs: () => nowMs, options: { dataDir }, pairingState };

      const code = openInitialSetupWindowIfNeeded(db, pairingState, { dataDir }, () => nowMs);
      expect(code).not.toBeNull();
      updateSetupCodeFile(host, identity);
      expect(readSetupCodeFile(dataDir)).toMatchObject({ code, hostName: 'Studio Host' });

      // Once an owner pairs, the setup-code file is removed.
      insertPairedDevice(db, {
        deviceId: 'owner-1',
        lastSeenAtMs: null,
        name: 'Owner Mac',
        pairedAtMs: nowMs,
        publicKeyFingerprint: `sha256:${'1'.repeat(64)}`,
        revokedAtMs: null,
        role: 'owner',
      });
      updateSetupCodeFile(host, identity);
      expect(readSetupCodeFile(dataDir)).toBeNull();

      // Revoking all owners and opening a fresh setup window writes a new code.
      expect(revokeAllOwners(db)).toBe(1);
      nowMs += 1000;
      const nextCode = openInitialSetupWindowIfNeeded(db, pairingState, { dataDir }, () => nowMs);
      expect(nextCode).not.toBeNull();
      updateSetupCodeFile(host, identity);
      expect(readSetupCodeFile(dataDir)?.code).toBe(nextCode);

      // Stopping removes the file.
      removeSetupCodeFile(dataDir);
      expect(readSetupCodeFile(dataDir)).toBeNull();
    } finally {
      closeHostDatabase(db);
    }
  });
});
