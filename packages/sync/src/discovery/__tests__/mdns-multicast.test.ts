import { MdnsHostBrowser } from '#discovery/mdns-browser';
import type { Socket } from 'node:dgram';
import { describe, expect, onTestFinished, test, vi } from 'vitest';

interface FakeBrowserSocket {
  addMembership: (multicastAddress: string, interfaceAddress?: string) => void;
  bind: (port: number) => FakeBrowserSocket;
  close: () => void;
  memberships: (string | undefined)[];
  on: (event: string, listener: () => void) => FakeBrowserSocket;
  send: (
    packet: Buffer,
    port: number,
    address: string,
    callback?: (error: Error | null) => void,
  ) => void;
  sentInterfaces: (string | null)[];
  setMulticastInterface: (interfaceAddress: string) => void;
  setMulticastLoopback: () => void;
  unref: () => FakeBrowserSocket;
}

function createFakeBrowserSocket(): FakeBrowserSocket {
  let currentMulticastInterface: string | null = null;
  let onListening: (() => void) | null = null;
  const socket: FakeBrowserSocket = {
    addMembership(_multicastAddress, interfaceAddress) {
      socket.memberships.push(interfaceAddress);
    },
    bind() {
      queueMicrotask(() => onListening?.());
      return socket;
    },
    close() {
      // No-op in fake socket.
    },
    memberships: [],
    on(event, listener) {
      if (event === 'listening') {
        onListening = listener;
      }
      return socket;
    },
    send(_packet, _port, _address, callback) {
      socket.sentInterfaces.push(currentMulticastInterface);
      queueMicrotask(() => callback?.(null));
    },
    sentInterfaces: [],
    setMulticastInterface(interfaceAddress) {
      currentMulticastInterface = interfaceAddress;
    },
    setMulticastLoopback() {
      // No-op in fake socket.
    },
    unref: () => socket,
  };
  return socket;
}

describe('MdnsHostBrowser multi-interface multicast', () => {
  test('joins multicast and sends PTR queries on every active IPv4 interface', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const socket = createFakeBrowserSocket();
    const browser = new MdnsHostBrowser({
      createSocket: () => socket as unknown as Socket,
      listIpv4Interfaces: () => ['192.168.1.215', '10.8.0.2'],
      now: () => 20_000,
    });

    browser.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(socket.memberships).toEqual(['192.168.1.215', '10.8.0.2']);
    expect(socket.sentInterfaces).toEqual(['192.168.1.215', '10.8.0.2']);
    browser.stop();
  });

  test('query() sends an immediate PTR query and throttles repeat calls within 1 second', async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    let nowMs = 20_000;
    const socket = createFakeBrowserSocket();
    const browser = new MdnsHostBrowser({
      createSocket: () => socket as unknown as Socket,
      listIpv4Interfaces: () => ['192.168.1.215'],
      now: () => nowMs,
    });

    // Safe no-op before start or before listening.
    browser.query();
    browser.start();
    browser.query();
    await vi.advanceTimersByTimeAsync(0);
    expect(socket.sentInterfaces).toEqual(['192.168.1.215']);

    // Within 1 second of the last query, repeat query() calls are throttled.
    nowMs += 500;
    browser.query();
    await Promise.resolve();
    expect(socket.sentInterfaces).toEqual(['192.168.1.215']);

    // Once 1 second has passed, query() sends a fresh PTR query immediately.
    nowMs += 600;
    browser.query();
    await Promise.resolve();
    expect(socket.sentInterfaces).toEqual(['192.168.1.215', '192.168.1.215']);

    browser.stop();
  });
});
