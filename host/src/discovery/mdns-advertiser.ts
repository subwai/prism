import {
  buildMdnsAnnouncementPacket,
  MDNS_MULTICAST_ADDRESS,
  MDNS_PORT,
  type MdnsServiceRecord,
  shouldRespondToMdnsQuery,
} from '#discovery/dns-packet';
import { parseMdnsQueryQuestions } from '#discovery/dns-wire';
import { debug, errorMessage } from '@prism/shared';
import { createSocket, type Socket } from 'node:dgram';

const log = debug('host:discovery');

/** Delay before repeating the initial mDNS announcement (RFC 6762 recommends 1 second). */
const REPEAT_ANNOUNCE_DELAY_MS = 1000;

/** Interface for local-network host discovery announcers. */
export interface HostAdvertiser {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  update: (service: MdnsServiceRecord) => void;
}

/**
 * Announces this Prism Host over mDNS (`224.0.0.251:5353`) using UDP multicast so Macs on the
 * home network find it automatically. Owns the UDP socket and repeat timer lifecycle.
 */
export class MdnsAdvertiser implements HostAdvertiser {
  private service: MdnsServiceRecord;
  private socket: Socket | null = null;
  private repeatTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;

  constructor(initialService: MdnsServiceRecord) {
    this.service = initialService;
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }

    const socket = createSocket({ reuseAddr: true, type: 'udp4' });
    socket.on('error', (error) => {
      log('mDNS socket error: %s', errorMessage(error));
    });
    socket.on('message', (message) => {
      const questions = parseMdnsQueryQuestions(message);
      if (questions.length > 0 && shouldRespondToMdnsQuery(questions, this.service)) {
        this.sendAnnouncement(false);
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

      socket.addMembership(MDNS_MULTICAST_ADDRESS);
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
    if (!socket) {
      return;
    }

    const goodbyePacket = buildMdnsAnnouncementPacket(this.service, { goodbye: true });
    await new Promise<void>((resolve) => {
      socket.send(goodbyePacket, MDNS_PORT, MDNS_MULTICAST_ADDRESS, () => {
        socket.close(() => {
          resolve();
        });
      });
    });
  }

  private announceBurst(): void {
    this.sendAnnouncement(false);
    if (this.repeatTimer !== null) {
      clearTimeout(this.repeatTimer);
    }
    this.repeatTimer = setTimeout(() => {
      this.repeatTimer = null;
      if (this.running) {
        this.sendAnnouncement(false);
      }
    }, REPEAT_ANNOUNCE_DELAY_MS);
    this.repeatTimer.unref();
  }

  private sendAnnouncement(goodbye: boolean): void {
    if (!this.socket) {
      return;
    }
    const packet = buildMdnsAnnouncementPacket(this.service, { goodbye });
    this.socket.send(packet, MDNS_PORT, MDNS_MULTICAST_ADDRESS, (error) => {
      if (error) {
        log('failed to send mDNS packet: %s', errorMessage(error));
      }
    });
  }
}
