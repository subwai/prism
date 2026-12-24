import { createFakeControlHarness } from '#control/__tests__/fake-control';
import { sendControlHttp } from '#control/__tests__/helpers';
import { readControlFile } from '#control/control-file';
import { HostControlServer } from '#control/control-server';
import { CONTROL_FILE_NAME, HOST_CONTROL_PATHS, type HostControlStatus } from '#control/types';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { HOST_SETTINGS_FILE_NAME, updateHostSettings } from '#settings';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('ACL-safe controlDir separation', () => {
  it('writes control.json exclusively in controlDir while persisted settings stay in dataDir', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-private-data-');
    const controlDir = makeTrackedTempDir(tempDirs, 'prism-host-public-control-');

    const harness = createFakeControlHarness({
      name: 'Separated Control Host',
      updateSettings: (patch) => {
        const saved = updateHostSettings(dataDir, patch);
        return Promise.resolve({
          restartRequired: false,
          settings: {
            announce: false,
            keepAwake: saved.keepAwake ?? 'active',
            makeAllThumbnails: false,
            name: saved.name ?? 'Separated Control Host',
            port: 8443,
            remoteAccess: false,
          },
        });
      },
    });
    const server = await HostControlServer.start({
      context: harness.context,
      controlDir,
      startedAtMs: 1_700_000_000_000,
    });

    try {
      expect(existsSync(path.join(controlDir, CONTROL_FILE_NAME))).toBe(true);
      expect(existsSync(path.join(dataDir, CONTROL_FILE_NAME))).toBe(false);

      const controlInfo = readControlFile(controlDir);
      expect(controlInfo).not.toBeNull();
      expect(readControlFile(dataDir)).toBeNull();

      const statusRes = await sendControlHttp({
        method: 'GET',
        path: HOST_CONTROL_PATHS.status,
        port: server.port,
        token: server.token,
      });
      expect(statusRes.status).toBe(200);
      expect((statusRes.json as HostControlStatus).name).toBe('Separated Control Host');

      const settingsRes = await sendControlHttp({
        body: JSON.stringify({ keepAwake: 'always', name: 'Renamed Isolated Host' }),
        method: 'PUT',
        path: HOST_CONTROL_PATHS.settings,
        port: server.port,
        token: server.token,
      });
      expect(settingsRes.status).toBe(200);
      expect(existsSync(path.join(dataDir, HOST_SETTINGS_FILE_NAME))).toBe(true);
      expect(existsSync(path.join(controlDir, HOST_SETTINGS_FILE_NAME))).toBe(false);
    } finally {
      await server.close();
      harness.close();
    }

    expect(existsSync(path.join(controlDir, CONTROL_FILE_NAME))).toBe(false);
    expect(readControlFile(controlDir)).toBeNull();
  });
});
