import {
  finishClientPake,
  generateDeviceIdentity,
  isCertificateExpired,
  openPairingWindow,
  respondHostPake,
  startClientPake,
  verifyHostPake,
} from '#auth';
import {
  HOST_API_PATHS,
  PairingFinishRequestSchema,
  PairingFinishResponseSchema,
  PairingStartRequestSchema,
  PairingStartResponseSchema,
} from '#protocol';
import { Http2SyncClient, Http2SyncServer } from '#transport';
import { describe, expect, it } from 'vitest';

describe('HTTP/2 loopback mTLS authentication and PAKE pairing', () => {
  it('accepts expired server and client certs when pinned keys match, and rejects mismatches', async () => {
    const expiredHost = generateDeviceIdentity({
      commonName: 'expired-host',
      notAfter: new Date('2020-01-02T00:00:00Z'),
      notBefore: new Date('2020-01-01T00:00:00Z'),
    });
    const expiredClient = generateDeviceIdentity({
      commonName: 'expired-client',
      notAfter: new Date('2020-01-02T00:00:00Z'),
      notBefore: new Date('2020-01-01T00:00:00Z'),
    });
    const stranger = generateDeviceIdentity({ commonName: 'stranger' });

    expect(isCertificateExpired(expiredHost.certificatePem)).toBe(true);
    expect(isCertificateExpired(expiredClient.certificatePem)).toBe(true);

    const server = await Http2SyncServer.listen({
      authorize: ({ peerFingerprint }) => peerFingerprint === expiredClient.fingerprint,
      handler: (request, response) => {
        response.sendJson(200, { ok: true, peer: request.peerFingerprint });
      },
      identity: expiredHost,
    });

    const origin = `https://${server.address.host}:${server.address.port}`;
    try {
      const client = await Http2SyncClient.connect({
        clientIdentity: expiredClient,
        mode: { expectedHostFingerprint: expiredHost.fingerprint, kind: 'pinned' },
        origin,
      });
      try {
        const reply = await client.requestJson<{ ok: boolean; peer: string }>({
          method: 'GET',
          path: HOST_API_PATHS.status,
        });
        expect(reply.status).toBe(200);
        expect(reply.body).toEqual({ ok: true, peer: expiredClient.fingerprint });
      } finally {
        await client.close();
      }

      // Mismatched host pin fails at TLS connect before any HTTP/2 request is sent.
      await expect(
        Http2SyncClient.connect({
          clientIdentity: expiredClient,
          mode: { expectedHostFingerprint: stranger.fingerprint, kind: 'pinned' },
          origin,
        }),
      ).rejects.toMatchObject({ code: 'pin-mismatch' });

      // Valid host pin but unauthorized client cert is rejected with 403.
      const unauthorizedClient = await Http2SyncClient.connect({
        clientIdentity: stranger,
        mode: { expectedHostFingerprint: expiredHost.fingerprint, kind: 'pinned' },
        origin,
      });
      try {
        await expect(
          unauthorizedClient.requestJson({ method: 'GET', path: HOST_API_PATHS.status }),
        ).rejects.toMatchObject({ code: 'unauthorized', status: 403 });
      } finally {
        await unauthorizedClient.close();
      }

      // Missing client cert is rejected with 401.
      const anonymousClient = await Http2SyncClient.connect({
        mode: { expectedHostFingerprint: expiredHost.fingerprint, kind: 'pinned' },
        origin,
      });
      try {
        await expect(
          anonymousClient.requestJson({ method: 'GET', path: HOST_API_PATHS.status }),
        ).rejects.toMatchObject({ code: 'unauthorized', status: 401 });
      } finally {
        await anonymousClient.close();
      }
    } finally {
      await server.close();
    }
  });

  it('supports pairing mode + PAKE bound to the TLS host fingerprint, then mutual pinning', async () => {
    const host = generateDeviceIdentity({ commonName: 'new-host' });
    const clientIdentity = generateDeviceIdentity({ commonName: 'owner-mac' });
    const pairingWindow = openPairingWindow({ role: 'owner' });
    const pinnedClients = new Set<string>();
    const pendingPake = new Map<string, ReturnType<typeof respondHostPake>>();

    const server = await Http2SyncServer.listen({
      authorize: ({ path, peerFingerprint }) => {
        if (path === HOST_API_PATHS.pairingStart || path === HOST_API_PATHS.pairingFinish) {
          return true;
        }
        return peerFingerprint !== null && pinnedClients.has(peerFingerprint);
      },
      handler: async (request, response) => {
        if (request.path === HOST_API_PATHS.pairingStart) {
          const body = await request.readJson(PairingStartRequestSchema);
          const step = respondHostPake({
            clientFingerprint: request.peerFingerprint ?? '',
            clientMessage: Buffer.from(body.clientPakeMessageBase64, 'base64'),
            code: pairingWindow.code,
            hostFingerprint: host.fingerprint,
          });
          if (step.kind !== 'ok') {
            response.sendError(400, step.reason);
            return;
          }
          pendingPake.set('sess-1', step);
          response.sendJson(200, {
            hostConfirmMacBase64: Buffer.from(step.hostConfirmMac).toString('base64'),
            hostFingerprint: host.fingerprint,
            hostId: 'host-1',
            hostName: 'Home Host',
            hostPakeMessageBase64: Buffer.from(step.message).toString('base64'),
            sessionId: 'sess-1',
          });
          return;
        }
        if (request.path === HOST_API_PATHS.pairingFinish) {
          const body = await request.readJson(PairingFinishRequestSchema);
          const stored = pendingPake.get(body.sessionId);
          if (!stored || stored.kind !== 'ok') {
            response.sendError(400, 'Unknown pairing session.');
            return;
          }
          const verified = verifyHostPake({
            clientConfirmMac: Buffer.from(body.clientConfirmMacBase64, 'base64'),
            state: stored.state,
          });
          if (verified.kind !== 'verified') {
            response.sendError(403, verified.reason);
            return;
          }
          if (request.peerFingerprint) {
            pinnedClients.add(request.peerFingerprint);
          }
          response.sendJson(200, {
            capabilities: {
              apiVersions: [1],
              catalogEpoch: null,
              catalogMigrations: [],
              changeFormats: [1],
              hostRole: 'read-only',
              libraryId: null,
              noteFormats: [],
              prismVersion: '0.21.0',
              snapshotFormats: [1],
            },
            hostFingerprint: host.fingerprint,
            hostId: 'host-1',
            hostName: 'Home Host',
            hostPublicKeyDerBase64: Buffer.from(host.publicKeyDer).toString('base64'),
            role: pairingWindow.role,
          });
          return;
        }
        response.sendJson(200, { paired: true });
      },
      identity: host,
    });

    const origin = `https://${server.address.host}:${server.address.port}`;
    try {
      const pairingClient = await Http2SyncClient.connect({
        clientIdentity,
        mode: { kind: 'pairing' },
        origin,
      });
      try {
        expect(pairingClient.peerFingerprint).toBe(host.fingerprint);
        const clientStart = startClientPake({
          clientFingerprint: clientIdentity.fingerprint,
          code: pairingWindow.formattedCode,
          hostFingerprint: pairingClient.peerFingerprint,
        });

        const startRes = await pairingClient.requestJson({
          body: {
            clientPakeMessageBase64: Buffer.from(clientStart.message).toString('base64'),
            clientPublicKeyDerBase64: Buffer.from(clientIdentity.publicKeyDer).toString('base64'),
            deviceId: 'mac-1',
            deviceName: 'Owner Mac',
          },
          method: 'POST',
          path: HOST_API_PATHS.pairingStart,
          schema: PairingStartResponseSchema,
        });

        const verified = finishClientPake({
          hostConfirmMac: Buffer.from(startRes.body.hostConfirmMacBase64, 'base64'),
          hostMessage: Buffer.from(startRes.body.hostPakeMessageBase64, 'base64'),
          state: clientStart.state,
        });
        expect(verified.kind).toBe('verified');
        if (verified.kind !== 'verified') {
          return;
        }

        const finishRes = await pairingClient.requestJson({
          body: {
            clientConfirmMacBase64: Buffer.from(verified.clientConfirmMac).toString('base64'),
            sessionId: startRes.body.sessionId,
          },
          method: 'POST',
          path: HOST_API_PATHS.pairingFinish,
          schema: PairingFinishResponseSchema,
        });
        expect(finishRes.body.role).toBe('owner');
        expect(pinnedClients.has(clientIdentity.fingerprint)).toBe(true);
      } finally {
        await pairingClient.close();
      }
    } finally {
      await server.close();
    }
  });
});
