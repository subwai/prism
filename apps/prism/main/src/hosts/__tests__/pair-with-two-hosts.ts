import { type FakeHost, startFakeHost } from '#hosts/__tests__/fake-host-server';
import { HostManager } from '#hosts/manager';
import type { DeviceRole } from '@prism/sync';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

/**
 * This Mac, an owner of a primary whose library is at `libraryPath`, and paired as `mirrorRole`
 * with a second host.
 */
export async function pairWithTwoHosts(libraryPath: string, mirrorRole: DeviceRole = 'owner') {
  const dir = await mkdtemp(path.join(tmpdir(), 'prism-mirrors-'));
  onTestFinished(() => rm(dir, { force: true, recursive: true }));
  const manager = new HostManager({ dataDirectory: dir, prismVersion: '0.20.2' });
  onTestFinished(() => manager.close());
  const pair = (host: FakeHost) =>
    manager.pair({
      address: '127.0.0.1',
      code: host.pairingWindow?.formattedCode ?? '',
      port: host.port,
    });
  const primary = await startFakeHost({ hostId: 'primary', publicAddress: '198.51.100.25' });
  const mirror = await startFakeHost({ hostId: 'mirror', roleForPairing: mirrorRole });
  await pair(primary);
  await pair(mirror);
  await manager.setLibraryRoot({ hostId: 'primary', path: libraryPath });
  await manager.updateAddresses({ customAddress: 'photos.example.net', hostId: 'primary' });
  return { manager, mirror, primary };
}
