import { createFakeControlHarness } from '#control/__tests__/fake-control';
import { sendControlHttp } from '#control/__tests__/helpers';
import { HOST_CONTROL_PATHS } from '#control/types';
import { closeHostDatabase } from '#database/open';
import type { HostAdvertiser } from '#discovery/mdns-advertiser';
import type { HostPortMapper, RemoteReachability } from '#discovery/remote/port-mapper';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { applyLiveHostSettings, type LiveSettingsCallbacks } from '#server/host-live-settings';
import { type PrismHost, startPrismHost } from '#server/host-server';
import { KeepAwakeController } from '#server/keep-awake';
import type { PrismHostDependencies } from '#server/library-lifecycle';
import { readHostSettings } from '#settings';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];
const activeHosts: PrismHost[] = [];

afterEach(async () => {
  for (const host of activeHosts.splice(0)) {
    await host.close().catch(() => null);
  }
  cleanupTempDirs(tempDirs);
});

function createGate(): { open: () => void; wait: Promise<void> } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
}

function flushEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function createFakeSettingsFixture(options: {
  advertiser?: HostAdvertiser;
  dataDir: string;
  isClosed: () => boolean;
  onRefresh: () => void;
  portMapper?: HostPortMapper;
}) {
  const harness = createFakeControlHarness({ name: 'Studio Host' });
  const keepAwake = new KeepAwakeController({ logBuffer: harness.logBuffer, mode: 'off' });
  const deps = {
    advertiser: null,
    db: harness.db,
    keepAwake,
    logBuffer: harness.logBuffer,
    nowMs: () => 1_700_000_000_000,
    options: {
      advertiser: options.advertiser,
      dataDir: options.dataDir,
      portMapper: options.portMapper,
    },
    pairingState: harness.pairingState,
    portMapper: null,
    server: { address: { host: '127.0.0.1', port: 8443 } },
    settings: {
      announce: false,
      keepAwake: 'off',
      makeAllThumbnails: false,
      name: 'Studio Host',
      port: 8443,
      remoteAccess: false,
    },
  } as unknown as PrismHostDependencies;

  const callbacks: LiveSettingsCallbacks = {
    getIdentity: () => harness.identity,
    getLibrary: () => null,
    isClosed: options.isClosed,
    onRemoteAccessChange: () => {
      // No-op in fake callbacks.
    },
    refreshAfterStateChange: options.onRefresh,
    setIdentity: () => {
      // No-op in fake callbacks.
    },
    waitForRemoteAccessSync: () => Promise.resolve(),
  };

  return { callbacks, deps, harness, keepAwake };
}

/** Starts a host, triggers an in-flight `PUT /control/settings`, and verifies `close()` waits for it. */
async function expectCloseWaitsForInFlightSettings(options: {
  advertiser?: HostAdvertiser;
  inFlightStarted: Promise<void>;
  name: string;
  patch: Record<string, unknown>;
  portMapper?: HostPortMapper;
  prefix: string;
  releaseInFlight: () => void;
  remoteAccess: boolean;
}) {
  const dataDir = makeTrackedTempDir(tempDirs, options.prefix);
  const setupCodePath = path.join(dataDir, 'setup-code.json');
  const host = await startPrismHost({
    advertiser: options.advertiser,
    announce: false,
    controlServer: true,
    dataDir,
    host: '127.0.0.1',
    keepAwake: 'off',
    name: options.name,
    port: 0,
    portMapper: options.portMapper,
    remoteAccess: options.remoteAccess,
  });
  activeHosts.push(host);

  expect(host.initialSetupCode).not.toBeNull();
  expect(existsSync(setupCodePath)).toBe(true);
  const { controlServer } = host;
  if (!controlServer) {
    throw new Error('Expected loopback control server to be running.');
  }

  const settingsRequest = sendControlHttp({
    body: JSON.stringify(options.patch),
    method: 'PUT',
    path: HOST_CONTROL_PATHS.settings,
    port: controlServer.port,
    token: controlServer.token,
  }).catch(() => null);

  await options.inFlightStarted;

  let closeFinished = false;
  const closePromise = host.close().then(() => {
    closeFinished = true;
  });

  await flushEventLoop();
  expect(closeFinished).toBe(false);

  options.releaseInFlight();
  await closePromise;
  await settingsRequest;

  expect(closeFinished).toBe(true);
  expect(existsSync(setupCodePath)).toBe(false);
}

describe('applyLiveHostSettings shutdown guards', () => {
  it('skips persistence, database writes, and state refresh when already closed', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-settings-closed-');
    let refreshCount = 0;
    const { callbacks, deps, harness, keepAwake } = createFakeSettingsFixture({
      dataDir,
      isClosed: () => true,
      onRefresh: () => {
        refreshCount += 1;
      },
    });

    // Closing the database proves a queued update starting after shutdown never touches it.
    closeHostDatabase(harness.db);

    try {
      const response = await applyLiveHostSettings(deps, callbacks, {
        announce: true,
        name: 'Renamed After Close',
        remoteAccess: true,
      });

      expect(response).toEqual({ restartRequired: false, settings: deps.settings });
      expect(refreshCount).toBe(0);
      expect(readHostSettings(dataDir)).toEqual({});
    } finally {
      keepAwake.close();
    }
  });

  it('stops a started advertiser and skips port mapper and state refresh when closed mid-update', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-settings-mid-close-');
    const advertiserStart = createGate();
    let advertiserStops = 0;
    let closed = false;
    let refreshCount = 0;

    const advertiser: HostAdvertiser = {
      start: () => advertiserStart.wait,
      stop: () => {
        advertiserStops += 1;
        return Promise.resolve();
      },
      update: () => {
        // No-op in fake advertiser.
      },
    };
    const portMapper: HostPortMapper = {
      publicAddress: null,
      reachability: { kind: 'awaiting-owner' } satisfies RemoteReachability,
      stop: () => Promise.resolve(),
      syncOwnerState: () => Promise.resolve(),
    };

    const { callbacks, deps, harness, keepAwake } = createFakeSettingsFixture({
      advertiser,
      dataDir,
      isClosed: () => closed,
      onRefresh: () => {
        refreshCount += 1;
      },
      portMapper,
    });

    try {
      const updatePromise = applyLiveHostSettings(deps, callbacks, {
        announce: true,
        remoteAccess: true,
      });

      closed = true;
      advertiserStart.open();
      await updatePromise;

      expect(advertiserStops).toBe(1);
      expect(deps.advertiser).toBeNull();
      expect(deps.portMapper).toBeNull();
      expect(refreshCount).toBe(0);
    } finally {
      keepAwake.close();
      harness.close();
    }
  });
});

describe('PrismHost.close() shutdown race handling', () => {
  it('waits for an in-flight settings update, avoids closed-DB errors, and does not recreate setup-code.json', async () => {
    const advertiserStarted = createGate();
    const releaseAdvertiserStart = createGate();
    let advertiserStops = 0;

    const advertiser: HostAdvertiser = {
      start: () => {
        advertiserStarted.open();
        return releaseAdvertiserStart.wait;
      },
      stop: () => {
        advertiserStops += 1;
        return Promise.resolve();
      },
      update: () => {
        // No-op in fake advertiser.
      },
    };

    await expectCloseWaitsForInFlightSettings({
      advertiser,
      inFlightStarted: advertiserStarted.wait,
      name: 'Shutdown Test Host',
      patch: { announce: true },
      prefix: 'prism-host-shutdown-advertiser-',
      releaseInFlight: () => releaseAdvertiserStart.open(),
      remoteAccess: false,
    });

    expect(advertiserStops).toBe(1);
  });

  it('waits for an in-flight port-mapper disable and leaves setup-code.json removed', async () => {
    const mapperStopStarted = createGate();
    const releaseMapperStop = createGate();
    let mapperStops = 0;

    const portMapper: HostPortMapper = {
      publicAddress: null,
      reachability: { kind: 'awaiting-owner' } satisfies RemoteReachability,
      stop: () => {
        mapperStops += 1;
        mapperStopStarted.open();
        return releaseMapperStop.wait;
      },
      syncOwnerState: () => Promise.resolve(),
    };

    await expectCloseWaitsForInFlightSettings({
      inFlightStarted: mapperStopStarted.wait,
      name: 'Shutdown Mapper Host',
      patch: { remoteAccess: false },
      portMapper,
      prefix: 'prism-host-shutdown-mapper-',
      releaseInFlight: () => releaseMapperStop.open(),
      remoteAccess: true,
    });

    expect(mapperStops).toBe(1);
  });
});
