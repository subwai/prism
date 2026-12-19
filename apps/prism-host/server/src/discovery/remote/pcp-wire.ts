/* oxlint-disable no-bitwise -- PCP (RFC 6887) and NAT-PMP (RFC 6886) headers pack response flags in bit 7. */
import {
  extractAddressFromPcpBytes,
  formatIpv4Octets,
  ipv4ToMappedIpv6Bytes,
} from '#discovery/remote/ip-addresses';

/** Standard UDP port shared by PCP (RFC 6887) and NAT-PMP (RFC 6886). */
export const PCP_NATPMP_PORT = 5351;
export const PCP_VERSION = 2;
export const NATPMP_VERSION = 0;

export const PCP_OPCODE_MAP = 1;
export const PCP_PROTOCOL_TCP = 6;
export const NATPMP_OPCODE_EXTERNAL_ADDRESS = 0;
export const NATPMP_OPCODE_MAP_TCP = 2;

const RESPONSE_FLAG_BIT = 0x80;
const PCP_RESULT_SUCCESS = 0;
const PCP_RESULT_UNSUPP_VERSION = 1;
const NATPMP_RESULT_SUCCESS = 0;

const PCP_MAP_REQUEST_LENGTH = 60;
const PCP_HEADER_LENGTH = 24;
const NATPMP_EXTERNAL_RESPONSE_LENGTH = 12;
const NATPMP_MAP_RESPONSE_LENGTH = 16;

const ZERO_IPV4_MAPPED_IPV6 = Uint8Array.from([
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 0, 0, 0, 0,
]);

/** Decoded PCP MAP response (RFC 6887 §11.1). */
export type PcpMapResponse =
  | {
      epochSeconds: number;
      externalIp: string | null;
      externalPort: number;
      internalPort: number;
      kind: 'ok';
      lifetimeSeconds: number;
    }
  | { kind: 'unsupported-version' }
  | { kind: 'error'; message: string; resultCode: number };

/** Decoded NAT-PMP external address response (RFC 6886 §3.2). */
export type NatPmpExternalAddressResponse =
  | { epochSeconds: number; externalIp: string; kind: 'ok' }
  | { kind: 'error'; resultCode: number };

/** Decoded NAT-PMP TCP port mapping response (RFC 6886 §3.3). */
export type NatPmpTcpMapResponse =
  | {
      epochSeconds: number;
      externalPort: number;
      internalPort: number;
      kind: 'ok';
      lifetimeSeconds: number;
    }
  | { kind: 'error'; resultCode: number };

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

/** Encodes a 60-byte PCP MAP request (RFC 6887 §11.1) for a TCP port mapping or deletion (`lifetimeSeconds: 0`). */
export function encodePcpMapRequest(options: {
  clientIpv4: string;
  internalPort: number;
  lifetimeSeconds: number;
  nonce: Uint8Array;
  suggestedExternalIp?: string;
  suggestedExternalPort: number;
}): Buffer {
  if (options.nonce.byteLength !== 12) {
    throw new Error(`PCP MAP nonce must be 12 bytes, received ${options.nonce.byteLength}.`);
  }
  const clientBytes = ipv4ToMappedIpv6Bytes(options.clientIpv4);
  if (!clientBytes) {
    throw new Error(`Invalid local IPv4 address for PCP request: ${options.clientIpv4}`);
  }
  const externalBytes = options.suggestedExternalIp
    ? (ipv4ToMappedIpv6Bytes(options.suggestedExternalIp) ?? ZERO_IPV4_MAPPED_IPV6)
    : ZERO_IPV4_MAPPED_IPV6;

  const buffer = Buffer.alloc(PCP_MAP_REQUEST_LENGTH);
  buffer.writeUInt8(PCP_VERSION, 0);
  buffer.writeUInt8(PCP_OPCODE_MAP, 1);
  buffer.writeUInt32BE(options.lifetimeSeconds >>> 0, 4);
  buffer.set(clientBytes, 8);
  buffer.set(options.nonce, 24);
  buffer.writeUInt8(PCP_PROTOCOL_TCP, 36);
  buffer.writeUInt16BE(options.internalPort, 40);
  buffer.writeUInt16BE(options.suggestedExternalPort, 42);
  buffer.set(externalBytes, 44);
  return buffer;
}

/** Decodes a PCP MAP response (including a NAT-PMP v0 `UNSUPP_VERSION` fallback reply per RFC 6887 §9). */
export function decodePcpMapResponse(
  packet: Uint8Array,
  expectedNonce: Uint8Array,
): PcpMapResponse | null {
  if (packet.byteLength < 4) {
    return null;
  }
  const [version = 0, opcodeByte = 0] = packet;

  // A NAT-PMP-only router replies to a PCP v2 request with version=0 and result code 1 (UNSUPP_VERSION).
  if (version === NATPMP_VERSION && (opcodeByte & RESPONSE_FLAG_BIT) !== 0) {
    const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    return view.getUint16(2) === PCP_RESULT_UNSUPP_VERSION ? { kind: 'unsupported-version' } : null;
  }

  if (
    packet.byteLength < PCP_HEADER_LENGTH ||
    version !== PCP_VERSION ||
    opcodeByte !== (RESPONSE_FLAG_BIT | PCP_OPCODE_MAP)
  ) {
    return null;
  }

  const resultCode = packet[3] ?? 0;
  if (resultCode === PCP_RESULT_UNSUPP_VERSION) {
    return { kind: 'unsupported-version' };
  }
  if (resultCode !== PCP_RESULT_SUCCESS) {
    return { kind: 'error', message: `PCP MAP failed with result code ${resultCode}.`, resultCode };
  }
  if (packet.byteLength < PCP_MAP_REQUEST_LENGTH) {
    return null;
  }
  if (!bytesEqual(packet.subarray(24, 36), expectedNonce) || packet[36] !== PCP_PROTOCOL_TCP) {
    return null;
  }

  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  return {
    epochSeconds: view.getUint32(8),
    externalIp: extractAddressFromPcpBytes(packet.subarray(44, 60)),
    externalPort: view.getUint16(42),
    internalPort: view.getUint16(40),
    kind: 'ok',
    lifetimeSeconds: view.getUint32(4),
  };
}

/** Encodes a 2-byte NAT-PMP external IPv4 address request (RFC 6886 §3.2). */
export function encodeNatPmpExternalAddressRequest(): Buffer {
  return Buffer.from([NATPMP_VERSION, NATPMP_OPCODE_EXTERNAL_ADDRESS]);
}

/** Decodes a 12-byte NAT-PMP external IPv4 address response (RFC 6886 §3.2). */
export function decodeNatPmpExternalAddressResponse(
  packet: Uint8Array,
): NatPmpExternalAddressResponse | null {
  if (packet.byteLength < NATPMP_EXTERNAL_RESPONSE_LENGTH) {
    return null;
  }
  if (
    packet[0] !== NATPMP_VERSION ||
    packet[1] !== (RESPONSE_FLAG_BIT | NATPMP_OPCODE_EXTERNAL_ADDRESS)
  ) {
    return null;
  }
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const resultCode = view.getUint16(2);
  if (resultCode !== NATPMP_RESULT_SUCCESS) {
    return { kind: 'error', resultCode };
  }
  return {
    epochSeconds: view.getUint32(4),
    externalIp: formatIpv4Octets([
      packet[8] ?? 0,
      packet[9] ?? 0,
      packet[10] ?? 0,
      packet[11] ?? 0,
    ]),
    kind: 'ok',
  };
}

/** Encodes a 12-byte NAT-PMP TCP mapping request (RFC 6886 §3.3); set `lifetimeSeconds: 0` to unmap. */
export function encodeNatPmpTcpMapRequest(options: {
  internalPort: number;
  lifetimeSeconds: number;
  suggestedExternalPort: number;
}): Buffer {
  const buffer = Buffer.alloc(12);
  buffer.writeUInt8(NATPMP_VERSION, 0);
  buffer.writeUInt8(NATPMP_OPCODE_MAP_TCP, 1);
  buffer.writeUInt16BE(options.internalPort, 4);
  buffer.writeUInt16BE(options.suggestedExternalPort, 6);
  buffer.writeUInt32BE(options.lifetimeSeconds >>> 0, 8);
  return buffer;
}

/** Decodes a 16-byte NAT-PMP TCP mapping response (RFC 6886 §3.3). */
export function decodeNatPmpTcpMapResponse(packet: Uint8Array): NatPmpTcpMapResponse | null {
  if (packet.byteLength < NATPMP_MAP_RESPONSE_LENGTH) {
    return null;
  }
  if (packet[0] !== NATPMP_VERSION || packet[1] !== (RESPONSE_FLAG_BIT | NATPMP_OPCODE_MAP_TCP)) {
    return null;
  }
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const resultCode = view.getUint16(2);
  if (resultCode !== NATPMP_RESULT_SUCCESS) {
    return { kind: 'error', resultCode };
  }
  return {
    epochSeconds: view.getUint32(4),
    externalPort: view.getUint16(10),
    internalPort: view.getUint16(8),
    kind: 'ok',
    lifetimeSeconds: view.getUint32(12),
  };
}
