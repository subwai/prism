import { discoverHostEndpoint } from '#hosts/discovery/discover-host-endpoint';
import { encodeDnsResponse, MdnsHostBrowser, PRISM_MDNS_SERVICE_TYPE } from '@prism/sync';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

function announcementOfNas({ address, port }: { address: string; port: number }): Buffer {
  const name = `home-nas.${PRISM_MDNS_SERVICE_TYPE}`;
  const target = 'home-nas.local';
  return encodeDnsResponse([
    { kind: 'srv', name, port, target, ttl: 120 },
    { entries: { id: 'host-nas', name: 'Home NAS' }, kind: 'txt', name, ttl: 120 },
    { address, kind: 'a', name: target, ttl: 120 },
  ]);
}

describe('discoverHostEndpoint', () => {
  test('returns immediately if the browser already knows an untried endpoint', async () => {
    const browser = new MdnsHostBrowser({ now: () => 50_000 });
    browser.handlePacket(announcementOfNas({ address: '192.168.50.108', port: 8443 }));
    const retainDiscovery = vi.fn(() => vi.fn());

    const endpoint = await discoverHostEndpoint({
      browser,
      excludeOrigins: new Set(['https://192.168.50.253:8443']),
      hostId: 'host-nas',
      retainDiscovery,
    });

    expect(endpoint).toEqual({ address: '192.168.50.108', port: 8443 });
    expect(retainDiscovery).not.toHaveBeenCalled();
  });

  test('ignores stale excluded origins, waits for a fresh mDNS announcement, and releases discovery', async () => {
    const browser = new MdnsHostBrowser({ now: () => 50_000 });
    browser.handlePacket(announcementOfNas({ address: '192.168.50.253', port: 8443 }));
    const release = vi.fn();
    const retainDiscovery = vi.fn(() => release);

    const pending = discoverHostEndpoint({
      browser,
      excludeOrigins: new Set(['https://192.168.50.253:8443']),
      hostId: 'host-nas',
      retainDiscovery,
      timeoutMs: 1500,
    });

    expect(retainDiscovery).toHaveBeenCalledTimes(1);
    expect(release).not.toHaveBeenCalled();

    browser.handlePacket(
      announcementOfNas({ address: '192.168.50.108', port: 8443 }),
      '192.168.50.108',
    );
    await expect(pending).resolves.toEqual({ address: '192.168.50.108', port: 8443 });
    expect(release).toHaveBeenCalledTimes(1);
  });

  test('returns null and releases discovery on timeout or abort', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    const browser = new MdnsHostBrowser({ now: () => 50_000 });
    const releaseOnTimeout = vi.fn();
    const timedOut = discoverHostEndpoint({
      browser,
      excludeOrigins: new Set(),
      hostId: 'host-nas',
      retainDiscovery: () => releaseOnTimeout,
      timeoutMs: 1500,
    });

    await vi.advanceTimersByTimeAsync(1500);
    await expect(timedOut).resolves.toBeNull();
    expect(releaseOnTimeout).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    const releaseOnAbort = vi.fn();
    const aborted = discoverHostEndpoint({
      browser,
      excludeOrigins: new Set(),
      hostId: 'host-nas',
      retainDiscovery: () => releaseOnAbort,
      signal: controller.signal,
      timeoutMs: 1500,
    });
    controller.abort();
    await expect(aborted).resolves.toBeNull();
    expect(releaseOnAbort).toHaveBeenCalledTimes(1);
  });
});
