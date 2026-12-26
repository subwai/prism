import { createFakeControlHarness, makeFakeControlStatus } from '#control/__tests__/fake-control';
import { sendControlHttp } from '#control/__tests__/helpers';
import { HOST_CONTROL_PATHS } from '#control/types';
import { closeHostDatabase } from '#database/open';
import type { HostAdvertiser } from '#discovery/mdns-advertiser';
import type { HostPortMapper } from '#discovery/remote/port-mapper';
import { applyLiveHostSettings, type LiveSettingsCallbacks } from '#server/host-live-settings';
import { startPrismHost } from '#server/host-server';
import { KeepAwakeController } from '#server/keep-awake';
import type { PrismHostDependencies } from '#server/library-lifecycle';
import { readHostSettings } from '#settings';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

const fakeAdvertiser = (overrides: Partial<HostAdvertiser> = {}): HostAdvertiser => ({
  start: () => Promise.resolve(),
  stop: () => Promise.resolve(),
  update: vi.fn(),
  ...overrides,
});

const fakePortMapper = (overrides: Partial<HostPortMapper> = {}): HostPortMapper => ({
  publicAddress: null,
  reachability: { kind: 'awaiting-owner' },
  stop: () => Promise.resolve(),
  syncOwnerState: () => Promise.resolve(),
  ...overrides,
});

function createSettingsFixture(options: {
  advertiser?: HostAdvertiser;
  closeDbFirst?: boolean;
  dataDir: string;
  isClosed: () => boolean;
  portMapper?: HostPortMapper;
}) {
  const harness = createFakeControlHarness({ name: 'Studio Host' });
  const keepAwake = new KeepAwakeController({ logBuffer: harness.logBuffer, mode: 'off' });
  const onRefresh = vi.fn();
  if (options.closeDbFirst) {
    closeHostDatabase(harness.db);
  }
  onTestFinished(() => {
    keepAwake.close();
    if (!options.closeDbFirst) {
      harness.close();
    }
  });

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
    settings: { ...makeFakeControlStatus().settings, keepAwake: 'off', name: 'Studio Host' },
  } as unknown as PrismHostDependencies;

  const callbacks: LiveSettingsCallbacks = {
    getIdentity: () => harness.identity,
    getLibrary: () => null,
    isClosed: options.isClosed,
    onRemoteAccessChange: vi.fn(),
    refreshAfterStateChange: onRefresh,
    setIdentity: vi.fn(),
    waitForRemoteAccessSync: () => Promise.resolve(),
  };

  return { callbacks, deps, onRefresh };
}

describe('applyLiveHostSettings shutdown guards', () => {
  it('skips persistence, database writes, and state refresh when already closed', async () => {
    const dataDir = makeTempDir('prism-host-settings-closed-');
    // Closing the database proves a queued update starting after shutdown never touches it.
    const { callbacks, deps, onRefresh } = createSettingsFixture({
      closeDbFirst: true,
      dataDir,
      isClosed: () => true,
    });

    const response = await applyLiveHostSettings(deps, callbacks, {
      announce: true,
      name: 'Renamed After Close',
      remoteAccess: true,
    });

    expect(response).toEqual({ restartRequired: false, settings: deps.settings });
    expect(onRefresh).not.toHaveBeenCalled();
    expect(readHostSettings(dataDir)).toEqual({});
  });

  it('stops a started advertiser and skips port mapper and state refresh when closed mid-update', async () => {
    const dataDir = makeTempDir('prism-host-settings-mid-close-');
    const advertiserStart = Promise.withResolvers<null>();
    const stopAdvertiser = vi.fn(() => Promise.resolve());
    let closed = false;

    const { callbacks, deps, onRefresh } = createSettingsFixture({
      advertiser: fakeAdvertiser({
        start: async () => {
          await advertiserStart.promise;
        },
        stop: stopAdvertiser,
      }),
      dataDir,
      isClosed: () => closed,
      portMapper: fakePortMapper(),
    });

    const updatePromise = applyLiveHostSettings(deps, callbacks, {
      announce: true,
      remoteAccess: true,
    });
    closed = true;
    advertiserStart.resolve(null);
    await updatePromise;

    expect(stopAdvertiser).toHaveBeenCalledTimes(1);
    expect(deps.advertiser).toBeNull();
    expect(deps.portMapper).toBeNull();
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe('PrismHost.close() shutdown race handling', () => {
  it.each([
    {
      label: 'in-flight advertiser start (avoids closed-DB errors and setup-code recreation)',
      makeHostOptions: (waitForRelease: () => Promise<void>, stop: () => Promise<void>) => ({
        advertiser: fakeAdvertiser({ start: waitForRelease, stop }),
        remoteAccess: false,
      }),
      patch: { announce: true },
    },
    {
      label: 'in-flight port-mapper disable (leaves setup-code.json removed)',
      makeHostOptions: (waitForRelease: () => Promise<void>, stop: () => Promise<void>) => ({
        portMapper: fakePortMapper({
          stop: async () => {
            await stop();
            await waitForRelease();
          },
        }),
        remoteAccess: true,
      }),
      patch: { remoteAccess: false },
    },
  ])('waits for $label', async ({ makeHostOptions, patch }) => {
    const started = Promise.withResolvers<null>();
    const release = Promise.withResolvers<null>();
    const stop = vi.fn(() => Promise.resolve());
    const waitForRelease = async () => {
      started.resolve(null);
      await release.promise;
    };
    const dataDir = makeTempDir('prism-host-shutdown-');
    const setupCodePath = path.join(dataDir, 'setup-code.json');
    const host = await startPrismHost({
      announce: false,
      controlServer: true,
      dataDir,
      host: '127.0.0.1',
      keepAwake: 'off',
      name: 'Shutdown Test Host',
      port: 0,
      ...makeHostOptions(waitForRelease, stop),
    });
    onTestFinished(async () => {
      await host.close().catch(() => null);
    });

    expect(host.initialSetupCode).not.toBeNull();
    expect(existsSync(setupCodePath)).toBe(true);
    if (!host.controlServer) {
      throw new Error('Expected loopback control server to be running.');
    }

    const settingsRequest = sendControlHttp({
      body: JSON.stringify(patch),
      method: 'PUT',
      path: HOST_CONTROL_PATHS.settings,
      port: host.controlServer.port,
      token: host.controlServer.token,
    }).catch(() => null);

    await started.promise;

    let closeFinished = false;
    const closePromise = host.close().then(() => {
      closeFinished = true;
    });

    await setImmediate();
    expect(closeFinished).toBe(false);

    release.resolve(null);
    await closePromise;
    await settingsRequest;

    expect(closeFinished).toBe(true);
    expect(existsSync(setupCodePath)).toBe(false);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
