/* oxlint-disable no-bitwise -- IPv4 subnet broadcast calculation uses bit masks. */
import { errorMessage, type SavedHost, type WakeHostResult } from '@prism/shared';
import {
  buildWakeOnLanPacket,
  normalizeMacAddress,
  SyncTransportError,
  WAKE_ON_LAN_PORT,
} from '@prism/sync';
import { createSocket } from 'node:dgram';
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';

const LIMITED_BROADCAST_ADDRESS = '255.255.255.255';

/** Minimum interval between automatic Wake-on-LAN packets for the same host on retry. */
const DEFAULT_WAKE_COOLDOWN_MS = 15_000;

/** Minimal UDP socket surface needed by `sendWakeOnLanPacket` (injectable for unit tests). */
export interface WakeUdpSocket {
  bind: (port: number, callback: () => void) => void;
  close: (callback?: () => void) => void;
  off: (event: 'error', listener: (error: Error) => void) => void;
  once: (event: 'error', listener: (error: Error) => void) => void;
  send: (
    msg: Uint8Array,
    port: number,
    address: string,
    callback: (error: Error | null) => void,
  ) => void;
  setBroadcast: (flag: boolean) => void;
}

/** Result of broadcasting a Wake-on-LAN Magic Packet. */
export interface WakeOnLanSendResult {
  macAddress: string;
  targets: string[];
}

/** Options for sending a Wake-on-LAN Magic Packet over UDP. */
export interface SendWakeOnLanOptions {
  /** Optional UDP socket factory (used in unit tests to avoid real network broadcasts). */
  createSocket?: () => WakeUdpSocket;
  /** Optional network-interface reader (used in unit tests). */
  getNetworkInterfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  macAddress: string;
  port?: number;
  targets?: readonly string[];
}

function parseIpv4Octets(address: string): [number, number, number, number] | null {
  const parts = address.trim().split('.');
  if (parts.length !== 4 || !parts.every((part) => /^(?:0|[1-9]\d{0,2})$/u.test(part))) {
    return null;
  }
  const nums = parts.map(Number);
  if (nums.some((octet) => octet > 255)) {
    return null;
  }
  const [o0 = 0, o1 = 0, o2 = 0, o3 = 0] = nums;
  return [o0, o1, o2, o3];
}

/**
 * Computes the directed IPv4 subnet broadcast address for `address` and `netmask`, or `null` for
 * invalid inputs or `/32` point-to-point masks.
 */
export function computeIpv4BroadcastAddress(address: string, netmask: string): string | null {
  const ip = parseIpv4Octets(address);
  const mask = parseIpv4Octets(netmask);
  if (!ip || !mask) {
    return null;
  }
  // A /32 mask has no subnet broadcast address distinct from the host itself.
  if (mask.every((octet) => octet === 255)) {
    return null;
  }
  const b0 = (ip[0] | (~mask[0] & 0xff)) & 0xff;
  const b1 = (ip[1] | (~mask[1] & 0xff)) & 0xff;
  const b2 = (ip[2] | (~mask[2] & 0xff)) & 0xff;
  const b3 = (ip[3] | (~mask[3] & 0xff)) & 0xff;
  return `${b0}.${b1}.${b2}.${b3}`;
}

/**
 * Collects deduplicated IPv4 Wake-on-LAN broadcast destinations: `255.255.255.255` plus directed
 * subnet broadcasts derived from this computer's active non-internal IPv4 interfaces.
 */
export function collectWakeBroadcastTargets(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  const targets = new Set<string>([LIMITED_BROADCAST_ADDRESS]);

  for (const entries of Object.values(interfaces)) {
    if (!entries) {
      continue;
    }
    for (const entry of entries) {
      if (entry.internal || entry.family !== 'IPv4' || entry.address.startsWith('169.254.')) {
        continue;
      }
      const broadcast = computeIpv4BroadcastAddress(entry.address, entry.netmask);
      if (broadcast !== null && !broadcast.startsWith('127.')) {
        targets.add(broadcast);
      }
    }
  }

  return [...targets];
}

function bindUdpSocket(socket: WakeUdpSocket): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, () => {
      socket.off('error', reject);
      resolve();
    });
  });
}

function sendToTarget(
  socket: WakeUdpSocket,
  packet: Uint8Array,
  port: number,
  target: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    socket.send(packet, port, target, (error) => {
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    });
  });
}

function closeUdpSocket(socket: WakeUdpSocket): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      socket.close(() => resolve());
    } catch {
      resolve();
    }
  });
}

/**
 * Sends a 102-byte Wake-on-LAN Magic Packet over UDP port 9 (with `SO_BROADCAST` enabled) to
 * `255.255.255.255` and each active IPv4 subnet broadcast address, then closes the socket cleanly.
 */
export async function sendWakeOnLanPacket(
  options: SendWakeOnLanOptions,
): Promise<WakeOnLanSendResult> {
  const normalizedMac = normalizeMacAddress(options.macAddress);
  if (normalizedMac === null) {
    throw new Error(`Invalid MAC address: "${options.macAddress}".`);
  }

  const packet = buildWakeOnLanPacket(normalizedMac);
  const port = options.port ?? WAKE_ON_LAN_PORT;
  const targets =
    options.targets === undefined
      ? collectWakeBroadcastTargets(
          options.getNetworkInterfaces ? options.getNetworkInterfaces() : networkInterfaces(),
        )
      : [...new Set(options.targets)];

  if (targets.length === 0) {
    throw new Error('No broadcast targets available for Wake-on-LAN.');
  }

  const socket = options.createSocket ? options.createSocket() : createSocket('udp4');
  try {
    await bindUdpSocket(socket);
    socket.setBroadcast(true);

    const results = await Promise.allSettled(
      targets.map((target) => sendToTarget(socket, packet, port, target)),
    );
    const sentTargets: string[] = [];
    let firstError: unknown = null;

    for (const [index, outcome] of results.entries()) {
      const target = targets[index];
      if (outcome.status === 'fulfilled' && target !== undefined) {
        sentTargets.push(target);
      } else if (outcome.status === 'rejected' && firstError === null) {
        firstError = outcome.reason;
      }
    }

    if (sentTargets.length === 0) {
      throw firstError instanceof Error
        ? firstError
        : new Error(`Failed to send Wake-on-LAN packet: ${errorMessage(firstError)}`);
    }

    return { macAddress: normalizedMac, targets: sentTargets };
  } finally {
    await closeUdpSocket(socket);
  }
}

/**
 * Returns true when `error` indicates a host could not be reached on the network (rather than a
 * TLS pin mismatch, auth refusal, abort, or HTTP response from an already-awake host).
 */
export function isUnreachableHostError(error: unknown): boolean {
  if (!(error instanceof SyncTransportError)) {
    return true;
  }
  switch (error.code) {
    case 'connection-closed':
    case 'timeout': {
      return true;
    }
    case 'aborted':
    case 'http-error':
    case 'pin-mismatch':
    case 'protocol-error':
    case 'unauthorized': {
      return false;
    }
    // No default
  }
}

/** Options for configuring `HostWakeSender`. */
export interface HostWakeSenderOptions {
  cooldownMs?: number;
  nowMs?: () => number;
  sendPacket?: (options: { macAddress: string }) => Promise<WakeOnLanSendResult>;
}

/** Coordinates explicit and rate-limited automatic Wake-on-LAN sends for saved hosts. */
export class HostWakeSender {
  private readonly sendPacket: (options: { macAddress: string }) => Promise<WakeOnLanSendResult>;
  private readonly cooldownMs: number;
  private readonly nowMs: () => number;
  private readonly lastWakeAtMs = new Map<string, number>();

  constructor(options: HostWakeSenderOptions = {}) {
    this.sendPacket = options.sendPacket ?? ((params) => sendWakeOnLanPacket(params));
    this.cooldownMs = options.cooldownMs ?? DEFAULT_WAKE_COOLDOWN_MS;
    this.nowMs = options.nowMs ?? Date.now;
  }

  /** Explicitly wakes `host` immediately when it has a saved LAN MAC address. */
  async wakeHost(host: SavedHost | undefined): Promise<WakeHostResult> {
    if (!host) {
      return { kind: 'unavailable', reason: 'Saved host not found.' };
    }
    if (!host.lanMacAddress) {
      return {
        kind: 'unavailable',
        reason:
          'This host has no saved LAN MAC address yet. Connect once on your local network so Prism can learn it.',
      };
    }
    this.lastWakeAtMs.set(host.hostId, this.nowMs());
    try {
      const result = await this.sendPacket({ macAddress: host.lanMacAddress });
      return { kind: 'sent', macAddress: result.macAddress, targets: result.targets };
    } catch (error) {
      return { error: errorMessage(error), kind: 'failed' };
    }
  }

  /** Sends a best-effort non-blocking Magic Packet for an offline LAN host, rate-limited per host. */
  maybeWakeOfflineLanHost(host: SavedHost | undefined): boolean {
    if (!host?.lanMacAddress || host.addresses.local === null) {
      return false;
    }
    const now = this.nowMs();
    const lastSent = this.lastWakeAtMs.get(host.hostId);
    if (lastSent !== undefined && now - lastSent < this.cooldownMs) {
      return false;
    }
    this.lastWakeAtMs.set(host.hostId, now);
    this.sendPacket({ macAddress: host.lanMacAddress }).catch(() => null);
    return true;
  }

  /** Looks up `hostId` from `getHost` and sends a rate-limited best-effort wake packet if eligible. */
  maybeWakeOfflineLanHostById(
    getHost: (hostId: string) => Promise<SavedHost | undefined>,
    hostId: string,
  ): void {
    getHost(hostId)
      .then((host) => this.maybeWakeOfflineLanHost(host))
      .catch(() => null);
  }
}
