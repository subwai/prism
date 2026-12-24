import {
  decodeDnsPacket,
  encodePtrQuery,
  PRISM_MDNS_SERVICE_TYPE,
} from '#hosts/discovery/dns-sd-codec';
import {
  applyDnsRecords,
  listActiveHosts,
  type MdnsRecordCache,
  normalizeDnsName,
  pruneExpiredRecords,
  sameHostList,
} from '#hosts/discovery/mdns-records';
import { debug, type DiscoveredHost, Listeners } from '@prism/shared';
import { createSocket, type Socket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

const MDNS_MULTICAST_ADDRESS = '224.0.0.251';
const MDNS_PORT = 5353;
const INITIAL_QUERY_DELAYS_MS = [0, 1000, 3000];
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
  private readonly joinedInterfaces = new Set<string>();
  private socket: Socket | null = null;
  private running = false;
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
    this.createUdpSocket =
      options.createSocket ?? (() => createSocket({ reuseAddr: true, type: 'udp4' }));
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
        this.joinActiveInterfaces(socket);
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
    this.joinedInterfaces.clear();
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

  private joinActiveInterfaces(socket: Socket): string[] {
    const interfaces = [...new Set(this.listIpv4Interfaces())];
    const active = new Set(interfaces);
    for (const previous of this.joinedInterfaces) {
      if (!active.has(previous)) {
        this.joinedInterfaces.delete(previous);
      }
    }
    for (const address of interfaces) {
      if (this.joinedInterfaces.has(address)) {
        continue;
      }
      try {
        socket.addMembership(MDNS_MULTICAST_ADDRESS, address);
        this.joinedInterfaces.add(address);
      } catch (error) {
        log('mDNS membership skipped on %s: %s', address, String(error));
      }
    }
    if (this.joinedInterfaces.size === 0) {
      socket.addMembership(MDNS_MULTICAST_ADDRESS);
    }
    return interfaces;
  }

  private sendQuery(): void {
    const { socket } = this;
    if (!this.running || !socket) {
      return;
    }
    const query = encodePtrQuery(this.cache.serviceType);
    this.queryChain = this.queryChain
      .then(async () => {
        if (!this.running || this.socket !== socket) {
          return;
        }
        await this.sendQueryOnAllInterfaces(socket, query);
      })
      .catch((error: unknown) => {
        log('mDNS query failed: %s', String(error));
      });
  }

  private async sendQueryOnAllInterfaces(socket: Socket, query: Buffer): Promise<void> {
    const interfaces = this.joinActiveInterfaces(socket);
    if (interfaces.length === 0) {
      await sendQueryPacket(socket, query);
      return;
    }
    for (const address of interfaces) {
      try {
        socket.setMulticastInterface(address);
      } catch (error) {
        log('mDNS multicast interface %s unavailable: %s', address, String(error));
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- `setMulticastInterface` is per-socket state
      await sendQueryPacket(socket, query);
    }
  }

  private emitIfChanged(): void {
    const current = this.list();
    if (!sameHostList(this.lastEmitted, current)) {
      this.lastEmitted = current;
      this.listeners.tell(current);
    }
  }
}

function sendQueryPacket(socket: Socket, query: Buffer): Promise<void> {
  return new Promise<void>((resolve) => {
    socket.send(query, MDNS_PORT, MDNS_MULTICAST_ADDRESS, (error) => {
      if (error) {
        log('mDNS query failed: %s', error.message);
      }
      resolve();
    });
  });
}
