import { debug, errorMessage } from '@prism/shared';
import { createSocket, type Socket } from 'node:dgram';

const MDNS_MULTICAST_ADDRESS = '224.0.0.251';
/** The UDP port every mDNS device listens on. */
export const MDNS_PORT = 5353;

const log = debug('sync:mdns');

/** Creates a UDP socket that can share the mDNS port with the system and other programs. */
export function createMdnsSocket(): Socket {
  return createSocket({ reuseAddr: true, type: 'udp4' });
}

/**
 * Hears and sends mDNS packets on every active IPv4 network interface. Left to itself, the system
 * picks one, which on Windows or Linux may be a virtual adapter (WSL, Hyper-V, Docker, VPN) rather
 * than the home network. Holds the interfaces one socket has joined, so each socket needs its own.
 */
export class MdnsMulticast {
  private readonly joinedInterfaces = new Set<string>();

  constructor(
    readonly socket: Socket,
    private readonly listIpv4Interfaces: () => readonly string[],
  ) {}

  /** Starts listening on the interfaces that appeared since the last call, and returns them all. */
  joinActiveInterfaces(): string[] {
    const interfaces = [...new Set(this.listIpv4Interfaces())];
    for (const previous of this.joinedInterfaces) {
      if (!interfaces.includes(previous)) {
        this.joinedInterfaces.delete(previous);
      }
    }
    for (const address of interfaces) {
      if (this.joinedInterfaces.has(address)) {
        continue;
      }
      try {
        this.socket.addMembership(MDNS_MULTICAST_ADDRESS, address);
        this.joinedInterfaces.add(address);
      } catch (error) {
        log('membership skipped on %s: %s', address, errorMessage(error));
      }
    }
    if (this.joinedInterfaces.size === 0) {
      this.socket.addMembership(MDNS_MULTICAST_ADDRESS);
    }
    return interfaces;
  }

  /**
   * Sends a packet on each active interface in turn. `buildPacket` gets the interface's address, or
   * `null` when no interface is known and the system picks one.
   */
  async sendOnEveryInterface(
    buildPacket: (interfaceAddress: string | null) => Buffer,
  ): Promise<void> {
    const interfaces = this.joinActiveInterfaces();
    if (interfaces.length === 0) {
      await this.send(buildPacket(null));
      return;
    }
    for (const address of interfaces) {
      try {
        this.socket.setMulticastInterface(address);
      } catch (error) {
        log('interface %s unavailable: %s', address, errorMessage(error));
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- the chosen interface is the socket's state
      await this.send(buildPacket(address));
    }
  }

  private send(packet: Buffer): Promise<void> {
    return new Promise<void>((resolve) => {
      this.socket.send(packet, MDNS_PORT, MDNS_MULTICAST_ADDRESS, (error) => {
        if (error) {
          log('failed to send a packet: %s', errorMessage(error));
        }
        resolve();
      });
    });
  }
}
