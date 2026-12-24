import { formatHostEndpoint } from '#data/hosts/host-formatting';
import { Badge, Button, Spinner } from '@prism/design-system';
import {
  DEVICE_ROLE_LABELS,
  type DiscoveredHost,
  formatAddressWithPort,
  type SavedHost,
} from '@prism/shared';
import { HardDrive, Server, Wifi } from 'lucide-react';

function savedHostSubtitle(host: SavedHost): string {
  if (host.libraryId) {
    return `${host.libraryName ?? 'Library'} · ${formatHostEndpoint(host)}`;
  }
  return host.role === 'owner'
    ? 'Choose a library folder to get started'
    : 'Waiting for owner to choose a library folder';
}

/** The hosts this computer is paired with, each a button that opens its library. */
export function SavedHostList({
  hosts,
  opening,
  onOpen,
}: {
  hosts: SavedHost[];
  /** Whether a library is being opened, which no other one can be until it is done. */
  opening: boolean;
  onOpen: (host: SavedHost) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-label-secondary text-xs font-medium">Saved hosts</h3>
      <ul className="border-separator divide-separator rounded-card divide-y border">
        {hosts.map((host) => (
          <li key={host.hostId} className="flex items-center">
            <button
              type="button"
              disabled={opening}
              onClick={() => onOpen(host)}
              className="hover:bg-fill flex min-w-0 flex-1 items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors"
            >
              {host.libraryId ? (
                <Server size={15} className="text-label-secondary shrink-0" aria-hidden />
              ) : (
                <HardDrive size={15} className="text-accent shrink-0" aria-hidden />
              )}
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate font-medium">{host.displayName}</span>
                  <Badge>{DEVICE_ROLE_LABELS[host.role]}</Badge>
                </span>
                <span className="text-label-secondary block truncate text-xs">
                  {savedHostSubtitle(host)}
                </span>
              </span>
              {opening && <Spinner />}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The hosts heard on the network that this computer isn't paired with yet. */
export function NearbyHostList({
  hosts,
  onPair,
}: {
  hosts: DiscoveredHost[];
  onPair: (host: DiscoveredHost) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-label-secondary text-xs font-medium">Found on your network</h3>
      <ul className="border-separator divide-separator rounded-card divide-y border">
        {hosts.map((host) => (
          <li key={host.hostId} className="flex items-center gap-2.5 px-3.5 py-2.5">
            <Wifi size={15} className="text-label-secondary shrink-0" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{host.displayName}</div>
              <div className="text-label-secondary truncate text-xs">
                {formatAddressWithPort(host.address, host.port)}
              </div>
            </div>
            <Button onClick={() => onPair(host)}>Pair…</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
