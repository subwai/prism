import { createFakeRouteHarness } from '#server/__tests__/fake-route';
import { authorizeHostRequest } from '#server/routes/router';
import {
  deviceNamePath,
  deviceRevokePath,
  deviceRolePath,
  HOST_API_PATHS,
  HOST_MANAGEMENT_PATHS,
} from '@prism/sync';
import { describe, expect, it } from 'vitest';

describe('host device management routes and immediate revocation', () => {
  it('enforces owner permissions, manages pairing windows and devices, and revokes immediately', async () => {
    const harness = createFakeRouteHarness();
    try {
      const ownerFp = harness.pairDevice({ deviceId: 'owner-1', name: 'Owner Mac', role: 'owner' });
      const memberFp = harness.pairDevice({
        deviceId: 'member-1',
        name: 'Partner Laptop',
        role: 'member',
      });
      const viewerFp = harness.pairDevice({
        deviceId: 'viewer-1',
        name: 'Guest iPad',
        role: 'viewer',
      });

      // Non-owners cannot open pairing windows, list devices, or mutate devices.
      expect(
        await harness.call({
          method: 'GET',
          path: HOST_MANAGEMENT_PATHS.devices,
          peerFingerprint: memberFp,
        }),
      ).toMatchObject({ status: 403 });
      expect(
        await harness.call({
          body: { role: 'viewer' },
          method: 'POST',
          path: HOST_MANAGEMENT_PATHS.pairingWindow,
          peerFingerprint: viewerFp,
        }),
      ).toMatchObject({ status: 403 });

      // Owner can open and close a pairing window.
      const opened = await harness.call({
        body: { role: 'member' },
        method: 'POST',
        path: HOST_MANAGEMENT_PATHS.pairingWindow,
        peerFingerprint: ownerFp,
      });
      expect(opened).toMatchObject({ body: { role: 'member' }, status: 201 });

      const closed = await harness.call({
        method: 'DELETE',
        path: HOST_MANAGEMENT_PATHS.pairingWindow,
        peerFingerprint: ownerFp,
      });
      expect(closed).toMatchObject({ body: { closed: true }, status: 200 });

      // Owner lists, renames, and promotes devices.
      const listed = await harness.call({
        method: 'GET',
        path: HOST_MANAGEMENT_PATHS.devices,
        peerFingerprint: ownerFp,
      });
      expect(listed.status).toBe(200);
      expect(
        (listed.body as { devices: { deviceId: string }[] }).devices.map(
          (device) => device.deviceId,
        ),
      ).toEqual(['owner-1', 'member-1', 'viewer-1']);

      const renamed = await harness.call({
        body: { name: 'Living Room Display' },
        method: 'PUT',
        path: deviceNamePath('viewer-1'),
        peerFingerprint: ownerFp,
      });
      expect(renamed).toMatchObject({
        body: { device: { deviceId: 'viewer-1', name: 'Living Room Display' } },
        status: 200,
      });

      const promoted = await harness.call({
        body: { role: 'member' },
        method: 'PUT',
        path: deviceRolePath('viewer-1'),
        peerFingerprint: ownerFp,
      });
      expect(promoted).toMatchObject({
        body: { device: { deviceId: 'viewer-1', role: 'member' } },
        status: 200,
      });

      // Sole owner cannot revoke itself over the network; wrong method returns 405.
      expect(
        await harness.call({
          method: 'POST',
          path: deviceRevokePath('owner-1'),
          peerFingerprint: ownerFp,
        }),
      ).toMatchObject({ status: 409 });
      expect(
        await harness.call({
          method: 'GET',
          path: deviceRevokePath('viewer-1'),
          peerFingerprint: ownerFp,
        }),
      ).toMatchObject({ status: 405 });

      // Revoking viewer-1 immediately causes authorizeHostRequest to deny it.
      expect(
        authorizeHostRequest(harness.context, {
          method: 'GET',
          path: HOST_API_PATHS.status,
          peerFingerprint: viewerFp,
        }),
      ).toBe(true);

      const revoked = await harness.call({
        method: 'POST',
        path: deviceRevokePath('viewer-1'),
        peerFingerprint: ownerFp,
      });
      expect(revoked.status).toBe(200);
      expect(
        (revoked.body as { device: { revokedAtMs: number | null } }).device.revokedAtMs,
      ).not.toBeNull();

      expect(
        authorizeHostRequest(harness.context, {
          method: 'GET',
          path: HOST_API_PATHS.status,
          peerFingerprint: viewerFp,
        }),
      ).toBe(false);
    } finally {
      harness.close();
    }
  });
});
