import { decodeDnsPacket, encodePtrQuery, PRISM_MDNS_SERVICE_TYPE } from '#hosts/dns-sd-codec';
import {
  applyDnsRecords,
  listActiveHosts,
  type MdnsRecordCache,
  normalizeDnsName,
  pruneExpiredRecords,
  sameHostList,
} from '#hosts/mdns-records';
import { debug, type DiscoveredHost, Listeners } from '@prism/shared';
import { createSocket, type Socket } from 'node:dgram';

const MDNS_MULTICAST_ADDRESS = '224.0.0.251';
const MDNS_PORT = 5353;
const INITIAL_QUERY_DELAYS_MS = [0, 1000, 3000];
const PERIODIC_QUERY_INTERVAL_MS = 30_000;
const EXPIRY_SWEEP_INTERVAL_MS = 5000;

const log = debug('main:hosts:mdns');

/** Options for customizing `MdnsHostBrowser` timing or service type (mainly for tests). */
export interface MdnsHostBrowserOptions {
  now?: () => number;
  serviceType?: string;
}

/**
 * Discovers Prism Hosts announced on the local network via DNS-SD over multicast UDP (mDNS) and
 * notifies listeners as hosts appear, update, or disappear.
 */
export class MdnsHostBrowser {
  private readonly cache: MdnsRecordCache;
  private readonly now: () => number;
  private readonly listeners = new Listeners<DiscoveredHost[]>();
  private socket: Socket | null = null;
  private running = false;
  private queryTimers: ReturnType<typeof setTimeout>[] = [];
  private periodicQueryTimer: ReturnType<typeof setInterval> | null = null;
  private expiryTimer: ReturnType<typeof setInterval> | null = null;
  private lastEmitted: DiscoveredHost[] = [];

  constructor(options: MdnsHostBrowserOptions = {}) {
    const serviceType = options.serviceType ?? PRISM_MDNS_SERVICE_TYPE;
    this.cache = {
      addressesByHost: new Map(),
      normalizedServiceType: normalizeDnsName(serviceType),
      serviceType,
      services: new Map(),
    };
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

    const socket = createSocket({ reuseAddr: true, type: 'udp4' });
    this.socket = socket;

    socket.on('error', (error) => {
      log('mDNS socket error: %s', error.message);
    });

    socket.on('message', (message, remoteInfo) => {
      this.handlePacket(message, remoteInfo.address);
    });

    socket.on('listening', () => {
      if (this.socket !== socket) {
        return;
      }
      try {
        socket.addMembership(MDNS_MULTICAST_ADDRESS);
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
    if (!this.running && !this.socket) {
      return;
    }
    this.running = false;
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
    const { socket } = this;
    this.socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // Socket may already be closed after an error.
      }
    }
  }

  /** Processes one incoming DNS-SD packet; exposed directly for deterministic unit tests. */
  handlePacket(packet: Buffer, remoteAddress: string | null = null): void {
    const decoded = decodeDnsPacket(packet);
    if (!decoded || !decoded.isResponse) {
      return;
    }
    if (applyDnsRecords(this.cache, decoded.records, this.now(), remoteAddress)) {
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
    if (!this.running || !this.socket) {
      return;
    }
    const query = encodePtrQuery(this.cache.serviceType);
    this.socket.send(query, MDNS_PORT, MDNS_MULTICAST_ADDRESS, (error) => {
      if (error) {
        log('mDNS query failed: %s', error.message);
      }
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
