import type { LoadedHostIdentity } from '#auth/identity';
import { isPairingWindowOpen, type PairingState } from '#auth/pairing-window';
import { DEFAULT_HOST_BIND } from '#config';
import {
  buildLocalHostname,
  buildServiceInstanceLabel,
  collectLocalNetworkAddresses,
  type MdnsServiceRecord,
} from '#discovery/dns-packet';
import { authorizeHostRequest, handleHostRequest, type HostRouteContext } from '#server/routes';
import { Http2SyncServer } from '@prism/sync';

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
