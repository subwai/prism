import type { MdnsServiceRecord } from '#discovery/dns-packet';
import type { HostAdvertiser } from '#discovery/mdns-advertiser';
import { startPrismHost } from '#index';
import {
  cleanupTempDirs,
  makeTrackedTempDir,
  pairClientOverHttp2,
} from '#server/__tests__/helpers';
import {
  generateDeviceIdentity,
  HOST_API_PATHS,
  HOST_API_VERSION,
  HostCapabilitiesSchema,
  HostStatusSchema,
  Http2SyncClient,
  PRISM_HEADERS,
  type VersionCompatibility,
} from '@prism/sync';
import { afterEach, describe, expect, it } from 'vitest';

const tempDirs: string[] = [];

afterEach(() => {
  cleanupTempDirs(tempDirs);
});

describe('PrismHost pairing, mTLS auth, and handshake', () => {
  it('completes first-time owner PAKE setup, blocks reuse, persists across restarts, and negotiates versions', async () => {
    const dataDir = makeTrackedTempDir(tempDirs);
    const advertisedUpdates: MdnsServiceRecord[] = [];
    let advertiserStarted = false;
    let advertiserStopped = false;
    const fakeAdvertiser: HostAdvertiser = {
      start: () => {
        advertiserStarted = true;
        return Promise.resolve();
      },
      stop: () => {
        advertiserStopped = true;
        return Promise.resolve();
      },
      update: (service) => {
        advertisedUpdates.push(service);
      },
    };

    const ownerIdentity = generateDeviceIdentity({ commonName: 'Owner Mac' });
    const strangerIdentity = generateDeviceIdentity({ commonName: 'Stranger Mac' });

    const host = await startPrismHost({
      advertiser: fakeAdvertiser,
      announce: true,
      dataDir,
      host: '127.0.0.1',
      name: 'Family NAS',
      port: 0,
    });

    expect(advertiserStarted).toBe(true);
    expect(host.initialSetupCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/u);

    try {
      // Unpaired local loopback clients are still rejected: never trust local IP to skip mTLS.
      const unpaired = await Http2SyncClient.connect({
        clientIdentity: ownerIdentity,
        mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
        origin: host.origin,
      });
      try {
        await expect(
          unpaired.requestJson({ method: 'GET', path: HOST_API_PATHS.status }),
        ).rejects.toMatchObject({ code: 'unauthorized', status: 403 });
      } finally {
        await unpaired.close();
      }

      // Missing client cert gets 401.
      const anonymous = await Http2SyncClient.connect({
        mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
        origin: host.origin,
      });
      try {
        await expect(
          anonymous.requestJson({ method: 'GET', path: HOST_API_PATHS.status }),
        ).rejects.toMatchObject({ code: 'unauthorized', status: 401 });
      } finally {
        await anonymous.close();
      }

      // Owner completes PAKE setup with the one-time setup code.
      const setupCode = host.initialSetupCode ?? '';
      const paired = await pairClientOverHttp2({
        clientIdentity: ownerIdentity,
        code: setupCode,
        deviceId: 'owner-mac',
        deviceName: 'Owner MacBook',
        origin: host.origin,
      });
      expect(paired.kind).toBe('paired');
      if (paired.kind === 'paired') {
        expect(paired.response.role).toBe('owner');
        expect(paired.response.hostFingerprint).toBe(host.identity.spkiFingerprint);
      }

      // Consuming the setup code updates mDNS metadata to `pairingOpen: false`.
      expect(advertisedUpdates.at(-1)?.pairingOpen).toBe(false);

      // Reusing the setup code from another device fails immediately.
      await expect(
        pairClientOverHttp2({
          clientIdentity: strangerIdentity,
          code: setupCode,
          deviceId: 'stranger-mac',
          deviceName: 'Stranger Mac',
          origin: host.origin,
        }),
      ).rejects.toMatchObject({ code: 'unauthorized', status: 403 });

      // Owner connects with pinned mTLS and checks capabilities, handshake compatibility, and status.
      const ownerClient = await Http2SyncClient.connect({
        clientIdentity: ownerIdentity,
        mode: { expectedHostFingerprint: host.identity.spkiFingerprint, kind: 'pinned' },
        origin: host.origin,
      });
      try {
        const caps = await ownerClient.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.capabilities,
          schema: HostCapabilitiesSchema,
        });
        expect(caps.body.apiVersions).toEqual([HOST_API_VERSION]);
        expect(caps.headers[PRISM_HEADERS.apiVersion]).toBe(String(HOST_API_VERSION));

        const compatibleHandshake = await ownerClient.requestJson<{
          compatibility: VersionCompatibility;
        }>({
          body: {
            apiVersions: [1],
            changeFormats: [1],
            noteFormats: [],
            prismVersion: '0.20.3',
            snapshotFormats: [1],
          },
          method: 'POST',
          path: HOST_API_PATHS.capabilities,
        });
        expect(compatibleHandshake.body.compatibility.kind).toBe('compatible');

        const newerClientHandshake = await ownerClient.requestJson<{
          compatibility: VersionCompatibility;
        }>({
          body: {
            apiVersions: [2],
            changeFormats: [1],
            noteFormats: [],
            prismVersion: '2.0.0',
            snapshotFormats: [1],
          },
          method: 'POST',
          path: HOST_API_PATHS.capabilities,
        });
        expect(newerClientHandshake.body.compatibility.kind).toBe('update-host');

        // Unsupported API version header returns 426 Upgrade Required.
        await expect(
          ownerClient.requestJson({
            headers: { [PRISM_HEADERS.apiVersion]: '99' },
            method: 'GET',
            path: HOST_API_PATHS.status,
          }),
        ).rejects.toMatchObject({ status: 426 });

        const status = await ownerClient.requestJson({
          method: 'GET',
          path: HOST_API_PATHS.status,
          schema: HostStatusSchema,
        });
        expect(status.body.name).toBe('Family NAS');
        expect(status.body.pairedDeviceCount).toBe(1);
        expect(status.body.pairingOpen).toBe(false);
        expect(status.body.libraryOnline).toBe(false);
        expect(status.body.diskSpace).not.toBeNull();
        expect(
          status.body.lanMacAddress === null ||
            /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/u.test(status.body.lanMacAddress ?? ''),
        ).toBe(true);
      } finally {
        await ownerClient.close();
      }
    } finally {
      await host.close();
    }

    expect(advertiserStopped).toBe(true);

    // Restarting on the same data directory keeps the identity and opens no setup window.
    const restarted = await startPrismHost({
      announce: false,
      dataDir,
      host: '127.0.0.1',
      port: 0,
    });
    try {
      expect(restarted.initialSetupCode).toBeNull();
      expect(restarted.identity.spkiFingerprint).toBe(host.identity.spkiFingerprint);
    } finally {
      await restarted.close();
    }
  });

  it('locks out after repeated wrong codes and rejects relayed wrong-host-fingerprint PAKE', async () => {
    const dataDir = makeTrackedTempDir(tempDirs);
    const host = await startPrismHost({
      announce: false,
      dataDir,
      host: '127.0.0.1',
      port: 0,
    });
    const setupCode = host.initialSetupCode ?? '';

    try {
      const attacker = generateDeviceIdentity({ commonName: 'Attacker' });
      const impostorHost = generateDeviceIdentity({ commonName: 'Impostor Host' });

      // Relaying a pairing code bound to a fake host's fingerprint fails PAKE confirmation.
      const relayed = await pairClientOverHttp2({
        clientIdentity: attacker,
        code: setupCode,
        deviceId: 'relay-client',
        deviceName: 'Relayed Mac',
        origin: host.origin,
        overrideHostFingerprint: impostorHost.fingerprint,
      });
      expect(relayed.kind).toBe('client-pake-failed');

      // Four more wrong-code attempts exhaust the default 5-attempt window.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const wrong = await pairClientOverHttp2({
          clientIdentity: attacker,
          code: 'AAAA-BBBB',
          deviceId: `wrong-${attempt}`,
          deviceName: 'Guesser',
          origin: host.origin,
        });
        expect(wrong.kind).toBe('client-pake-failed');
      }

      // Even with the real code, the 6th attempt is rejected with 429 (window locked).
      const legitOwner = generateDeviceIdentity({ commonName: 'Legit Owner' });
      await expect(
        pairClientOverHttp2({
          clientIdentity: legitOwner,
          code: setupCode,
          deviceId: 'legit-owner',
          deviceName: 'Legit Owner',
          origin: host.origin,
        }),
      ).rejects.toMatchObject({ status: 429 });
    } finally {
      await host.close();
    }
  });
});
