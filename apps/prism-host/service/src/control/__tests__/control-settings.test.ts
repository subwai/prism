import { sendControlHttp } from '#control/__tests__/helpers';
import { readControlFile } from '#control/control-file';
import { HOST_CONTROL_PATHS } from '#control/types';
import type { HostAdvertiser } from '#discovery/mdns-advertiser';
import type { HostPortMapper, RemoteReachability } from '#discovery/remote/port-mapper';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { startPrismHost } from '#server/host-server';
import { readHostSettings } from '#settings';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('HostControlServer library, settings, and shutdown', () => {
  it('browses folders, configures library root, applies live settings, and triggers graceful shutdown', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-control-settings-');
    const browseRoot = makeTrackedTempDir(tempDirs, 'prism-host-control-browse-');
    const photosDir = path.join(browseRoot, 'Photos');
    mkdirSync(photosDir, { recursive: true });

    let advertiserStarts = 0;
    let advertiserStops = 0;
    let advertiserUpdates = 0;
    const mockAdvertiser: HostAdvertiser = {
      start: () => {
        advertiserStarts += 1;
        return Promise.resolve();
      },
      stop: () => {
        advertiserStops += 1;
        return Promise.resolve();
      },
      update: () => {
        advertiserUpdates += 1;
      },
    };

    let mapperSyncs = 0;
    let mapperStops = 0;
    const mockPortMapper: HostPortMapper = {
      publicAddress: '203.0.113.10:8443',
      reachability: { kind: 'awaiting-owner' } satisfies RemoteReachability,
      stop: () => {
        mapperStops += 1;
        return Promise.resolve();
      },
      syncOwnerState: () => {
        mapperSyncs += 1;
        return Promise.resolve();
      },
    };

    let shutdownCalls = 0;
    const host = await startPrismHost({
      advertiser: mockAdvertiser,
      allowedBrowseRoots: [browseRoot],
      announce: false,
      controlHeartbeatIntervalMs: 0,
      controlServer: true,
      dataDir,
      host: '127.0.0.1',
      inProcessCatalog: true,
      name: 'Initial Host',
      onShutdownRequest: () => {
        shutdownCalls += 1;
      },
      port: 0,
      portMapper: mockPortMapper,
      remoteAccess: false,
      snapshotIntervalMs: 0,
    });
    const control = readControlFile(dataDir);
    const port = control?.port ?? 0;
    const token = control?.token ?? '';

    try {
      const browseRes = await sendControlHttp({
        body: JSON.stringify({ path: browseRoot }),
        method: 'POST',
        path: HOST_CONTROL_PATHS.foldersBrowse,
        port,
        token,
      });
      expect(browseRes.status).toBe(200);
      expect(
        (browseRes.json as { entries: { name: string }[] }).entries.map((entry) => entry.name),
      ).toEqual(['Photos']);

      const setLibraryRes = await sendControlHttp({
        body: JSON.stringify({ path: photosDir }),
        method: 'PUT',
        path: HOST_CONTROL_PATHS.libraryRoot,
        port,
        token,
      });
      expect(setLibraryRes.status).toBe(200);
      expect((setLibraryRes.json as { libraryRootPath: string }).libraryRootPath).toBe(photosDir);

      const updateRes = await sendControlHttp({
        body: JSON.stringify({
          announce: true,
          keepAwake: 'always',
          makeAllThumbnails: true,
          name: 'Renamed Studio',
          port: 9443,
          remoteAccess: true,
        }),
        method: 'PUT',
        path: HOST_CONTROL_PATHS.settings,
        port,
        token,
      });
      expect(updateRes.status).toBe(200);
      expect(updateRes.json).toEqual({
        restartRequired: true,
        settings: {
          announce: true,
          keepAwake: 'always',
          makeAllThumbnails: true,
          name: 'Renamed Studio',
          port: 9443,
          remoteAccess: true,
        },
      });
      expect(host.identity.name).toBe('Renamed Studio');
      expect(advertiserStarts).toBe(1);
      expect(advertiserUpdates).toBeGreaterThanOrEqual(1);
      expect(mapperSyncs).toBe(1);
      expect(readHostSettings(dataDir)).toEqual({
        announce: true,
        keepAwake: 'always',
        makeAllThumbnails: true,
        name: 'Renamed Studio',
        port: 9443,
        remoteAccess: true,
      });

      const invalidSettingsRes = await sendControlHttp({
        body: JSON.stringify({ port: 70_000 }),
        method: 'PUT',
        path: HOST_CONTROL_PATHS.settings,
        port,
        token,
      });
      expect(invalidSettingsRes.status).toBe(400);

      const invalidJsonRes = await sendControlHttp({
        body: '{bad json',
        method: 'PUT',
        path: HOST_CONTROL_PATHS.settings,
        port,
        token,
      });
      expect(invalidJsonRes.status).toBe(400);

      const disableRes = await sendControlHttp({
        body: JSON.stringify({ announce: false, port: host.address.port, remoteAccess: false }),
        method: 'PUT',
        path: HOST_CONTROL_PATHS.settings,
        port,
        token,
      });
      expect(disableRes.status).toBe(200);
      expect((disableRes.json as { restartRequired: boolean }).restartRequired).toBe(false);
      expect(advertiserStops).toBe(1);
      expect(mapperStops).toBe(1);

      const logsRes = await sendControlHttp({
        method: 'GET',
        path: HOST_CONTROL_PATHS.logs,
        port,
        token,
      });
      expect(logsRes.status).toBe(200);
      const logCategories = new Set(
        (logsRes.json as { entries: { category: string }[] }).entries.map(
          (entry) => entry.category,
        ),
      );
      expect(logCategories.has('library')).toBe(true);
      expect(logCategories.has('discovery')).toBe(true);
      expect(logCategories.has('remote-access')).toBe(true);
      expect(logCategories.has('server')).toBe(true);

      const shutdownRes = await sendControlHttp({
        method: 'POST',
        path: HOST_CONTROL_PATHS.shutdown,
        port,
        token,
      });
      expect(shutdownRes.status).toBe(202);
      expect(shutdownRes.json).toEqual({ shuttingDown: true });
      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
      expect(shutdownCalls).toBe(1);
    } finally {
      await host.close();
    }
  });

  it('triggers host.close() by default on POST /control/shutdown when no custom callback is provided', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-control-default-shutdown-');
    const host = await startPrismHost({
      announce: false,
      controlHeartbeatIntervalMs: 0,
      controlServer: true,
      dataDir,
      host: '127.0.0.1',
      port: 0,
      remoteAccess: false,
    });
    const control = readControlFile(dataDir);
    const port = control?.port ?? 0;
    const token = control?.token ?? '';

    const shutdownRes = await sendControlHttp({
      method: 'POST',
      path: HOST_CONTROL_PATHS.shutdown,
      port,
      token,
    });
    expect(shutdownRes.status).toBe(202);

    const deadline = Date.now() + 3000;
    while (readControlFile(dataDir) !== null && Date.now() < deadline) {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    }
    expect(readControlFile(dataDir)).toBeNull();
    await host.close();
  });
});
