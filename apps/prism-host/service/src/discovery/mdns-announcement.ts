import type { HostRole } from '@prism/shared';
import {
  type DnsRecord,
  encodeDnsResponse,
  HOST_API_VERSION,
  PRISM_MDNS_SERVICE_TYPE,
  truncateDnsLabel,
} from '@prism/sync';

/** The name a device asks about to list every kind of service on the network. */
const ALL_SERVICES_NAME = '_services._dns-sd._udp.local';

const PTR_TTL_SECONDS = 4500;
const UNIQUE_RECORD_TTL_SECONDS = 120;

/** Service metadata advertised by a running Prism Host over mDNS (DNS-SD). */
export interface MdnsServiceRecord {
  hostId: string;
  hostName: string;
  /** Target `.local` DNS hostname, for example `living-room-nas.local`. */
  hostnameLocal: string;
  /** Service instance label preceding `._prism._tcp.local`. */
  instanceName: string;
  ipv4Addresses: readonly string[];
  ipv6Addresses: readonly string[];
  pairingOpen: boolean;
  port: number;
  role: HostRole;
  spkiFingerprint: string;
}

/** Sanitizes a host display name into a valid single-label `<name>.local` mDNS hostname. */
export function buildLocalHostname(rawHostName: string, fallbackId: string): string {
  const cleaned = rawHostName
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '')
    .slice(0, 48);
  const label = cleaned.length > 0 ? cleaned : `prism-${fallbackId.slice(0, 8).toLowerCase()}`;
  return `${label}.local`;
}

/** Builds a DNS-SD instance label safe for a single DNS label (<= 63 UTF-8 bytes, no dots). */
export function buildServiceInstanceLabel(hostName: string, hostId: string): string {
  const trimmed = hostName.trim().replaceAll('.', ' ');
  return truncateDnsLabel(trimmed.length > 0 ? trimmed : `Prism Host ${hostId.slice(0, 6)}`);
}

/** Returns the full DNS-SD service instance name (`<instance>._prism._tcp.local`). */
function fullServiceInstanceName(service: MdnsServiceRecord): string {
  return `${service.instanceName}.${PRISM_MDNS_SERVICE_TYPE}`;
}

/** Lists what the host says about itself, for a device to show before it pairs. */
function describeHost(service: MdnsServiceRecord): Record<string, string> {
  return Object.fromEntries([
    ['v', String(HOST_API_VERSION)],
    ['id', service.hostId],
    ['name', service.hostName],
    ['fp', service.spkiFingerprint],
    ['role', service.role],
    ['pairing', service.pairingOpen ? '1' : '0'],
  ]);
}

/**
 * Builds the packet that announces a host on the local network, or, when `goodbye` is true, the
 * one that says it is leaving: the same records with no time left to keep them.
 */
export function buildMdnsAnnouncementPacket(
  service: MdnsServiceRecord,
  options: { goodbye?: boolean } = {},
): Buffer {
  const sharedTtl = options.goodbye ? 0 : PTR_TTL_SECONDS;
  const ttl = options.goodbye ? 0 : UNIQUE_RECORD_TTL_SECONDS;
  const instance = fullServiceInstanceName(service);
  const hostname = service.hostnameLocal;

  const records: DnsRecord[] = [
    { kind: 'ptr', name: ALL_SERVICES_NAME, target: PRISM_MDNS_SERVICE_TYPE, ttl: sharedTtl },
    { kind: 'ptr', name: PRISM_MDNS_SERVICE_TYPE, target: instance, ttl: sharedTtl },
    { kind: 'srv', name: instance, port: service.port, target: hostname, ttl },
    { entries: describeHost(service), kind: 'txt', name: instance, ttl },
  ];
  for (const address of service.ipv4Addresses) {
    records.push({ address, kind: 'a', name: hostname, ttl });
  }
  for (const address of service.ipv6Addresses) {
    records.push({ address, kind: 'aaaa', name: hostname, ttl });
  }
  return encodeDnsResponse(records);
}

/** Whether any of the names an mDNS query asks about is this host's or its service's. */
export function isQueryAboutHost(
  queriedNames: readonly string[],
  service: MdnsServiceRecord,
): boolean {
  const answeredNames = new Set([
    ALL_SERVICES_NAME,
    PRISM_MDNS_SERVICE_TYPE,
    fullServiceInstanceName(service).toLowerCase(),
    service.hostnameLocal.toLowerCase(),
  ]);
  return queriedNames.some((name) => answeredNames.has(name.toLowerCase()));
}
