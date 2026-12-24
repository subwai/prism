import { collectLocalNetworkAddresses } from '#discovery/local-network';
import {
  buildMdnsAnnouncementPacket,
  isQueryAboutHost,
  type MdnsServiceRecord,
} from '#discovery/mdns-announcement';
import { debug, errorMessage } from '@prism/shared';
import { createMdnsSocket, decodeDnsQuery, MDNS_PORT, MdnsMulticast } from '@prism/sync';
import type { Socket } from 'node:dgram';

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
  private multicast: MdnsMulticast | null = null;
  private repeatTimer: ReturnType<typeof setTimeout> | null = null;
  private sendChain: Promise<void> = Promise.resolve();
  private lastQueryResponseAtMs: number | null = null;
  private queryResponseInFlight = false;
  private coalescedQueryResponse = false;
  private running = false;

  constructor(initialService: MdnsServiceRecord, options: MdnsAdvertiserOptions = {}) {
    this.service = initialService;
    this.createUdpSocket = options.createSocket ?? createMdnsSocket;
    this.listIpv4Interfaces =
      options.listIpv4Interfaces ?? (() => collectLocalNetworkAddresses().ipv4Addresses);
    this.nowMs = options.nowMs ?? Date.now;
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }

    const socket = this.createUdpSocket();
    const multicast = new MdnsMulticast(socket, this.listIpv4Interfaces);
    socket.on('error', (error) => {
      log('mDNS socket error: %s', errorMessage(error));
    });
    socket.on('message', (message) => {
      if (isQueryAboutHost(decodeDnsQuery(message), this.service)) {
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

      multicast.joinActiveInterfaces();
      socket.setMulticastTTL(255);
      socket.setMulticastLoopback(true);
      socket.unref();
    } catch (error) {
      // Restricted containers or firewalls may deny UDP 5353; keep the host running without mDNS.
      log('mDNS announcing unavailable: %s', errorMessage(error));
      socket.close();
      return;
    }

    this.multicast = multicast;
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
    const { multicast } = this;
    this.multicast = null;
    this.running = false;
    this.coalescedQueryResponse = false;
    this.queryResponseInFlight = false;
    this.lastQueryResponseAtMs = null;
    if (!multicast) {
      return;
    }

    await this.sendChain.catch(() => null);
    await this.sendAnnouncement(multicast, true).catch(() => null);
    await new Promise<void>((resolve) => {
      multicast.socket.close(() => {
        resolve();
      });
    });
  }

  /**
   * Enforces RFC 6762 §6's 1-second multicast throttle on responses to incoming queries and
   * coalesces concurrent queries into a single flag so a chatty router cannot grow `sendChain`.
   */
  private handleIncomingQuery(): void {
    if (!this.running || !this.multicast) {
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
    const { multicast } = this;
    if (!this.running || !multicast) {
      return;
    }
    this.lastQueryResponseAtMs = now;
    this.queryResponseInFlight = true;
    this.sendChain = this.sendChain
      .then(async () => {
        if (this.multicast !== multicast || !this.running) {
          return;
        }
        await this.sendAnnouncement(multicast, false);
      })
      .catch((error: unknown) => {
        log('failed to send mDNS packet: %s', errorMessage(error));
      })
      .finally(() => {
        this.queryResponseInFlight = false;
        if (!this.coalescedQueryResponse || !this.running || this.multicast !== multicast) {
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
    const { multicast } = this;
    if (!multicast) {
      return;
    }
    this.sendChain = this.sendChain
      .then(async () => {
        if (this.multicast !== multicast) {
          return;
        }
        await this.sendAnnouncement(multicast, goodbye);
      })
      .catch((error: unknown) => {
        log('failed to send mDNS packet: %s', errorMessage(error));
      });
  }

  /**
   * Announces the host on every interface, each time with only that interface's own IPv4 address,
   * so a device on the home network never gets a virtual adapter's address it can't reach.
   */
  private sendAnnouncement(multicast: MdnsMulticast, goodbye: boolean): Promise<void> {
    return multicast.sendOnEveryInterface((address) => {
      const service =
        address === null
          ? this.service
          : { ...this.service, ipv4Addresses: [address], ipv6Addresses: [] };
      return buildMdnsAnnouncementPacket(service, { goodbye });
    });
  }
}
