import type { HostStore } from '#hosts/store';
import type { DiscoveredHost, SavedHost } from '@prism/shared';

/** Saves where each paired host is now on the local network, for those whose address changed. */
export async function saveDiscoveredAddresses(
  store: HostStore,
  saved: readonly SavedHost[],
  discovered: readonly DiscoveredHost[],
): Promise<void> {
  const savedById = new Map(saved.map((host) => [host.hostId, host]));
  for (const host of discovered) {
    const existing = savedById.get(host.hostId);
    if (existing && (existing.addresses.local !== host.address || existing.port !== host.port)) {
      await store.updateHostAddresses(host.hostId, { local: host.address, port: host.port });
    }
  }
}
