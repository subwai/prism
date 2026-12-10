import {
  DNS_TYPE,
  type DnsQuestion,
  encodeDnsName,
  encodeIpv4Rdata,
  encodeIpv6Rdata,
  encodeResourceRecord,
  encodeSrvRdata,
  encodeTxtRdata,
  MAX_DNS_LABEL_BYTES,
  MAX_TXT_ENTRY_BYTES,
  truncateUtf8,
} from '#discovery/dns-wire';
import { HOST_API_VERSION, type HostRole } from '@prism/sync';
import { networkInterfaces } from 'node:os';

/** Standard IPv4 multicast address and UDP port for mDNS (RFC 6762 / Bonjour). */
export const MDNS_MULTICAST_ADDRESS = '224.0.0.251';
export const MDNS_PORT = 5353;

/** DNS-SD service type announced by Prism Host on the local network. */
export const PRISM_MDNS_SERVICE_TYPE = '_prism._tcp.local';
/** Standard DNS-SD meta-query name for enumerating all local services. */
export const DNS_SD_ENUMERATION_NAME = '_services._dns-sd._udp.local';

/** Authoritative DNS response header flags (QR=1, AA=1). */
const DNS_RESPONSE_AUTHORITATIVE_FLAGS = 0x84_00;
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
  const base = trimmed.length > 0 ? trimmed : `Prism Host ${hostId.slice(0, 6)}`;
  return truncateUtf8(base, MAX_DNS_LABEL_BYTES);
}

/** Returns the full DNS-SD service instance name (`<instance>._prism._tcp.local`). */
function fullServiceInstanceName(service: Pick<MdnsServiceRecord, 'instanceName'>): string {
  return `${service.instanceName}.${PRISM_MDNS_SERVICE_TYPE}`;
}

/** Builds RFC 6763 `key=value` TXT record entries describing a Prism Host. */
export function formatMdnsTxtEntries(service: MdnsServiceRecord): string[] {
  const entries = [
    `v=${HOST_API_VERSION}`,
    `id=${service.hostId}`,
    `name=${service.hostName}`,
    `fp=${service.spkiFingerprint}`,
    `role=${service.role}`,
    `pairing=${service.pairingOpen ? '1' : '0'}`,
  ];
  return entries.map((entry) => truncateUtf8(entry, MAX_TXT_ENTRY_BYTES));
}

/**
 * Serializes a complete RFC 6762 / 6763 mDNS announcement (or TTL=0 goodbye packet when
 * `goodbye` is true) advertising `_prism._tcp.local`, SRV, TXT, and A/AAAA records.
 */
export function buildMdnsAnnouncementPacket(
  service: MdnsServiceRecord,
  options: { goodbye?: boolean } = {},
): Buffer {
  const isGoodbye = options.goodbye === true;
  const ptrTtl = isGoodbye ? 0 : PTR_TTL_SECONDS;
  const uniqueTtl = isGoodbye ? 0 : UNIQUE_RECORD_TTL_SECONDS;
  const instanceFqdn = fullServiceInstanceName(service);

  const answers: Buffer[] = [
    encodeResourceRecord({
      cacheFlush: false,
      name: DNS_SD_ENUMERATION_NAME,
      rdata: encodeDnsName(PRISM_MDNS_SERVICE_TYPE),
      ttl: ptrTtl,
      type: DNS_TYPE.PTR,
    }),
    encodeResourceRecord({
      cacheFlush: false,
      name: PRISM_MDNS_SERVICE_TYPE,
      rdata: encodeDnsName(instanceFqdn),
      ttl: ptrTtl,
      type: DNS_TYPE.PTR,
    }),
    encodeResourceRecord({
      cacheFlush: true,
      name: instanceFqdn,
      rdata: encodeSrvRdata(service.port, service.hostnameLocal),
      ttl: uniqueTtl,
      type: DNS_TYPE.SRV,
    }),
    encodeResourceRecord({
      cacheFlush: true,
      name: instanceFqdn,
      rdata: encodeTxtRdata(formatMdnsTxtEntries(service)),
      ttl: uniqueTtl,
      type: DNS_TYPE.TXT,
    }),
  ];

  for (const ipv4 of service.ipv4Addresses) {
    const rdata = encodeIpv4Rdata(ipv4);
    if (rdata) {
      answers.push(
        encodeResourceRecord({
          cacheFlush: true,
          name: service.hostnameLocal,
          rdata,
          ttl: uniqueTtl,
          type: DNS_TYPE.IPV4,
        }),
      );
    }
  }

  for (const ipv6 of service.ipv6Addresses) {
    const rdata = encodeIpv6Rdata(ipv6);
    if (rdata) {
      answers.push(
        encodeResourceRecord({
          cacheFlush: true,
          name: service.hostnameLocal,
          rdata,
          ttl: uniqueTtl,
          type: DNS_TYPE.AAAA,
        }),
      );
    }
  }

  // mDNS response header: ID=0, flags=QR|AA, QDCOUNT=0, ANCOUNT=answers.length, NS=0, AR=0.
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0);
  header.writeUInt16BE(DNS_RESPONSE_AUTHORITATIVE_FLAGS, 2);
  header.writeUInt16BE(0, 4);
  header.writeUInt16BE(answers.length, 6);
  header.writeUInt16BE(0, 8);
  header.writeUInt16BE(0, 10);

  return Buffer.concat([header, ...answers]);
}

/** Returns true when an incoming mDNS query asks about this Prism Host service or hostname. */
export function shouldRespondToMdnsQuery(
  questions: readonly DnsQuestion[],
  service: MdnsServiceRecord,
): boolean {
  const instanceName = fullServiceInstanceName(service).toLowerCase();
  const hostName = service.hostnameLocal.toLowerCase();

  for (const question of questions) {
    const name = question.name.toLowerCase();
    if (
      name === DNS_SD_ENUMERATION_NAME ||
      name === PRISM_MDNS_SERVICE_TYPE ||
      name === instanceName ||
      name === hostName
    ) {
      return true;
    }
  }
  return false;
}

/** Collects non-internal IPv4 and IPv6 addresses from the machine's active network interfaces. */
export function collectLocalNetworkAddresses(): {
  ipv4Addresses: string[];
  ipv6Addresses: string[];
} {
  const ipv4Addresses: string[] = [];
  const ipv6Addresses: string[] = [];
  const interfaces = networkInterfaces();

  for (const entries of Object.values(interfaces)) {
    if (!entries) {
      continue;
    }
    for (const entry of entries) {
      if (entry.internal) {
        continue;
      }
      if (entry.family === 'IPv4') {
        ipv4Addresses.push(entry.address);
      } else if (entry.family === 'IPv6') {
        ipv6Addresses.push(entry.address);
      }
    }
  }

  return { ipv4Addresses, ipv6Addresses };
}
