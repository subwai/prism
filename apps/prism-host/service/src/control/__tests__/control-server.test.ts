import { sendControlHttp } from '#control/__tests__/helpers';
import { readControlFile } from '#control/control-file';
import {
  CONTROL_FILE_NAME,
  controlDeviceNamePath,
  controlDeviceRevokePath,
  controlDeviceRolePath,
  HOST_CONTROL_PATHS,
  type HostControlStatus,
  type HostLogEntry,
} from '#control/types';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import { startPrismHost } from '#server/host-server';
import { generateDeviceIdentity } from '@prism/sync';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('HostControlServer auth, pairing, and device management', () => {
  it('stays disabled by default, writes/cleans control.json when enabled, and enforces bearer auth & body limits', async () => {
    const disabledDir = makeTrackedTempDir(tempDirs, 'prism-host-control-off-');
    const hostWithoutControl = await startPrismHost({
      announce: false,
      dataDir: disabledDir,
      host: '127.0.0.1',
      port: 0,
      remoteAccess: false,
    });
    try {
      expect(hostWithoutControl.controlServer).toBeNull();
      expect(existsSync(path.join(disabledDir, CONTROL_FILE_NAME))).toBe(false);
    } finally {
      await hostWithoutControl.close();
    }

    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-control-auth-');
    const host = await startPrismHost({
      announce: false,
      controlHeartbeatIntervalMs: 0,
      controlServer: true,
      dataDir,
      host: '127.0.0.1',
      name: 'Control Host',
      port: 0,
      remoteAccess: false,
    });

    const controlInfo = readControlFile(dataDir);
    expect(controlInfo).not.toBeNull();
    expect(controlInfo?.pid).toBe(process.pid);
    expect(controlInfo?.token).toMatch(/^[0-9a-f]{64}$/u);
    expect(host.controlServer?.host).toBe('127.0.0.1');
    expect(host.controlServer?.port).toBe(controlInfo?.port);

    const port = controlInfo?.port ?? 0;
    const token = controlInfo?.token ?? '';

    try {
      const missingAuth = await sendControlHttp({
        method: 'GET',
        path: HOST_CONTROL_PATHS.status,
        port,
      });
      expect(missingAuth.status).toBe(401);

      const wrongToken = await sendControlHttp({
        method: 'GET',
        path: HOST_CONTROL_PATHS.status,
        port,
        token: '0'.repeat(64),
      });
      expect(wrongToken.status).toBe(401);

      const shortToken = await sendControlHttp({
        method: 'GET',
        path: HOST_CONTROL_PATHS.status,
        port,
        token: token.slice(0, 10),
      });
      expect(shortToken.status).toBe(401);

      const badScheme = await sendControlHttp({
        headers: { authorization: `Basic ${token}` },
        method: 'GET',
        path: HOST_CONTROL_PATHS.status,
        port,
      });
      expect(badScheme.status).toBe(401);

      const oversized = await sendControlHttp({
        body: JSON.stringify({ name: 'a'.repeat(70 * 1024) }),
        method: 'PUT',
        path: HOST_CONTROL_PATHS.settings,
        port,
        token,
      });
      expect(oversized.status).toBe(413);

      const notFound = await sendControlHttp({
        method: 'GET',
        path: '/control/nope',
        port,
        token,
      });
      expect(notFound.status).toBe(404);

      const wrongMethod = await sendControlHttp({
        method: 'POST',
        path: HOST_CONTROL_PATHS.status,
        port,
        token,
      });
      expect(wrongMethod.status).toBe(405);
    } finally {
      await host.close();
    }

    expect(existsSync(path.join(dataDir, CONTROL_FILE_NAME))).toBe(false);
    expect(readControlFile(dataDir)).toBeNull();
  });

  it('serves status, logs, pairing windows, device management, last-owner rule, and reset-ownership', async () => {
    const dataDir = makeTrackedTempDir(tempDirs, 'prism-host-control-devices-');
    const host = await startPrismHost({
      announce: false,
      controlHeartbeatIntervalMs: 0,
      controlServer: true,
      dataDir,
      host: '127.0.0.1',
      name: 'Studio Host',
      port: 0,
      remoteAccess: false,
    });
    const control = readControlFile(dataDir);
    const port = control?.port ?? 0;
    const token = control?.token ?? '';

    try {
      const initialStatusRes = await sendControlHttp({
        method: 'GET',
        path: HOST_CONTROL_PATHS.status,
        port,
        token,
      });
      expect(initialStatusRes.status).toBe(200);
      const initialStatus = initialStatusRes.json as HostControlStatus;
      expect(initialStatus.name).toBe('Studio Host');
      expect(initialStatus.hostId).toBe(host.identity.hostId);
      expect(initialStatus.fingerprint).toBe(host.identity.spkiFingerprint);
      expect(initialStatus.isKeepingAwake).toBe(false);
      expect(initialStatus.restartRequired).toBe(false);
      expect(initialStatus.pairingWindow?.role).toBe('owner');
      expect(initialStatus.pairingWindow?.code).toBe(host.initialSetupCode);
      expect(Array.isArray(initialStatus.lanAddresses)).toBe(true);
      expect(
        initialStatus.lanMacAddress === null ||
          /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/u.test(initialStatus.lanMacAddress ?? ''),
      ).toBe(true);

      const ownerIdentity = generateDeviceIdentity({ commonName: 'Owner Mac' });
      const pairedOwner = await pairClientOverHttp2({
        clientIdentity: ownerIdentity,
        code: host.initialSetupCode ?? '',
        deviceId: 'dev-owner-1',
        deviceName: 'Owner Mac',
        origin: host.origin,
      });
      expect(pairedOwner.kind).toBe('paired');

      const openedWindow = await sendControlHttp({
        body: JSON.stringify({ role: 'member' }),
        method: 'POST',
        path: HOST_CONTROL_PATHS.pairingWindow,
        port,
        token,
      });
      expect(openedWindow.status).toBe(201);
      const memberCode = (openedWindow.json as { code: string; role: string }).code;

      const memberIdentity = generateDeviceIdentity({ commonName: 'Member iPad' });
      const pairedMember = await pairClientOverHttp2({
        clientIdentity: memberIdentity,
        code: memberCode,
        deviceId: 'dev-member-1',
        deviceName: 'Member iPad',
        origin: host.origin,
      });
      expect(pairedMember.kind).toBe('paired');

      const openedViewer = await sendControlHttp({
        body: JSON.stringify({ role: 'viewer' }),
        method: 'POST',
        path: HOST_CONTROL_PATHS.pairingWindow,
        port,
        token,
      });
      expect(openedViewer.status).toBe(201);
      const closedViewer = await sendControlHttp({
        method: 'DELETE',
        path: HOST_CONTROL_PATHS.pairingWindow,
        port,
        token,
      });
      expect(closedViewer.status).toBe(200);
      expect(closedViewer.json).toEqual({ closed: true });

      const renameRes = await sendControlHttp({
        body: JSON.stringify({ name: 'Living Room iPad' }),
        method: 'PUT',
        path: controlDeviceNamePath('dev-member-1'),
        port,
        token,
      });
      expect(renameRes.status).toBe(200);
      expect((renameRes.json as { device: { name: string } }).device.name).toBe('Living Room iPad');

      const roleRes = await sendControlHttp({
        body: JSON.stringify({ role: 'viewer' }),
        method: 'PUT',
        path: controlDeviceRolePath('dev-member-1'),
        port,
        token,
      });
      expect(roleRes.status).toBe(200);
      expect((roleRes.json as { device: { role: string } }).device.role).toBe('viewer');

      // Last-owner protection blocks demoting or revoking the sole owner.
      const demoteLastOwner = await sendControlHttp({
        body: JSON.stringify({ role: 'member' }),
        method: 'PUT',
        path: controlDeviceRolePath('dev-owner-1'),
        port,
        token,
      });
      expect(demoteLastOwner.status).toBe(409);

      const revokeLastOwner = await sendControlHttp({
        method: 'POST',
        path: controlDeviceRevokePath('dev-owner-1'),
        port,
        token,
      });
      expect(revokeLastOwner.status).toBe(409);

      const revokeMember = await sendControlHttp({
        method: 'POST',
        path: controlDeviceRevokePath('dev-member-1'),
        port,
        token,
      });
      expect(revokeMember.status).toBe(200);

      const resetRes = await sendControlHttp({
        method: 'POST',
        path: HOST_CONTROL_PATHS.resetOwnership,
        port,
        token,
      });
      expect(resetRes.status).toBe(200);
      expect(resetRes.json).toMatchObject({ revokedOwnerCount: 1 });
      expect((resetRes.json as { code: string }).code).toMatch(/^[A-Z0-9-]+$/u);

      const logsRes = await sendControlHttp({
        method: 'GET',
        path: HOST_CONTROL_PATHS.logs,
        port,
        token,
      });
      expect(logsRes.status).toBe(200);
      const { entries } = logsRes.json as { entries: HostLogEntry[] };
      expect(entries.some((entry) => entry.category === 'server')).toBe(true);
      expect(entries.some((entry) => entry.category === 'auth')).toBe(true);
    } finally {
      await host.close();
    }
  });
});
