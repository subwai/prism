import { createFakeControlHarness } from '#control/__tests__/fake-control';
import { HOST_CONTROL_PATHS } from '#control/types';
import type { HostAdvertiser } from '#discovery/mdns-advertiser';
import type { HostPortMapper, RemoteReachability } from '#discovery/remote/port-mapper';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { applyLiveHostSettings } from '#server/host-live-settings';
import { KeepAwakeController } from '#server/keep-awake';
import type { PrismHostDependencies } from '#server/library-lifecycle';
import { readHostSettings } from '#settings';
import type { SystemSleepGuard } from '@prism/fs-native';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

function createFakeSleepGuardFactory() {
  const handles: { active: boolean; releaseCalls: number }[] = [];
  const acquireGuard = (): SystemSleepGuard => {
    const state = { active: true, releaseCalls: 0 };
    handles.push(state);
    return {
      get isActive() {
        return state.active;
      },
      release: () => {
        state.releaseCalls += 1;
        state.active = false;
      },
    };
  };
  return { acquireGuard, handles };
}

describe('HostControlServer library browse, live settings, keep-awake bridge, and shutdown', () => {
  it('browses folders, applies live settings including keepAwake, validates bad input, and triggers shutdown', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-control-settings-');
    const browseRoot = makeTrackedTempDir(tempDirs, 'prism-host-control-browse-');
    const photosDir = path.join(browseRoot, 'Photos');
    mkdirSync(photosDir, { recursive: true });

    let advertiserStarts = 0;
    let advertiserStops = 0;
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
        // No-op in fake advertiser.
      },
    };

    let mapperStops = 0;
    const mockPortMapper: HostPortMapper = {
      publicAddress: '203.0.113.10:8443',
      reachability: { kind: 'awaiting-owner' } satisfies RemoteReachability,
      stop: () => {
        mapperStops += 1;
        return Promise.resolve();
      },
      syncOwnerState: () => Promise.resolve(),
    };

    const sleepGuards = createFakeSleepGuardFactory();
    let refreshCount = 0;
    let remoteSyncWaits = 0;
    let makeAllThumbnailsValue = false;

    const harness = createFakeControlHarness({
      allowedBrowseRoots: [browseRoot],
      name: 'Initial Host',
    });

    const keepAwake = new KeepAwakeController({
      acquireGuard: sleepGuards.acquireGuard,
      logBuffer: harness.logBuffer,
      mode: 'off',
      onChange: (keepingAwake) => {
        harness.logBuffer.info(
          'server',
          keepingAwake ? 'Preventing idle system sleep.' : 'Released idle sleep prevention.',
        );
      },
    });

    let currentIdentity = harness.identity;
    const deps = {
      advertiser: null,
      db: harness.db,
      keepAwake,
      logBuffer: harness.logBuffer,
      nowMs: () => 1_700_000_000_000,
      options: {
        advertiser: mockAdvertiser,
        dataDir,
        portMapper: mockPortMapper,
      },
      pairingState: harness.pairingState,
      portMapper: null,
      server: { address: { host: '127.0.0.1', port: 8443 } },
      settings: {
        announce: false,
        keepAwake: 'off',
        makeAllThumbnails: false,
        name: 'Initial Host',
        port: 8443,
        remoteAccess: false,
      },
    } as unknown as PrismHostDependencies;

    harness.context.updateSettings = (patch) =>
      applyLiveHostSettings(
        deps,
        {
          getIdentity: () => currentIdentity,
          getLibrary: () =>
            ({
              thumbnails: {
                setMakeAll: (enabled: boolean) => {
                  makeAllThumbnailsValue = enabled;
                },
              },
            }) as never,
          isClosed: () => false,
          onRemoteAccessChange: () => {
            // No-op in fake callbacks.
          },
          refreshAfterStateChange: () => {
            refreshCount += 1;
          },
          setIdentity: (next) => {
            currentIdentity = next;
          },
          waitForRemoteAccessSync: () => {
            remoteSyncWaits += 1;
            return Promise.resolve();
          },
        },
        patch,
      );

    try {
      const browseRes = await harness.call({
        body: { path: browseRoot },
        method: 'POST',
        path: HOST_CONTROL_PATHS.foldersBrowse,
      });
      expect(browseRes.status).toBe(200);
      expect(
        (browseRes.json as { entries: { name: string }[] }).entries.map((entry) => entry.name),
      ).toEqual(['Photos']);

      const setLibraryRes = await harness.call({
        body: { path: photosDir },
        method: 'PUT',
        path: HOST_CONTROL_PATHS.libraryRoot,
      });
      expect(setLibraryRes).toMatchObject({
        json: { libraryRootPath: photosDir },
        status: 200,
      });

      const updateRes = await harness.call({
        body: {
          announce: true,
          keepAwake: 'always',
          makeAllThumbnails: true,
          name: 'Renamed Studio',
          port: 9443,
          remoteAccess: true,
        },
        method: 'PUT',
        path: HOST_CONTROL_PATHS.settings,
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
      expect(currentIdentity.name).toBe('Renamed Studio');
      expect(keepAwake.isKeepingAwake).toBe(true);
      expect(makeAllThumbnailsValue).toBe(true);
      expect(advertiserStarts).toBe(1);
      expect(remoteSyncWaits).toBe(1);
      expect(refreshCount).toBe(1);
      expect(readHostSettings(dataDir)).toEqual({
        announce: true,
        keepAwake: 'always',
        makeAllThumbnails: true,
        name: 'Renamed Studio',
        port: 9443,
        remoteAccess: true,
      });

      // Invalid port or malformed JSON returns 400.
      expect(
        await harness.call({
          body: { port: 70_000 },
          method: 'PUT',
          path: HOST_CONTROL_PATHS.settings,
        }),
      ).toMatchObject({ status: 400 });
      expect(
        await harness.call({
          body: '{bad json',
          method: 'PUT',
          path: HOST_CONTROL_PATHS.settings,
        }),
      ).toMatchObject({ status: 400 });

      // Disabling announce, remoteAccess, keepAwake and restoring port clears restartRequired.
      const disableRes = await harness.call({
        body: { announce: false, keepAwake: 'off', port: 8443, remoteAccess: false },
        method: 'PUT',
        path: HOST_CONTROL_PATHS.settings,
      });
      expect(disableRes).toMatchObject({ json: { restartRequired: false }, status: 200 });
      expect(advertiserStops).toBe(1);
      expect(mapperStops).toBe(1);
      expect(keepAwake.isKeepingAwake).toBe(false);
      expect(sleepGuards.handles[0]?.releaseCalls).toBe(1);

      const logMessages = harness.logBuffer.entries().map((entry) => entry.message);
      expect(logMessages).toContain('Preventing idle system sleep.');
      expect(logMessages).toContain('Released idle sleep prevention.');

      const logCategories = new Set(harness.logBuffer.entries().map((entry) => entry.category));
      expect(logCategories.has('discovery')).toBe(true);
      expect(logCategories.has('remote-access')).toBe(true);
      expect(logCategories.has('server')).toBe(true);

      // Shutdown returns 202 and invokes requestShutdown once response finishes.
      const shutdownRes = await harness.call({
        method: 'POST',
        path: HOST_CONTROL_PATHS.shutdown,
      });
      expect(shutdownRes).toMatchObject({ json: { shuttingDown: true }, status: 202 });
      expect(harness.shutdownCount()).toBe(1);
    } finally {
      keepAwake.close();
      harness.close();
    }
  });
});
