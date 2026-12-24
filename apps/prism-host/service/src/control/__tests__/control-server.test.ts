import { createFakeControlHarness } from '#control/__tests__/fake-control';
import { sendControlHttp } from '#control/__tests__/helpers';
import { readControlFile } from '#control/control-file';
import { HostControlServer } from '#control/control-server';
import {
  CONTROL_FILE_NAME,
  controlDeviceNamePath,
  controlDeviceRevokePath,
  controlDeviceRolePath,
  HOST_CONTROL_PATHS,
  type HostControlStatus,
  type HostLogEntry,
} from '#control/types';
import { cleanupTempDirs, makeTrackedTempDir } from '#server/__tests__/helpers';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('HostControlServer auth, control.json lifecycle, and routes', () => {
  it('writes and cleans control.json and enforces bearer auth, body limits, 404, and 405', async () => {
    const controlDir = makeTrackedTempDir(tempDirs, 'prism-host-control-auth-');
    const harness = createFakeControlHarness({ name: 'Control Host' });
    const server = await HostControlServer.start({
      context: harness.context,
      controlDir,
      startedAtMs: 1_700_000_000_000,
    });

    try {
      const controlInfo = readControlFile(controlDir);
      expect(controlInfo).not.toBeNull();
      expect(controlInfo?.pid).toBe(process.pid);
      expect(controlInfo?.token).toMatch(/^[0-9a-f]{64}$/u);
      expect(server.host).toBe('127.0.0.1');
      expect(server.port).toBe(controlInfo?.port);

      const { port, token } = server;

      expect(
        (await sendControlHttp({ method: 'GET', path: HOST_CONTROL_PATHS.status, port })).status,
      ).toBe(401);
      expect(
        (
          await sendControlHttp({
            method: 'GET',
            path: HOST_CONTROL_PATHS.status,
            port,
            token: '0'.repeat(64),
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await sendControlHttp({
            method: 'GET',
            path: HOST_CONTROL_PATHS.status,
            port,
            token: token.slice(0, 10),
          })
        ).status,
      ).toBe(401);
      expect(
        (
          await sendControlHttp({
            headers: { authorization: `Basic ${token}` },
            method: 'GET',
            path: HOST_CONTROL_PATHS.status,
            port,
          })
        ).status,
      ).toBe(401);

      const oversizedBody = JSON.stringify({ name: 'a'.repeat(70 * 1024) });
      const oversizedRes = await sendControlHttp({
        body: oversizedBody,
        method: 'PUT',
        path: HOST_CONTROL_PATHS.settings,
        port,
        token,
      });
      expect(oversizedRes.status).toBe(413);
      expect(
        (
          await sendControlHttp({
            body: '{"path":',
            method: 'POST',
            path: HOST_CONTROL_PATHS.foldersBrowse,
            port,
            token,
          })
        ).status,
      ).toBe(400);
      expect(
        (await sendControlHttp({ method: 'GET', path: '/control/nope', port, token })).status,
      ).toBe(404);
      expect(
        (
          await sendControlHttp({
            method: 'POST',
            path: HOST_CONTROL_PATHS.status,
            port,
            token,
          })
        ).status,
      ).toBe(405);
    } finally {
      await server.close();
      harness.close();
    }

    expect(existsSync(path.join(controlDir, CONTROL_FILE_NAME))).toBe(false);
    expect(readControlFile(controlDir)).toBeNull();
  });

  it('serves status, logs, pairing window, device actions, ownership reset, and 409 thumbnails before a library is chosen', async () => {
    const harness = createFakeControlHarness({ name: 'Studio Host' });
    try {
      harness.logBuffer.info('server', 'Host started');
      harness.pairDevice('dev-owner-1', 'owner', 'Owner Mac');
      harness.pairDevice('dev-member-1', 'member', 'Member iPad');

      const statusRes = await harness.call({ method: 'GET', path: HOST_CONTROL_PATHS.status });
      expect(statusRes.status).toBe(200);
      const status = statusRes.json as HostControlStatus;
      expect(status.name).toBe('Studio Host');
      expect(status.hostId).toBe(harness.identity.hostId);
      expect(status.storedThumbnails).toBeNull();

      // Clearing thumbnails before a library is open returns 409.
      expect(
        await harness.call({ method: 'DELETE', path: HOST_CONTROL_PATHS.thumbnails }),
      ).toMatchObject({ status: 409 });

      const opened = await harness.call({
        body: { role: 'viewer' },
        method: 'POST',
        path: HOST_CONTROL_PATHS.pairingWindow,
      });
      expect(opened).toMatchObject({ json: { role: 'viewer' }, status: 201 });

      const closed = await harness.call({
        method: 'DELETE',
        path: HOST_CONTROL_PATHS.pairingWindow,
      });
      expect(closed).toEqual({ json: { closed: true }, status: 200, text: '{"closed":true}' });

      const renamed = await harness.call({
        body: { name: 'Living Room iPad' },
        method: 'PUT',
        path: controlDeviceNamePath('dev-member-1'),
      });
      expect(renamed).toMatchObject({
        json: { device: { name: 'Living Room iPad' } },
        status: 200,
      });

      const roleChanged = await harness.call({
        body: { role: 'viewer' },
        method: 'PUT',
        path: controlDeviceRolePath('dev-member-1'),
      });
      expect(roleChanged).toMatchObject({ json: { device: { role: 'viewer' } }, status: 200 });

      const revoked = await harness.call({
        method: 'POST',
        path: controlDeviceRevokePath('dev-member-1'),
      });
      expect(revoked.status).toBe(200);

      const reset = await harness.call({
        method: 'POST',
        path: HOST_CONTROL_PATHS.resetOwnership,
      });
      expect(reset).toMatchObject({ json: { revokedOwnerCount: 1 }, status: 200 });

      const logsRes = await harness.call({ method: 'GET', path: HOST_CONTROL_PATHS.logs });
      expect(logsRes.status).toBe(200);
      expect((logsRes.json as { entries: HostLogEntry[] }).entries[0]?.category).toBe('server');
    } finally {
      harness.close();
    }
  });
});
