import {
  MDNS_MULTICAST_ADDRESS,
  MDNS_PORT,
  type MdnsServiceRecord,
  PRISM_MDNS_SERVICE_TYPE,
} from '#discovery/dns-packet';
import { decodeDnsName, DNS_TYPE, encodeDnsName } from '#discovery/dns-wire';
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
  deferSends: boolean;
  emitMessage: (packet: Buffer) => void;
  failingMulticastInterfaces: Set<string>;
  flushDeferredSends: () => void;
  memberships: (string | undefined)[];
  off: () => FakeUdpSocket;
  on: (event: string, listener: (...args: unknown[]) => void) => FakeUdpSocket;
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
  const messageListeners: ((packet: Buffer) => void)[] = [];
  const deferredCallbacks: (() => void)[] = [];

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
    deferSends: false,
    emitMessage(packet) {
      for (const listener of messageListeners) {
        listener(packet);
      }
    },
    failingMulticastInterfaces: new Set(),
    flushDeferredSends() {
      for (const done of deferredCallbacks.splice(0)) {
        done();
      }
    },
    memberships: [],
    off: () => socket,
    on(event, listener) {
      if (event === 'message') {
        messageListeners.push(listener as (packet: Buffer) => void);
      }
      return socket;
    },
    once: () => socket,
    send(packet, port, address, callback) {
      socket.sent.push({
        address,
        multicastInterface: currentMulticastInterface,
        packet: Buffer.from(packet),
        port,
      });
      if (socket.deferSends) {
        deferredCallbacks.push(() => callback?.(null));
      } else {
        queueMicrotask(() => callback?.(null));
      }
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

function buildPtrQuery(name: string): Buffer {
  const header = Buffer.alloc(12);
  // QDCOUNT = 1
  header.writeUInt16BE(1, 4);
  const encodedName = encodeDnsName(name);
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(DNS_TYPE.PTR, 0);
  // IN class
  tail.writeUInt16BE(1, 2);
  return Buffer.concat([header, encodedName, tail]);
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

  it('throttles incoming query responses to once per second, coalesces storms, and never blocks update/stop', async () => {
    const socket = createFakeUdpSocket();
    let now = 10_000;
    const advertiser = new MdnsAdvertiser(SAMPLE_SERVICE, {
      createSocket: () => socket as unknown as Socket,
      listIpv4Interfaces: () => ['192.168.1.100'],
      nowMs: () => now,
    });

    await advertiser.start();
    await flushMicrotasks();
    socket.sent.length = 0;

    const query = buildPtrQuery(PRISM_MDNS_SERVICE_TYPE);

    // Burst of queries within 1000 ms produces only a single multicast response.
    socket.emitMessage(query);
    now = 10_200;
    socket.emitMessage(query);
    now = 10_999;
    socket.emitMessage(query);
    await flushMicrotasks();
    expect(socket.sent).toHaveLength(1);

    // Explicit update() bypasses the incoming-query throttle immediately.
    advertiser.update({ ...SAMPLE_SERVICE, pairingOpen: false });
    await flushMicrotasks();
    expect(socket.sent).toHaveLength(2);

    // Once 1000 ms have elapsed since the last query response, a new query responds.
    now = 11_000;
    socket.deferSends = true;
    socket.emitMessage(query);
    await flushMicrotasks();
    expect(socket.sent).toHaveLength(3);

    // Query storm while the UDP send is still in flight coalesces into at most one follow-up send.
    now = 12_500;
    for (let index = 0; index < 25; index += 1) {
      socket.emitMessage(query);
    }
    socket.deferSends = false;
    socket.flushDeferredSends();
    await flushMicrotasks();
    expect(socket.sent).toHaveLength(4);

    // Goodbye on stop() sends immediately even right after a query response.
    now = 12_510;
    await advertiser.stop();
    expect(socket.sent).toHaveLength(5);
    const goodbyeTtls = parseAnswers(socket.sent[4]?.packet ?? new Uint8Array()).ttls;
    expect(goodbyeTtls.every((ttl) => ttl === 0)).toBe(true);
  });
});
