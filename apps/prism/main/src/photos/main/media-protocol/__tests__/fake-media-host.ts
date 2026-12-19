import { HostManager } from '#hosts/manager';
import {
  clampByteRange,
  formatContentRangeHeader,
  generateDeviceIdentity,
  HOST_API_PATHS,
  Http2SyncServer,
  parseOriginalRangeHeaders,
} from '@prism/sync';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { onTestFinished } from 'vitest';

export const VIDEO_PAYLOAD = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
export const PREVIEW_PAYLOAD = Buffer.from('fake-webp-preview-bytes');

export interface MediaHostFixture {
  hostId: string;
  hostRequests: string[];
  manager: HostManager;
  slowStreamAborted: Promise<boolean>;
}

/** Starts a loopback HTTP/2 fake media host supporting originals, ranges, previews, and slow streams. */
export async function startMediaHostFixture(): Promise<MediaHostFixture> {
  const dir = await mkdtemp(path.join(tmpdir(), 'prism-host-media-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));

  const hostIdentity = generateDeviceIdentity({ commonName: 'media-host' });
  const manager = new HostManager({
    connectTimeoutMs: 3000,
    dataDirectory: dir,
    prismVersion: '0.20.2',
    requestTimeoutMs: 3000,
  });
  onTestFinished(() => manager.close());

  const clientIdentity = await manager.store.getOrCreateIdentity();
  const hostRequests: string[] = [];

  let resolveSlowAborted!: (aborted: boolean) => void;
  const slowStreamAborted = new Promise<boolean>((resolve) => {
    resolveSlowAborted = resolve;
  });

  const server = await Http2SyncServer.listen({
    authorize: ({ peerFingerprint }) => peerFingerprint === clientIdentity.fingerprint,
    handler: async (request, response) => {
      const fullPath =
        request.query.size > 0 ? `${request.path}?${request.query.toString()}` : request.path;
      hostRequests.push(`${request.method} ${fullPath}`);

      if (request.path === `${HOST_API_PATHS.originalPrefix}42`) {
        const parsed = parseOriginalRangeHeaders(request.headers);
        const total = VIDEO_PAYLOAD.byteLength;
        if (parsed?.range) {
          const clamped = clampByteRange(parsed.range, total);
          if (clamped.kind === 'unsatisfiable') {
            response.sendJson(
              416,
              { error: 'Range not satisfiable.' },
              { 'content-range': `bytes */${total}` },
            );
            return;
          }
          const slice = VIDEO_PAYLOAD.subarray(clamped.start, clamped.end + 1);
          await response.sendStream(206, Readable.from([slice]), {
            'accept-ranges': 'bytes',
            'content-length': String(slice.byteLength),
            'content-range': formatContentRangeHeader({
              end: clamped.end,
              start: clamped.start,
              total,
            }),
            'content-type': 'video/mp4',
          });
          return;
        }
        await response.sendStream(200, Readable.from([VIDEO_PAYLOAD]), {
          'accept-ranges': 'bytes',
          'content-length': String(total),
          'content-type': 'video/mp4',
        });
        return;
      }

      if (request.path === `${HOST_API_PATHS.originalPrefix}99`) {
        let timer: ReturnType<typeof setInterval> | null = null;
        let sentInitial = false;
        const slow = new Readable({
          destroy(_error, callback) {
            if (timer) {
              clearInterval(timer);
              timer = null;
            }
            callback(null);
          },
          read() {
            if (!sentInitial) {
              sentInitial = true;
              this.push(Buffer.from('chunk-0|'));
              timer = setInterval(() => {
                if (!this.destroyed) {
                  this.push(Buffer.from('chunk-next|'));
                }
              }, 25);
              timer.unref();
            }
          },
        });
        request.signal.addEventListener(
          'abort',
          () => {
            slow.destroy();
            resolveSlowAborted(true);
          },
          { once: true },
        );
        await response.sendStream(200, slow, {
          'accept-ranges': 'bytes',
          'content-type': 'video/mp4',
        });
        return;
      }

      if (request.path === `${HOST_API_PATHS.previewPrefix}42`) {
        await response.sendStream(200, Readable.from([PREVIEW_PAYLOAD]), {
          'content-length': String(PREVIEW_PAYLOAD.byteLength),
          'content-type': 'image/webp',
        });
        return;
      }

      response.sendError(404, 'Not found.');
    },
    identity: {
      certificatePem: hostIdentity.certificatePem,
      privateKeyPem: hostIdentity.privateKeyPem,
    },
  });
  onTestFinished(() => server.close());

  const hostId = 'host-media-1';
  await manager.store.upsertSavedHost({
    addresses: { custom: null, local: '127.0.0.1', public: null },
    displayName: 'Media Host',
    fingerprint: hostIdentity.fingerprint,
    hostId,
    hostRole: null,
    lastConnectedMs: Date.now(),
    libraryId: 'lib-media-1',
    libraryName: 'Media Library',
    pairedAtMs: Date.now(),
    port: server.address.port,
    role: 'owner',
  });

  return { hostId, hostRequests, manager, slowStreamAborted };
}
