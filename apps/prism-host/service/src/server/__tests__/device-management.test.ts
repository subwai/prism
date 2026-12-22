import {
  ClosePairingWindowResponseSchema,
  deviceNamePath,
  DeviceResponseSchema,
  deviceRevokePath,
  deviceRolePath,
  HOST_MANAGEMENT_PATHS,
  ListDevicesResponseSchema,
  OpenPairingWindowResponseSchema,
  startPrismHost,
} from '#index';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import {
  generateDeviceIdentity,
  HOST_API_PATHS,
  HostStatusSchema,
  Http2SyncClient,
} from '@prism/sync';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('PrismHost device management and revocation', () => {
  it('supports member/viewer pairing windows, role enforcement, rename, role change, and immediate revocation', async () => {
    const dataDir = makeTrackedTempDir(tempDirs);
    const host = await startPrismHost({
      announce: false,
      dataDir,
      host: '127.0.0.1',
      port: 0,
    });

    try {
      const ownerIdentity = generateDeviceIdentity({ commonName: 'Owner' });
      const memberIdentity = generateDeviceIdentity({ commonName: 'Member' });
      const viewerIdentity = generateDeviceIdentity({ commonName: 'Viewer' });

      expect(
        (
          await pairClientOverHttp2({
            clientIdentity: ownerIdentity,
            code: host.initialSetupCode ?? '',
            deviceId: 'owner-1',
            deviceName: 'Owner Mac',
            origin: host.origin,
          })
        ).kind,
      ).toBe('paired');

      const ownerClient = await Http2SyncClient.connect({
        clientIdentity: ownerIdentity,
        mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
        origin: host.origin,
      });

      try {
        // Owner opens a pairing window for a member and pairs it.
        const memberWindow = await ownerClient.requestJson({
          body: { role: 'member' },
          method: 'POST',
          path: HOST_MANAGEMENT_PATHS.pairingWindow,
          schema: OpenPairingWindowResponseSchema,
        });
        expect(memberWindow.status).toBe(201);
        expect(memberWindow.body.role).toBe('member');

        const memberPair = await pairClientOverHttp2({
          clientIdentity: memberIdentity,
          code: memberWindow.body.code,
          deviceId: 'member-1',
          deviceName: 'Partner Laptop',
          origin: host.origin,
        });
        expect(memberPair).toMatchObject({ kind: 'paired', response: { role: 'member' } });

        // Owner opens a pairing window for a viewer and pairs it.
        const viewerWindow = await ownerClient.requestJson({
          body: { role: 'viewer' },
          method: 'POST',
          path: HOST_MANAGEMENT_PATHS.pairingWindow,
          schema: OpenPairingWindowResponseSchema,
        });
        const viewerPair = await pairClientOverHttp2({
          clientIdentity: viewerIdentity,
          code: viewerWindow.body.code,
          deviceId: 'viewer-1',
          deviceName: 'Guest iPad',
          origin: host.origin,
        });
        expect(viewerPair).toMatchObject({ kind: 'paired', response: { role: 'viewer' } });

        // Owner can also open and close a pairing window early.
        await ownerClient.requestJson({
          body: { role: 'viewer' },
          method: 'POST',
          path: HOST_MANAGEMENT_PATHS.pairingWindow,
          schema: OpenPairingWindowResponseSchema,
        });
        const closedRes = await ownerClient.requestJson({
          method: 'DELETE',
          path: HOST_MANAGEMENT_PATHS.pairingWindow,
          schema: ClosePairingWindowResponseSchema,
        });
        expect(closedRes.body.closed).toBe(true);

        const memberClient = await Http2SyncClient.connect({
          clientIdentity: memberIdentity,
          mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
          origin: host.origin,
        });
        const viewerClient = await Http2SyncClient.connect({
          clientIdentity: viewerIdentity,
          mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
          origin: host.origin,
        });

        try {
          const memberStatus = await memberClient.requestJson({
            method: 'GET',
            path: HOST_API_PATHS.status,
            schema: HostStatusSchema,
          });
          expect(memberStatus.body.pairedDeviceCount).toBe(3);

          // Non-owners cannot access owner-only management endpoints.
          await expect(
            memberClient.requestJson({ method: 'GET', path: HOST_MANAGEMENT_PATHS.devices }),
          ).rejects.toMatchObject({ code: 'unauthorized', status: 403 });
          await expect(
            viewerClient.requestJson({
              body: { path: null },
              method: 'POST',
              path: HOST_API_PATHS.foldersBrowse,
            }),
          ).rejects.toMatchObject({ code: 'unauthorized', status: 403 });

          const listRes = await ownerClient.requestJson({
            method: 'GET',
            path: HOST_MANAGEMENT_PATHS.devices,
            schema: ListDevicesResponseSchema,
          });
          expect(listRes.body.devices.map((device) => device.deviceId)).toEqual([
            'owner-1',
            'member-1',
            'viewer-1',
          ]);

          const renamed = await ownerClient.requestJson({
            body: { name: 'Living Room Display' },
            method: 'PUT',
            path: deviceNamePath('viewer-1'),
            schema: DeviceResponseSchema,
          });
          expect(renamed.body.device.name).toBe('Living Room Display');

          const promoted = await ownerClient.requestJson({
            body: { role: 'member' },
            method: 'PUT',
            path: deviceRolePath('viewer-1'),
            schema: DeviceResponseSchema,
          });
          expect(promoted.body.device.role).toBe('member');

          // Sole owner cannot revoke itself over the network.
          await expect(
            ownerClient.requestJson({ method: 'POST', path: deviceRevokePath('owner-1') }),
          ).rejects.toMatchObject({ status: 409 });

          // Revoking `viewer-1` takes effect immediately on its already-open HTTP/2 connection.
          const revoked = await ownerClient.requestJson({
            method: 'POST',
            path: deviceRevokePath('viewer-1'),
            schema: DeviceResponseSchema,
          });
          expect(revoked.body.device.revokedAtMs).not.toBeNull();
          await expect(
            viewerClient.requestJson({ method: 'GET', path: HOST_API_PATHS.status }),
          ).rejects.toMatchObject({ code: 'unauthorized', status: 403 });

          // Local host ownership reset revokes the sole owner immediately and opens a new setup code.
          const reset = host.resetOwnership();
          expect(reset.revokedOwnerCount).toBe(1);
          await expect(
            ownerClient.requestJson({ method: 'GET', path: HOST_API_PATHS.status }),
          ).rejects.toMatchObject({ code: 'unauthorized', status: 403 });

          const replacementOwner = generateDeviceIdentity({ commonName: 'Replacement Owner' });
          const replacementPair = await pairClientOverHttp2({
            clientIdentity: replacementOwner,
            code: reset.code,
            deviceId: 'owner-2',
            deviceName: 'Replacement Mac',
            origin: host.origin,
          });
          expect(replacementPair.kind).toBe('paired');
        } finally {
          await memberClient.close();
          await viewerClient.close();
        }
      } finally {
        await ownerClient.close();
      }
    } finally {
      await host.close();
    }
  });
});
