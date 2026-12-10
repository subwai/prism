import type { LoadedHostIdentity } from '#auth/identity';
import { isPairingWindowOpen, type PairingState } from '#auth/pairing-window';
import { DEFAULT_HOST_BIND } from '#config';
import {
  buildLocalHostname,
  buildServiceInstanceLabel,
  collectLocalNetworkAddresses,
  type MdnsServiceRecord,
} from '#discovery/dns-packet';
import type { HostAdvertiser } from '#discovery/mdns-advertiser';
import type { HostPortMapper } from '#discovery/remote/port-mapper';
import { authorizeHostRequest, handleHostRequest, type HostRouteContext } from '#server/routes';
import { type DeviceRole, Http2SyncServer } from '@prism/sync';

export interface PrismHostOptions {
  /** Optional custom advertiser (for tests); ignored when `announce` is `false`. */
  advertiser?: HostAdvertiser;
  /** Optional sandbox roots for the folder browser endpoint (Docker or tests). */
  allowedBrowseRoots?: readonly string[];
  /** Whether to announce on the local network via mDNS. Defaults to `true`. */
  announce?: boolean;
  /** Private SSD directory holding `host.db`. */
  dataDir: string;
  /** Bind address for the HTTP/2 mTLS server. Defaults to `'::'` (falling back to `'0.0.0.0'`). */
  host?: string;
  name?: string;
  nowMs?: () => number;
  onSetupCode?: (info: { code: string; expiresAtMs: number; role: DeviceRole }) => void;
  /** TCP port (`0` chooses an ephemeral port). Defaults to `8443`. */
  port?: number;
  /** Optional custom port mapper (for tests); ignored when `remoteAccess` is `false`. */
  portMapper?: HostPortMapper;
  prismVersion?: string;
  /** Whether to map a router port once an owner pairs. Defaults to `false` (CLI enables it). */
  remoteAccess?: boolean;
  setupWindowTtlMs?: number;
}

/** Formats a bound bind address and port as an `https://` origin string. */
export function formatHostServerOrigin(host: string, port: number): string {
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return `https://${formattedHost}:${port}`;
}

function isIpv6UnavailableError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const { code } = error as { code?: unknown };
  return code === 'EAFNOSUPPORT' || code === 'EADDRNOTAVAIL';
}

/**
 * Starts the HTTP/2 mTLS server on `bindHost`, falling back from default dual-stack `'::'` to
 * `'0.0.0.0'` on IPv4-only kernels or containers.
 */
export async function listenHostHttp2Server(options: {
  bindHost: string;
  identity: LoadedHostIdentity;
  port: number;
  routeContext: HostRouteContext;
}): Promise<Http2SyncServer> {
  const baseOptions = {
    authorize: (info: { method: string; path: string; peerFingerprint: string | null }) =>
      authorizeHostRequest(options.routeContext, info),
    handler: (
      request: Parameters<typeof handleHostRequest>[1],
      response: Parameters<typeof handleHostRequest>[2],
    ) => handleHostRequest(options.routeContext, request, response),
    identity: {
      certificatePem: options.identity.certificatePem,
      privateKeyPem: options.identity.privateKeyPem,
    },
    port: options.port,
  };

  try {
    return await Http2SyncServer.listen({ ...baseOptions, host: options.bindHost });
  } catch (error) {
    if (options.bindHost === DEFAULT_HOST_BIND && isIpv6UnavailableError(error)) {
      return await Http2SyncServer.listen({ ...baseOptions, host: '0.0.0.0' });
    }
    throw error;
  }
}

/** Builds the mDNS DNS-SD service record advertised on the home network. */
export function buildHostServiceRecord(
  identity: LoadedHostIdentity,
  port: number,
  pairingState: PairingState,
  nowMs: number,
): MdnsServiceRecord {
  const { ipv4Addresses, ipv6Addresses } = collectLocalNetworkAddresses();
  return {
    hostId: identity.hostId,
    hostName: identity.name,
    hostnameLocal: buildLocalHostname(identity.name, identity.hostId),
    instanceName: buildServiceInstanceLabel(identity.name, identity.hostId),
    ipv4Addresses,
    ipv6Addresses,
    pairingOpen: isPairingWindowOpen(pairingState, nowMs),
    port,
    role: identity.role,
    spkiFingerprint: identity.spkiFingerprint,
  };
}
