import { revokeAllOwners } from '#auth/devices';
import { closeHostDatabase, HOST_DB_FILE_NAME, openHostDatabase } from '#database/open';
import { startPrismHost } from '#index';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import { generateDeviceIdentity } from '@prism/sync';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

function startHost(dataDir: string) {
  return startPrismHost({ announce: false, dataDir, host: '127.0.0.1', port: 0 });
}

function readSetupCodeFile(dataDir: string): { code: string; hostName: string } | null {
  const file = path.join(dataDir, 'setup-code.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

describe('the setup-code file the installers show', () => {
  it('holds the setup code only while the host waits for an owner', async () => {
    const dataDir = makeTrackedTempDir(tempDirs);
    const host = await startHost(dataDir);
    try {
      expect(readSetupCodeFile(dataDir)).toMatchObject({
        code: host.initialSetupCode,
        hostName: host.identity.name,
      });

      const paired = await pairClientOverHttp2({
        clientIdentity: generateDeviceIdentity({ commonName: 'Owner' }),
        code: host.initialSetupCode ?? '',
        deviceId: 'owner-1',
        deviceName: 'Owner Mac',
        origin: host.origin,
      });
      expect(paired.kind).toBe('paired');
      expect(readSetupCodeFile(dataDir)).toBeNull();
    } finally {
      await host.close();
    }
  });

  it('is removed when the host stops', async () => {
    const dataDir = makeTrackedTempDir(tempDirs);
    const host = await startHost(dataDir);
    await host.close();
    expect(readSetupCodeFile(dataDir)).toBeNull();
  });

  it('comes back with a new code after every owner is revoked and the host starts again', async () => {
    const dataDir = makeTrackedTempDir(tempDirs);
    const first = await startHost(dataDir);
    await pairClientOverHttp2({
      clientIdentity: generateDeviceIdentity({ commonName: 'Owner' }),
      code: first.initialSetupCode ?? '',
      deviceId: 'owner-1',
      deviceName: 'Owner Mac',
      origin: first.origin,
    });
    await first.close();

    // What `--reset-ownership` does, with the host stopped.
    const db = openHostDatabase(path.join(dataDir, HOST_DB_FILE_NAME));
    expect(revokeAllOwners(db)).toBe(1);
    closeHostDatabase(db);

    const second = await startHost(dataDir);
    try {
      expect(second.initialSetupCode).not.toBeNull();
      expect(readSetupCodeFile(dataDir)?.code).toBe(second.initialSetupCode);
    } finally {
      await second.close();
    }
  });
});
