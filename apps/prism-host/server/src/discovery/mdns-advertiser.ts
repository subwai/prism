import {
  buildMdnsAnnouncementPacket,
  MDNS_MULTICAST_ADDRESS,
  MDNS_PORT,
  type MdnsServiceRecord,
  shouldRespondToMdnsQuery,
} from '#discovery/dns-packet';
import { parseMdnsQueryQuestions } from '#discovery/dns-wire';
import { collectLocalNetworkAddresses } from '#discovery/local-network';
import { debug, errorMessage } from '@prism/shared';
import { createSocket, type Socket } from 'node:dgram';

const log = debug('host:discovery');

/** Delay before repeating the initial mDNS announcement (RFC 6762 recommends 1 second). */
const REPEAT_ANNOUNCE_DELAY_MS = 1000;
/** Minimum interval between multicast responses to incoming mDNS queries (RFC 6762 §6). */
const QUERY_RESPONSE_MIN_INTERVAL_MS = 1000;

/** Interface for local-network host discovery announcers. */
export interface HostAdvertiser {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  update: (service: MdnsServiceRecord) => void;
}

/** Options for customizing `MdnsAdvertiser` (for tests). */
export interface MdnsAdvertiserOptions {
  createSocket?: () => Socket;
  listIpv4Interfaces?: () => readonly string[];
  nowMs?: () => number;
}

/**
 * Announces this Prism Host over mDNS (`224.0.0.251:5353`) using UDP multicast on every active
 * IPv4 network interface so Macs on the home network find it even when Windows or Linux also has
 * virtual adapters (WSL, Hyper-V, Docker, VPN). Each interface's packet advertises only that
 * interface's own IPv4 address.
 */
export class MdnsAdvertiser implements HostAdvertiser {
  private service: MdnsServiceRecord;
  private readonly createUdpSocket: () => Socket;
  private readonly listIpv4Interfaces: () => readonly string[];
  private readonly nowMs: () => number;
  private readonly joinedInterfaces = new Set<string>();
  private socket: Socket | null = null;
  private repeatTimer: ReturnType<typeof setTimeout> | null = null;
  private sendChain: Promise<void> = Promise.resolve();
  private lastQueryResponseAtMs: number | null = null;
  private queryResponseInFlight = false;
  private coalescedQueryResponse = false;
  private running = false;

  constructor(initialService: MdnsServiceRecord, options: MdnsAdvertiserOptions = {}) {
    this.service = initialService;
    this.createUdpSocket =
      options.createSocket ?? (() => createSocket({ reuseAddr: true, type: 'udp4' }));
    this.listIpv4Interfaces =
      options.listIpv4Interfaces ?? (() => collectLocalNetworkAddresses().ipv4Addresses);
    this.nowMs = options.nowMs ?? Date.now;
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }

    const socket = this.createUdpSocket();
    socket.on('error', (error) => {
      log('mDNS socket error: %s', errorMessage(error));
    });
    socket.on('message', (message) => {
      const questions = parseMdnsQueryQuestions(message);
      if (questions.length > 0 && shouldRespondToMdnsQuery(questions, this.service)) {
        this.handleIncomingQuery();
      }
    });

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          reject(error);
        };
        socket.once('error', onError);
        socket.bind(MDNS_PORT, () => {
          socket.off('error', onError);
          resolve();
        });
      });

      this.joinActiveInterfaces(socket);
      socket.setMulticastTTL(255);
      socket.setMulticastLoopback(true);
      socket.unref();
    } catch (error) {
      // Restricted containers or firewalls may deny UDP 5353; keep the host running without mDNS.
      log('mDNS announcing unavailable: %s', errorMessage(error));
      socket.close();
      return;
    }

    this.socket = socket;
    this.running = true;
    this.lastQueryResponseAtMs = null;
    this.queryResponseInFlight = false;
    this.coalescedQueryResponse = false;
    this.announceBurst();
  }

  update(service: MdnsServiceRecord): void {
    this.service = service;
    if (this.running) {
      this.announceBurst();
    }
  }

  async stop(): Promise<void> {
    if (this.repeatTimer !== null) {
      clearTimeout(this.repeatTimer);
      this.repeatTimer = null;
    }
    const { socket } = this;
    this.socket = null;
    this.running = false;
    this.coalescedQueryResponse = false;
    this.queryResponseInFlight = false;
    this.lastQueryResponseAtMs = null;
    this.joinedInterfaces.clear();
    if (!socket) {
      return;
    }

    await this.sendChain.catch(() => null);
    await this.sendOnAllInterfaces(socket, true).catch(() => null);
    await new Promise<void>((resolve) => {
      socket.close(() => {
        resolve();
      });
    });
  }

  /**
   * Enforces RFC 6762 §6's 1-second multicast throttle on responses to incoming queries and
   * coalesces concurrent queries into a single flag so a chatty router cannot grow `sendChain`.
   */
  private handleIncomingQuery(): void {
    if (!this.running || !this.socket) {
      return;
    }
    const now = this.nowMs();
    if (
      this.lastQueryResponseAtMs !== null &&
      now - this.lastQueryResponseAtMs < QUERY_RESPONSE_MIN_INTERVAL_MS
    ) {
      return;
    }
    if (this.queryResponseInFlight) {
      this.coalescedQueryResponse = true;
      return;
    }
    this.dispatchQueryResponse(now);
  }

  private dispatchQueryResponse(now: number): void {
    const { socket } = this;
    if (!this.running || !socket) {
      return;
    }
    this.lastQueryResponseAtMs = now;
    this.queryResponseInFlight = true;
    this.sendChain = this.sendChain
      .then(async () => {
        if (this.socket !== socket || !this.running) {
          return;
        }
        await this.sendOnAllInterfaces(socket, false);
      })
      .catch((error: unknown) => {
        log('failed to send mDNS packet: %s', errorMessage(error));
      })
      .finally(() => {
        this.queryResponseInFlight = false;
        if (!this.coalescedQueryResponse || !this.running || this.socket !== socket) {
          return;
        }
        this.coalescedQueryResponse = false;
        const nextNow = this.nowMs();
        if (
          this.lastQueryResponseAtMs === null ||
          nextNow - this.lastQueryResponseAtMs >= QUERY_RESPONSE_MIN_INTERVAL_MS
        ) {
          this.dispatchQueryResponse(nextNow);
        }
      });
  }

  private announceBurst(): void {
    this.enqueueAnnouncement(false);
    if (this.repeatTimer !== null) {
      clearTimeout(this.repeatTimer);
    }
    this.repeatTimer = setTimeout(() => {
      this.repeatTimer = null;
      if (this.running) {
        this.enqueueAnnouncement(false);
      }
    }, REPEAT_ANNOUNCE_DELAY_MS);
    this.repeatTimer.unref();
  }

  private enqueueAnnouncement(goodbye: boolean): void {
    const { socket } = this;
    if (!socket) {
      return;
    }
    this.sendChain = this.sendChain
      .then(async () => {
        if (this.socket !== socket) {
          return;
        }
        await this.sendOnAllInterfaces(socket, goodbye);
      })
      .catch((error: unknown) => {
        log('failed to send mDNS packet: %s', errorMessage(error));
      });
  }

  /**
   * Joins `224.0.0.251` on every active IPv4 interface so Windows/Linux hosts with virtual
   * adapters still hear mDNS queries on their real Ethernet/Wi-Fi LAN adapter.
   */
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
        log('mDNS membership skipped on %s: %s', address, errorMessage(error));
      }
    }
    if (this.joinedInterfaces.size === 0) {
      socket.addMembership(MDNS_MULTICAST_ADDRESS);
    }
    return interfaces;
  }

  /**
   * Sends an announcement sequentially on each active IPv4 interface, advertising only that
   * interface's own IPv4 address so peers on a LAN never receive a virtual adapter's unreachable
   * address.
   */
  private async sendOnAllInterfaces(socket: Socket, goodbye: boolean): Promise<void> {
    const interfaces = this.joinActiveInterfaces(socket);
    if (interfaces.length === 0) {
      const packet = buildMdnsAnnouncementPacket(this.service, { goodbye });
      await sendDatagram(socket, packet);
      return;
    }
    for (const address of interfaces) {
      try {
        socket.setMulticastInterface(address);
      } catch (error) {
        log('mDNS multicast interface %s unavailable: %s', address, errorMessage(error));
        continue;
      }
      const packet = buildMdnsAnnouncementPacket(
        { ...this.service, ipv4Addresses: [address], ipv6Addresses: [] },
        { goodbye },
      );
      // oxlint-disable-next-line no-await-in-loop -- `setMulticastInterface` is per-socket state
      await sendDatagram(socket, packet);
    }
  }
}

function sendDatagram(socket: Socket, packet: Buffer): Promise<void> {
  return new Promise<void>((resolve) => {
    socket.send(packet, MDNS_PORT, MDNS_MULTICAST_ADDRESS, (error) => {
      if (error) {
        log('failed to send mDNS packet: %s', errorMessage(error));
      }
      resolve();
    });
  });
}
