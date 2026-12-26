import {
  decodeDnsResponse,
  encodePtrQuery,
  PRISM_MDNS_SERVICE_TYPE,
} from '#discovery/dns-sd-codec';
import { createMdnsSocket, MDNS_PORT, MdnsMulticast } from '#discovery/mdns-multicast';
import {
  applyDnsRecords,
  listActiveHosts,
  type MdnsRecordCache,
  normalizeDnsName,
  pruneExpiredRecords,
  sameHostList,
} from '#discovery/mdns-records';
import { debug, type DiscoveredHost, Listeners } from '@prism/shared';
import type { Socket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

const INITIAL_QUERY_DELAYS_MS = [0, 1000, 3000];
const MIN_QUERY_INTERVAL_MS = 1000;
const PERIODIC_QUERY_INTERVAL_MS = 30_000;
const EXPIRY_SWEEP_INTERVAL_MS = 5000;

const log = debug('main:hosts:mdns');

/** Options for customizing `MdnsHostBrowser` timing or service type (mainly for tests). */
export interface MdnsHostBrowserOptions {
  createSocket?: () => Socket;
  listIpv4Interfaces?: () => readonly string[];
  now?: () => number;
  serviceType?: string;
}

function listLocalIpv4Interfaces(): string[] {
  const addresses: string[] = [];
  for (const entries of Object.values(networkInterfaces())) {
    if (!entries) {
      continue;
    }
    for (const entry of entries) {
      if (!entry.internal && entry.family === 'IPv4') {
        addresses.push(entry.address);
      }
    }
  }
  return addresses;
}

/**
 * Discovers Prism Hosts announced on the local network via DNS-SD over multicast UDP (mDNS) on
 * every active IPv4 interface and notifies listeners as hosts appear, update, or disappear.
 */
export class MdnsHostBrowser {
  private readonly cache: MdnsRecordCache;
  private readonly createUdpSocket: () => Socket;
  private readonly listIpv4Interfaces: () => readonly string[];
  private readonly now: () => number;
  private readonly listeners = new Listeners<DiscoveredHost[]>();
  private multicast: MdnsMulticast | null = null;
  private running = false;
  private listening = false;
  private lastQueryAtMs: number | null = null;
  private queryTimers: ReturnType<typeof setTimeout>[] = [];
  private periodicQueryTimer: ReturnType<typeof setInterval> | null = null;
  private expiryTimer: ReturnType<typeof setInterval> | null = null;
  private queryChain: Promise<void> = Promise.resolve();
  private lastEmitted: DiscoveredHost[] = [];

  constructor(options: MdnsHostBrowserOptions = {}) {
    const serviceType = options.serviceType ?? PRISM_MDNS_SERVICE_TYPE;
    this.cache = {
      addressesByHost: new Map(),
      normalizedServiceType: normalizeDnsName(serviceType),
      serviceType,
      services: new Map(),
    };
    this.createUdpSocket = options.createSocket ?? createMdnsSocket;
    this.listIpv4Interfaces = options.listIpv4Interfaces ?? listLocalIpv4Interfaces;
    this.now = options.now ?? (() => Date.now());
  }

  /** Subscribes to live discovery updates; returns the unsubscribe function. */
  onChange(listener: (hosts: DiscoveredHost[]) => void): () => void {
    return this.listeners.add(listener);
  }

  /** Returns the currently discovered Prism Hosts sorted by display name. */
  list(): DiscoveredHost[] {
    return listActiveHosts(this.cache, this.now());
  }

  /** Starts listening for mDNS advertisements and sends periodic PTR queries. */
  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;

    const socket = this.createUdpSocket();
    const multicast = new MdnsMulticast(socket, this.listIpv4Interfaces);
    this.multicast = multicast;

    socket.on('error', (error) => {
      log('mDNS socket error: %s', error.message);
    });

    socket.on('message', (message, remoteInfo) => {
      this.handlePacket(message, remoteInfo.address);
    });

    socket.on('listening', () => {
      if (this.multicast !== multicast) {
        return;
      }
      this.listening = true;
      try {
        multicast.joinActiveInterfaces();
        socket.setMulticastLoopback(true);
      } catch (error) {
        log('mDNS multicast setup skipped: %s', String(error));
      }
      this.scheduleQueries();
    });

    try {
      socket.bind(MDNS_PORT);
      socket.unref();
    } catch (error) {
      log('mDNS bind failed: %s', String(error));
      this.stop();
      return;
    }

    this.expiryTimer = setInterval(() => {
      this.pruneExpired();
    }, EXPIRY_SWEEP_INTERVAL_MS);
    this.expiryTimer.unref();
  }

  /** Stops mDNS listening and clears all timers without throwing. */
  stop(): void {
    if (!this.running && !this.multicast) {
      return;
    }
    this.running = false;
    this.listening = false;
    this.lastQueryAtMs = null;
    for (const timer of this.queryTimers) {
      clearTimeout(timer);
    }
    this.queryTimers = [];
    if (this.periodicQueryTimer) {
      clearInterval(this.periodicQueryTimer);
      this.periodicQueryTimer = null;
    }
    if (this.expiryTimer) {
      clearInterval(this.expiryTimer);
      this.expiryTimer = null;
    }
    const { multicast } = this;
    this.multicast = null;
    if (multicast) {
      try {
        multicast.socket.close();
      } catch {
        // Socket may already be closed after an error.
      }
    }
  }

  /**
   * Sends an immediate PTR query if the browser is already listening, throttled to RFC 6762's
   * 1-second minimum interval so concurrent reconnect attempts never spam the LAN.
   */
  query(): void {
    if (!this.running || !this.listening) {
      return;
    }
    const now = this.now();
    if (this.lastQueryAtMs !== null && now - this.lastQueryAtMs < MIN_QUERY_INTERVAL_MS) {
      return;
    }
    this.sendQuery();
  }

  /** Processes one incoming DNS-SD packet; exposed directly for deterministic unit tests. */
  handlePacket(packet: Buffer, remoteAddress: string | null = null): void {
    const records = decodeDnsResponse(packet);
    if (records && applyDnsRecords(this.cache, records, this.now(), remoteAddress)) {
      this.emitIfChanged();
    }
  }

  /** Drops any expired records and notifies listeners if the discovered list changed. */
  pruneExpired(): void {
    if (pruneExpiredRecords(this.cache, this.now())) {
      this.emitIfChanged();
    }
  }

  private scheduleQueries(): void {
    for (const delayMs of INITIAL_QUERY_DELAYS_MS) {
      const timer = setTimeout(() => {
        this.sendQuery();
      }, delayMs);
      timer.unref();
      this.queryTimers.push(timer);
    }
    this.periodicQueryTimer = setInterval(() => {
      this.sendQuery();
    }, PERIODIC_QUERY_INTERVAL_MS);
    this.periodicQueryTimer.unref();
  }

  private sendQuery(): void {
    const { multicast } = this;
    if (!this.running || !multicast) {
      return;
    }
    this.lastQueryAtMs = this.now();
    const query = encodePtrQuery(this.cache.serviceType);
    this.queryChain = this.queryChain
      .then(async () => {
        if (!this.running || this.multicast !== multicast) {
          return;
        }
        await multicast.sendOnEveryInterface(() => query);
      })
      .catch((error: unknown) => {
        log('mDNS query failed: %s', String(error));
      });
  }

  private emitIfChanged(): void {
    const current = this.list();
    if (!sameHostList(this.lastEmitted, current)) {
      this.lastEmitted = current;
      this.listeners.tell(current);
    }
  }
}
