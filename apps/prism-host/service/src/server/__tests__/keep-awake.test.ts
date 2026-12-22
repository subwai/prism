import { sendControlHttp } from '#control/__tests__/helpers';
import { readControlFile } from '#control/control-file';
import { HostLogBuffer } from '#control/log-buffer';
import { HOST_CONTROL_PATHS, type HostControlStatus } from '#control/types';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { startPrismHost } from '#server/host-server';
import { isHostActivityBusy, KeepAwakeController } from '#server/keep-awake';
import { idleHostActivity } from '#server/status-routes';
import type { SystemSleepGuard } from '@prism/fs-native';
import { IDLE_ACTIVITY, type JobKind } from '@prism/shared';
import type { HostActivity } from '@prism/sync';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

function createFakeGuards(initiallyActive = true) {
  const handles: { guard: SystemSleepGuard; reason: string; releaseCalls: number }[] = [];
  const acquireGuard = vi.fn((reason: string): SystemSleepGuard => {
    let active = initiallyActive;
    const handle = {
      guard: {
        get isActive() {
          return active;
        },
        release: () => {
          handle.releaseCalls += 1;
          active = false;
        },
      },
      reason,
      releaseCalls: 0,
    };
    handles.push(handle);
    return handle.guard;
  });
  return { acquireGuard, handles };
}

function onlineIdle(overrides: Partial<HostActivity> = {}): HostActivity {
  return {
    ...idleHostActivity(0, 1000),
    jobs: structuredClone(IDLE_ACTIVITY.jobs),
    offline: false,
    ...overrides,
  };
}

function withJob(kind: JobKind, running: number, waiting: number, offline = false): HostActivity {
  const jobs = structuredClone(IDLE_ACTIVITY.jobs);
  jobs[kind] = { running, waiting };
  return onlineIdle({ jobs, offline });
}

describe('isHostActivityBusy', () => {
  it('returns false when idle or when all photos are read despite unreadable items', () => {
    expect(isHostActivityBusy(onlineIdle())).toBe(false);
    expect(isHostActivityBusy(idleHostActivity(0, 1000))).toBe(false);
    expect(
      isHostActivityBusy(
        onlineIdle({
          details: { photos: 100, read: 100, unreadable: 2 },
          packedThumbnails: { built: 98, total: 100 },
        }),
      ),
    ).toBe(false);
  });

  it('detects every busy signal and ignores paused disk work while offline', () => {
    const cases: [HostActivity, boolean][] = [
      [onlineIdle({ walk: { found: 20, fullRead: false, looked: 5 } }), true],
      [onlineIdle({ offline: true, walk: { found: 20, fullRead: false, looked: 5 } }), false],
      [onlineIdle({ details: { photos: 10, read: 4, unreadable: 0 } }), true],
      [onlineIdle({ details: { photos: 10, read: 4, unreadable: 0 }, offline: true }), false],
      [onlineIdle({ packedThumbnails: { built: 3, total: 10 } }), true],
      [onlineIdle({ packedThumbnails: { built: 10, total: 10 } }), false],
      [onlineIdle({ offline: true, packedThumbnails: { built: 3, total: 10 } }), false],
      [onlineIdle({ snapshotBuilding: true }), true],
      [onlineIdle({ offline: true, snapshotBuilding: true }), true],
      [onlineIdle({ connectedClients: 1 }), true],
      [onlineIdle({ connectedClients: 1, offline: true }), true],
      [withJob('details', 1, 0), true],
      [withJob('hash', 1, 0, true), true],
      [withJob('folder', 0, 2), true],
      [withJob('folder', 0, 2, true), false],
    ];
    for (const [activity, expected] of cases) {
      expect(isHostActivityBusy(activity)).toBe(expected);
    }
  });
});

describe('KeepAwakeController', () => {
  it('supports off, always, and inactive Linux guards with no duplicate acquisitions', () => {
    const offGuards = createFakeGuards();
    const offChanges = vi.fn();
    const off = new KeepAwakeController({ ...offGuards, mode: 'off', onChange: offChanges });
    off.updateActivity(onlineIdle({ connectedClients: 2 }));
    expect(off.isKeepingAwake).toBe(false);
    expect(offGuards.acquireGuard).not.toHaveBeenCalled();
    expect(offChanges).not.toHaveBeenCalled();
    off.close();

    const alwaysGuards = createFakeGuards();
    const alwaysChanges = vi.fn();
    const always = new KeepAwakeController({
      ...alwaysGuards,
      mode: 'always',
      onChange: alwaysChanges,
      reason: 'Custom Host Reason',
    });
    always.updateActivity(onlineIdle());
    expect(always.isKeepingAwake).toBe(true);
    expect(alwaysGuards.handles[0]?.reason).toBe('Custom Host Reason');
    expect(alwaysGuards.acquireGuard).toHaveBeenCalledTimes(1);
    expect(alwaysChanges).toHaveBeenCalledTimes(1);
    expect(alwaysChanges).toHaveBeenLastCalledWith(true);
    always.close();
    expect(always.isKeepingAwake).toBe(false);
    expect(alwaysGuards.handles[0]?.releaseCalls).toBe(1);
    expect(alwaysChanges).toHaveBeenLastCalledWith(false);

    const linuxGuards = createFakeGuards(false);
    const linuxChanges = vi.fn();
    const linux = new KeepAwakeController({
      ...linuxGuards,
      mode: 'always',
      onChange: linuxChanges,
    });
    linux.updateActivity(onlineIdle({ connectedClients: 1 }));
    expect(linux.isKeepingAwake).toBe(false);
    expect(linuxGuards.acquireGuard).toHaveBeenCalledTimes(1);
    linux.close();
    expect(linuxGuards.handles[0]?.releaseCalls).toBe(1);
    expect(linuxChanges).not.toHaveBeenCalled();
  });

  it('transitions idle -> busy -> idle for every busy signal in active mode', () => {
    const { acquireGuard, handles } = createFakeGuards();
    const onChange = vi.fn();
    const controller = new KeepAwakeController({
      acquireGuard,
      initialActivity: onlineIdle(),
      mode: 'active',
      onChange,
    });

    const busySignals: HostActivity[] = [
      onlineIdle({ walk: { found: 10, fullRead: true, looked: 2 } }),
      onlineIdle({ details: { photos: 25, read: 5, unreadable: 0 } }),
      onlineIdle({ packedThumbnails: { built: 4, total: 25 } }),
      onlineIdle({ snapshotBuilding: true }),
      onlineIdle({ connectedClients: 1 }),
      withJob('thumbnail', 2, 0),
    ];

    for (const [index, busy] of busySignals.entries()) {
      controller.updateActivity(busy);
      controller.updateActivity(busy);
      expect(controller.isKeepingAwake).toBe(true);
      expect(acquireGuard).toHaveBeenCalledTimes(index + 1);
      expect(onChange).toHaveBeenCalledTimes(index * 2 + 1);

      controller.updateActivity(onlineIdle());
      expect(controller.isKeepingAwake).toBe(false);
      expect(handles[index]?.releaseCalls).toBe(1);
      expect(onChange).toHaveBeenCalledTimes(index * 2 + 2);
    }
    controller.close();
  });

  it('switches modes live without duplicates', () => {
    const { acquireGuard, handles } = createFakeGuards();
    const onChange = vi.fn();
    const controller = new KeepAwakeController({ acquireGuard, mode: 'off', onChange });

    controller.setMode('always');
    controller.setMode('always');
    expect(controller.isKeepingAwake).toBe(true);
    expect(acquireGuard).toHaveBeenCalledTimes(1);

    controller.setMode('active');
    expect(controller.isKeepingAwake).toBe(false);
    expect(handles[0]?.releaseCalls).toBe(1);

    controller.updateActivity(onlineIdle({ snapshotBuilding: true }));
    controller.setMode('always');
    expect(controller.isKeepingAwake).toBe(true);
    expect(acquireGuard).toHaveBeenCalledTimes(2);
    expect(handles[1]?.releaseCalls).toBe(0);

    controller.setMode('off');
    expect(controller.isKeepingAwake).toBe(false);
    expect(handles[1]?.releaseCalls).toBe(1);
    controller.close();
  });

  it('swallows OS errors with a warning, avoids retry storms, recovers, and ignores post-close updates', () => {
    const logBuffer = new HostLogBuffer();
    const fake = createFakeGuards();
    let shouldFail = true;
    const acquireGuard = vi.fn((reason: string) => {
      if (shouldFail) {
        throw new Error('OS denied power assertion');
      }
      return fake.acquireGuard(reason);
    });
    const onChange = vi.fn();
    const controller = new KeepAwakeController({
      acquireGuard,
      logBuffer,
      mode: 'active',
      onChange,
    });

    controller.updateActivity(onlineIdle({ connectedClients: 1 }));
    controller.updateActivity(onlineIdle({ connectedClients: 2 }));
    expect(controller.isKeepingAwake).toBe(false);
    expect(acquireGuard).toHaveBeenCalledTimes(1);
    expect(logBuffer.entries()).toHaveLength(1);
    expect(logBuffer.entries()[0]?.level).toBe('warn');

    shouldFail = false;
    controller.updateActivity(onlineIdle());
    controller.updateActivity(onlineIdle({ connectedClients: 1 }));
    expect(controller.isKeepingAwake).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(1);

    controller.close();
    controller.close();
    controller.setMode('always');
    controller.updateActivity(onlineIdle({ connectedClients: 3 }));
    expect(controller.isKeepingAwake).toBe(false);
    expect(acquireGuard).toHaveBeenCalledTimes(2);
    expect(fake.handles[0]?.releaseCalls).toBe(1);
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe('PrismHost keep-awake control integration', () => {
  it('updates GET /control/status live when toggling PUT /control/settings and releases on close', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-keep-awake-');
    const { acquireGuard, handles } = createFakeGuards();
    const host = await startPrismHost({
      acquireSleepGuard: acquireGuard,
      announce: false,
      controlHeartbeatIntervalMs: 0,
      controlServer: true,
      dataDir,
      host: '127.0.0.1',
      port: 0,
      remoteAccess: false,
    });
    const { port = 0, token = '' } = readControlFile(dataDir) ?? {};
    const request = (method: string, path: string, body?: string) =>
      sendControlHttp({ body, method, path, port, token });
    const readKeepingAwake = async (): Promise<boolean> => {
      const res = await request('GET', HOST_CONTROL_PATHS.status);
      expect(res.status).toBe(200);
      return (res.json as HostControlStatus).isKeepingAwake;
    };
    const setMode = (keepAwake: 'off' | 'active' | 'always') =>
      request('PUT', HOST_CONTROL_PATHS.settings, JSON.stringify({ keepAwake }));

    try {
      expect(host.isKeepingAwake).toBe(false);
      expect(await readKeepingAwake()).toBe(false);

      expect((await setMode('always')).status).toBe(200);
      expect(host.isKeepingAwake).toBe(true);
      expect(await readKeepingAwake()).toBe(true);

      expect((await setMode('off')).status).toBe(200);
      expect(host.isKeepingAwake).toBe(false);
      expect(await readKeepingAwake()).toBe(false);
      expect(handles[0]?.releaseCalls).toBe(1);

      const logs = host.logBuffer.entries().map((entry) => entry.message);
      expect(logs).toContain('Preventing idle system sleep.');
      expect(logs).toContain('Released idle sleep prevention.');

      expect((await setMode('always')).status).toBe(200);
      expect(host.isKeepingAwake).toBe(true);
    } finally {
      await host.close();
    }

    expect(host.isKeepingAwake).toBe(false);
    expect(handles.every((handle) => !handle.guard.isActive && handle.releaseCalls === 1)).toBe(
      true,
    );
  });
});
