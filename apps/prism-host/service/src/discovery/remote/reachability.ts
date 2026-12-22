/** Automatic router port-forwarding protocol used to reach the host from outside the home LAN. */
export type PortMappingProtocol = 'pcp' | 'nat-pmp' | 'upnp';

/** Current remote-access state reported by the host's port mapper. */
export type RemoteReachability =
  | { kind: 'disabled' }
  | { kind: 'awaiting-owner' }
  | {
      externalAddress: string;
      externalPort: number;
      ipv6Address: string | null;
      kind: 'mapped';
      leaseExpiresAtMs: number | null;
      protocol: PortMappingProtocol;
    }
  | {
      externalAddress: string;
      externalPort: number;
      ipv4Status: 'cgnat' | 'private' | 'unavailable';
      kind: 'ipv6-direct';
    }
  | { kind: 'cgnat'; reason: 'cgnat' | 'private-wan'; reportedAddress: string }
  | { kind: 'unavailable'; reason: string };

/** Lifecycle interface for automatic router port forwarding and external address discovery. */
export interface HostPortMapper {
  readonly publicAddress: string | null;
  readonly reachability: RemoteReachability;
  /** Synchronizes remote port mapping with whether the host currently has at least one active owner. */
  syncOwnerState: (hasOwner: boolean) => Promise<void>;
  /** Cancels renewals and removes any active router port mapping cleanly. */
  stop: () => Promise<void>;
}
