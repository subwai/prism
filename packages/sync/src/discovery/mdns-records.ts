import type { DnsRecord } from '#discovery/dns-sd-codec';
import type { DiscoveredHost } from '@prism/shared';

const DEFAULT_TTL_SECONDS = 120;

interface ServiceEntry {
  apiVersion: number | null;
  displayName: string;
  expiresAtMs: number;
  fingerprint: string | null;
  hostId: string;
  lastSeenMs: number;
  port: number | null;
  remoteAddress: string | null;
  serviceName: string;
  targetHost: string | null;
}

interface AddressRecord {
  address: string;
  expiresAtMs: number;
}

/** Mutable cache of DNS-SD service and address records heard on the local network. */
export interface MdnsRecordCache {
  addressesByHost: Map<string, AddressRecord>;
  normalizedServiceType: string;
  serviceType: string;
  services: Map<string, ServiceEntry>;
}

export function normalizeDnsName(name: string): string {
  return name.replace(/\.+$/u, '').toLowerCase();
}

function instanceLabelOf(serviceName: string, serviceType: string): string {
  const suffix = `.${serviceType}`;
  if (serviceName.toLowerCase().endsWith(suffix.toLowerCase())) {
    return serviceName.slice(0, -suffix.length);
  }
  return serviceName.split('.')[0] ?? serviceName;
}

function parseOptionalInt(value: string | undefined): number | null {
  if (!value || !/^\d+$/u.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function isPrismServiceName(cache: MdnsRecordCache, normalizedName: string): boolean {
  return normalizedName.endsWith(`.${cache.normalizedServiceType}`);
}

function touchService(
  cache: MdnsRecordCache,
  options: {
    key: string;
    nowMs: number;
    rawName: string;
    remoteAddress: string | null;
    ttl: number;
  },
): ServiceEntry {
  const existing = cache.services.get(options.key);
  const expiresAtMs = options.nowMs + (options.ttl || DEFAULT_TTL_SECONDS) * 1000;
  if (existing) {
    existing.lastSeenMs = options.nowMs;
    existing.expiresAtMs = expiresAtMs;
    if (options.remoteAddress) {
      existing.remoteAddress = options.remoteAddress;
    }
    return existing;
  }
  const label = instanceLabelOf(options.rawName, cache.serviceType);
  const created: ServiceEntry = {
    apiVersion: null,
    displayName: label,
    expiresAtMs,
    fingerprint: null,
    hostId: label,
    lastSeenMs: options.nowMs,
    port: null,
    remoteAddress: options.remoteAddress,
    serviceName: options.rawName,
    targetHost: null,
  };
  cache.services.set(options.key, created);
  return created;
}

function applyAddressRecord(
  cache: MdnsRecordCache,
  record: Extract<DnsRecord, { kind: 'a' | 'aaaa' }>,
  nowMs: number,
  remoteAddress: string | null,
): boolean {
  const hostKey = normalizeDnsName(record.name);
  if (record.ttl === 0) {
    return cache.addressesByHost.delete(hostKey);
  }
  const current = cache.addressesByHost.get(hostKey);
  // Prefer IPv4 when both A and AAAA exist for the same hostname.
  const keepExistingIpv4 =
    record.kind === 'aaaa' &&
    current !== undefined &&
    current.expiresAtMs > nowMs &&
    !current.address.includes(':');
  // When a multi-homed host advertises several addresses (such as a virtual WSL/Docker adapter
  // alongside its LAN IP), keep the address that actually sent the mDNS packet on this LAN.
  const keepSenderAddress =
    remoteAddress !== null &&
    record.address !== remoteAddress &&
    current !== undefined &&
    current.expiresAtMs > nowMs &&
    current.address === remoteAddress;
  if (keepExistingIpv4 || keepSenderAddress) {
    return false;
  }
  cache.addressesByHost.set(hostKey, {
    address: record.address,
    expiresAtMs: nowMs + record.ttl * 1000,
  });
  return true;
}

function applyServiceRecord(
  cache: MdnsRecordCache,
  record: Exclude<DnsRecord, { kind: 'a' | 'aaaa' }>,
  nowMs: number,
  remoteAddress: string | null,
): boolean {
  const isPtr = record.kind === 'ptr';
  const rawName = isPtr ? record.target : record.name;
  const key = normalizeDnsName(rawName);
  const matchesService = isPtr
    ? normalizeDnsName(record.name) === cache.normalizedServiceType
    : isPrismServiceName(cache, key);
  if (!matchesService) {
    return false;
  }
  if (record.ttl === 0) {
    return cache.services.delete(key);
  }

  const entry = touchService(cache, { key, nowMs, rawName, remoteAddress, ttl: record.ttl });
  switch (record.kind) {
    case 'srv': {
      entry.port = record.port;
      entry.targetHost = normalizeDnsName(record.target);
      break;
    }
    case 'txt': {
      const hostId = record.entries.hostId ?? record.entries.id;
      if (hostId && hostId.length > 0) {
        entry.hostId = hostId;
      }
      const displayName = record.entries.name;
      if (displayName && displayName.length > 0) {
        entry.displayName = displayName;
      }
      entry.fingerprint = record.entries.fp ?? entry.fingerprint;
      entry.apiVersion =
        parseOptionalInt(record.entries.apiVersion ?? record.entries.v) ?? entry.apiVersion;
      break;
    }
    case 'ptr': {
      break;
    }
    // No default
  }
  return true;
}

/** Applies decoded mDNS records to `cache` and reports whether anything changed. */
export function applyDnsRecords(
  cache: MdnsRecordCache,
  records: readonly DnsRecord[],
  nowMs: number,
  remoteAddress: string | null,
): boolean {
  let changed = false;
  for (const record of records) {
    if (record.kind === 'a' || record.kind === 'aaaa') {
      changed = applyAddressRecord(cache, record, nowMs, remoteAddress) || changed;
    }
  }
  for (const record of records) {
    if (record.kind !== 'a' && record.kind !== 'aaaa') {
      changed = applyServiceRecord(cache, record, nowMs, remoteAddress) || changed;
    }
  }
  return changed;
}

/** Drops expired service and address records from `cache`; returns whether any service expired. */
export function pruneExpiredRecords(cache: MdnsRecordCache, nowMs: number): boolean {
  let removed = false;
  for (const [key, service] of cache.services) {
    if (service.expiresAtMs <= nowMs) {
      cache.services.delete(key);
      removed = true;
    }
  }
  for (const [key, addr] of cache.addressesByHost) {
    if (addr.expiresAtMs <= nowMs) {
      cache.addressesByHost.delete(key);
    }
  }
  return removed;
}

/** Builds the sorted list of currently active discovered hosts from `cache`. */
export function listActiveHosts(cache: MdnsRecordCache, nowMs: number): DiscoveredHost[] {
  const byHostId = new Map<string, DiscoveredHost>();
  for (const service of cache.services.values()) {
    if (service.expiresAtMs <= nowMs || service.port === null) {
      continue;
    }
    const cachedAddress = service.targetHost ? cache.addressesByHost.get(service.targetHost) : null;
    const address =
      cachedAddress && cachedAddress.expiresAtMs > nowMs
        ? cachedAddress.address
        : (service.remoteAddress ?? service.targetHost);
    if (!address) {
      continue;
    }
    const existing = byHostId.get(service.hostId);
    if (!existing || service.lastSeenMs >= existing.lastSeenMs) {
      byHostId.set(service.hostId, {
        address,
        apiVersion: service.apiVersion,
        displayName: service.displayName,
        fingerprint: service.fingerprint,
        hostId: service.hostId,
        lastSeenMs: service.lastSeenMs,
        paired: false,
        port: service.port,
      });
    }
  }
  return [...byHostId.values()].toSorted(
    (first, second) =>
      first.displayName.localeCompare(second.displayName) ||
      first.hostId.localeCompare(second.hostId),
  );
}

/** Compares two discovered-host lists ignoring `lastSeenMs` refreshes. */
export function sameHostList(
  left: readonly DiscoveredHost[],
  right: readonly DiscoveredHost[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    const first = left[index];
    const second = right[index];
    if (
      !first ||
      !second ||
      first.hostId !== second.hostId ||
      first.displayName !== second.displayName ||
      first.address !== second.address ||
      first.fingerprint !== second.fingerprint ||
      first.port !== second.port ||
      first.apiVersion !== second.apiVersion ||
      first.paired !== second.paired
    ) {
      return false;
    }
  }
  return true;
}
