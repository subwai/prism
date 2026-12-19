import { sendControlHttp } from '#control/__tests__/helpers';
import { readControlFile } from '#control/control-file';
import { CONTROL_FILE_NAME, HOST_CONTROL_PATHS, type HostControlStatus } from '#control/types';
import { HOST_DB_FILE_NAME } from '#database/open';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { startPrismHost } from '#server/host-server';
import { HOST_SETTINGS_FILE_NAME } from '#settings';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('ACL-safe controlDir separation', () => {
  it('writes control.json into controlDir while keeping host.db and host-settings.json strictly in dataDir', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-private-data-');
    const controlDir = makeTrackedTempDir(tempDirs, 'prism-host-public-control-');

    const host = await startPrismHost({
      announce: false,
      controlDir,
      controlHeartbeatIntervalMs: 0,
      controlServer: true,
      dataDir,
      host: '127.0.0.1',
      name: 'Separated Control Host',
      port: 0,
      remoteAccess: false,
    });

    try {
      expect(host.dataDir).toBe(dataDir);
      expect(host.controlDir).toBe(controlDir);

      // control.json belongs exclusively in controlDir.
      expect(existsSync(path.join(controlDir, CONTROL_FILE_NAME))).toBe(true);
      expect(existsSync(path.join(dataDir, CONTROL_FILE_NAME))).toBe(false);

      // Private TLS keys (host.db) stay strictly inside dataDir.
      expect(existsSync(path.join(dataDir, HOST_DB_FILE_NAME))).toBe(true);
      expect(existsSync(path.join(controlDir, HOST_DB_FILE_NAME))).toBe(false);

      const controlInfo = readControlFile(controlDir);
      expect(controlInfo).not.toBeNull();
      expect(readControlFile(dataDir)).toBeNull();

      const port = controlInfo?.port ?? 0;
      const token = controlInfo?.token ?? '';

      const statusRes = await sendControlHttp({
        method: 'GET',
        path: HOST_CONTROL_PATHS.status,
        port,
        token,
      });
      expect(statusRes.status).toBe(200);
      expect((statusRes.json as HostControlStatus).name).toBe('Separated Control Host');

      // Persisted settings written via the control API must still land in dataDir, never controlDir.
      const settingsRes = await sendControlHttp({
        body: JSON.stringify({ keepAwake: 'always', name: 'Renamed Isolated Host' }),
        method: 'PUT',
        path: HOST_CONTROL_PATHS.settings,
        port,
        token,
      });
      expect(settingsRes.status).toBe(200);
      expect(existsSync(path.join(dataDir, HOST_SETTINGS_FILE_NAME))).toBe(true);
      expect(existsSync(path.join(controlDir, HOST_SETTINGS_FILE_NAME))).toBe(false);
    } finally {
      await host.close();
    }

    expect(existsSync(path.join(controlDir, CONTROL_FILE_NAME))).toBe(false);
    expect(readControlFile(controlDir)).toBeNull();
  });
});
