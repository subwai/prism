import { MDNS_MULTICAST_ADDRESS, MDNS_PORT, type MdnsServiceRecord } from '#discovery/dns-packet';
import { decodeDnsName, DNS_TYPE } from '#discovery/dns-wire';
import { MdnsAdvertiser } from '#discovery/mdns-advertiser';
import type { Socket } from 'node:dgram';
import { describe, expect, it } from 'vitest';

const SAMPLE_SERVICE: MdnsServiceRecord = {
  hostId: 'host-win-1',
  hostName: 'ADAM-DESKTOP',
  hostnameLocal: 'adam-desktop.local',
  instanceName: 'ADAM-DESKTOP',
  ipv4Addresses: ['172.26.48.1', '192.168.1.100'],
  ipv6Addresses: ['fe80::1'],
  pairingOpen: true,
  port: 8443,
  role: 'read-only',
  spkiFingerprint: 'sha256:0123456789abcdef',
};

interface SentPacket {
  address: string;
  multicastInterface: string | null;
  packet: Buffer;
  port: number;
}

interface FakeUdpSocket {
  addMembership: (multicastAddress: string, interfaceAddress?: string) => void;
  bind: (port: number, callback?: () => void) => FakeUdpSocket;
  close: (callback?: () => void) => void;
  closed: boolean;
  failingMulticastInterfaces: Set<string>;
  memberships: (string | undefined)[];
  off: () => FakeUdpSocket;
  on: () => FakeUdpSocket;
  once: () => FakeUdpSocket;
  send: (
    packet: Buffer,
    port: number,
    address: string,
    callback?: (error: Error | null) => void,
  ) => void;
  sent: SentPacket[];
  setMulticastInterface: (interfaceAddress: string) => void;
  setMulticastLoopback: () => void;
  setMulticastTTL: () => void;
  unref: () => FakeUdpSocket;
}

function createFakeUdpSocket(): FakeUdpSocket {
  let currentMulticastInterface: string | null = null;
  const socket: FakeUdpSocket = {
    addMembership(_multicastAddress, interfaceAddress) {
      socket.memberships.push(interfaceAddress);
    },
    bind(_port, callback) {
      queueMicrotask(() => callback?.());
      return socket;
    },
    close(callback) {
      socket.closed = true;
      queueMicrotask(() => callback?.());
    },
    closed: false,
    failingMulticastInterfaces: new Set(),
    memberships: [],
    off: () => socket,
    on: () => socket,
    once: () => socket,
    send(packet, port, address, callback) {
      socket.sent.push({
        address,
        multicastInterface: currentMulticastInterface,
        packet: Buffer.from(packet),
        port,
      });
      queueMicrotask(() => callback?.(null));
    },
    sent: [],
    setMulticastInterface(interfaceAddress) {
      if (socket.failingMulticastInterfaces.has(interfaceAddress)) {
        throw new Error(`EADDRNOTAVAIL on ${interfaceAddress}`);
      }
      currentMulticastInterface = interfaceAddress;
    },
    setMulticastLoopback() {
      // No-op in fake socket.
    },
    setMulticastTTL() {
      // No-op in fake socket.
    },
    unref: () => socket,
  };
  return socket;
}

function parseAnswers(packet: Uint8Array): { ipv4: string[]; ipv6Count: number; ttls: number[] } {
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const answerCount = view.getUint16(6);
  const ipv4: string[] = [];
  const ttls: number[] = [];
  let ipv6Count = 0;
  let offset = 12;

  for (let index = 0; index < answerCount; index += 1) {
    const decoded = decodeDnsName(packet, offset);
    if (!decoded) {
      break;
    }
    const base = decoded.nextOffset;
    const type = view.getUint16(base);
    const ttl = view.getUint32(base + 4);
    const rdLength = view.getUint16(base + 8);
    const rdata = packet.subarray(base + 10, base + 10 + rdLength);
    ttls.push(ttl);
    if (type === DNS_TYPE.IPV4 && rdLength === 4) {
      ipv4.push([...rdata].join('.'));
    } else if (type === DNS_TYPE.AAAA) {
      ipv6Count += 1;
    }
    offset = base + 10 + rdLength;
  }

  return { ipv4, ipv6Count, ttls };
}

async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- Flush chained microtask callbacks in sequence.
    await Promise.resolve();
  }
}

describe('MdnsAdvertiser', () => {
  it('joins and announces on every active IPv4 interface with only that interface IP', async () => {
    const socket = createFakeUdpSocket();
    const advertiser = new MdnsAdvertiser(SAMPLE_SERVICE, {
      createSocket: () => socket as unknown as Socket,
      listIpv4Interfaces: () => ['172.26.48.1', '192.168.1.100'],
    });

    await advertiser.start();
    await flushMicrotasks();

    expect(socket.memberships).toEqual(['172.26.48.1', '192.168.1.100']);
    expect(socket.sent).toHaveLength(2);
    expect(socket.sent.map((entry) => entry.multicastInterface)).toEqual([
      '172.26.48.1',
      '192.168.1.100',
    ]);
    expect(socket.sent.every((entry) => entry.address === MDNS_MULTICAST_ADDRESS)).toBe(true);
    expect(socket.sent.every((entry) => entry.port === MDNS_PORT)).toBe(true);
    expect(socket.sent.map((entry) => parseAnswers(entry.packet))).toMatchObject([
      { ipv4: ['172.26.48.1'], ipv6Count: 0 },
      { ipv4: ['192.168.1.100'], ipv6Count: 0 },
    ]);

    await advertiser.stop();
    expect(socket.closed).toBe(true);
    expect(socket.sent).toHaveLength(4);
    const goodbyeTtls = socket.sent.slice(2).flatMap((entry) => parseAnswers(entry.packet).ttls);
    expect(goodbyeTtls.every((ttl) => ttl === 0)).toBe(true);
  });

  it('skips broken virtual interfaces and joins newly appearing LAN interfaces', async () => {
    const socket = createFakeUdpSocket();
    let interfaces = ['172.26.48.1', '192.168.1.100'];
    const advertiser = new MdnsAdvertiser(SAMPLE_SERVICE, {
      createSocket: () => socket as unknown as Socket,
      listIpv4Interfaces: () => interfaces,
    });

    await advertiser.start();
    await flushMicrotasks();

    socket.failingMulticastInterfaces.add('172.26.48.1');
    socket.sent.length = 0;

    // A new Ethernet address appears later (e.g. after DHCP renewal).
    interfaces = ['172.26.48.1', '192.168.1.105'];
    advertiser.update({ ...SAMPLE_SERVICE, pairingOpen: false });
    await flushMicrotasks();

    expect(socket.memberships).toContain('192.168.1.105');
    expect(socket.sent).toHaveLength(1);
    expect(socket.sent[0]?.multicastInterface).toBe('192.168.1.105');
    expect(parseAnswers(socket.sent[0]?.packet ?? new Uint8Array()).ipv4).toEqual([
      '192.168.1.105',
    ]);

    await advertiser.stop();
  });
});
