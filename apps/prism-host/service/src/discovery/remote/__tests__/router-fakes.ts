import { ipv4ToMappedIpv6Bytes } from '#discovery/remote/ip-addresses';
import {
  NATPMP_OPCODE_EXTERNAL_ADDRESS,
  NATPMP_OPCODE_MAP_TCP,
  NATPMP_VERSION,
  PCP_OPCODE_MAP,
  PCP_PROTOCOL_TCP,
  PCP_VERSION,
} from '#discovery/remote/pcp-wire';
/* oxlint-disable no-bitwise -- Building synthetic PCP/NAT-PMP response packets in tests uses bit flags. */
import { parseIpv4Octets } from '@prism/shared';
import type { NetworkInterfaceInfo } from 'node:os';

export const TEST_PCP_NONCE = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

export const SAMPLE_IGD_XML = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <device>
    <deviceList>
      <device>
        <serviceList>
          <service>
            <serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>
            <controlURL>/ctl/IPConn</controlURL>
          </service>
        </serviceList>
      </device>
    </deviceList>
  </device>
</root>`;

export function lanInterfaces(
  extra: NetworkInterfaceInfo[] = [],
): NodeJS.Dict<NetworkInterfaceInfo[]> {
  return {
    en0: [
      {
        address: '192.168.1.42',
        cidr: '192.168.1.42/24',
        family: 'IPv4',
        internal: false,
        mac: '00:11:22:33:44:55',
        netmask: '255.255.255.0',
      },
      ...extra,
    ],
  };
}

export function ipv6Interface(address: string): NetworkInterfaceInfo {
  return {
    address,
    cidr: `${address}/64`,
    family: 'IPv6',
    internal: false,
    mac: '00:11:22:33:44:55',
    netmask: 'ffff:ffff:ffff:ffff::',
    scopeid: 0,
  };
}

export function buildPcpMapResponse(options: {
  externalIp: string;
  externalPort: number;
  internalPort: number;
  lifetimeSeconds: number;
  nonce?: Uint8Array;
  resultCode?: number;
}): Buffer {
  const mappedBytes = ipv4ToMappedIpv6Bytes(options.externalIp);
  if (!mappedBytes) {
    throw new Error(`Invalid test IPv4: ${options.externalIp}`);
  }
  const buf = Buffer.alloc(60);
  buf.writeUInt8(PCP_VERSION, 0);
  buf.writeUInt8(0x80 | PCP_OPCODE_MAP, 1);
  buf.writeUInt8(options.resultCode ?? 0, 3);
  buf.writeUInt32BE(options.lifetimeSeconds, 4);
  buf.writeUInt32BE(1234, 8);
  buf.set(options.nonce ?? TEST_PCP_NONCE, 24);
  buf.writeUInt8(PCP_PROTOCOL_TCP, 36);
  buf.writeUInt16BE(options.internalPort, 40);
  buf.writeUInt16BE(options.externalPort, 42);
  buf.set(mappedBytes, 44);
  return buf;
}

export function buildNatPmpUnsupportedVersionResponse(): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeUInt8(NATPMP_VERSION, 0);
  buf.writeUInt8(0x80 | PCP_OPCODE_MAP, 1);
  // Result code 1 = UNSUPP_VERSION per RFC 6887 §9.
  buf.writeUInt16BE(1, 2);
  buf.writeUInt32BE(500, 4);
  return buf;
}

export function buildNatPmpExternalAddressResponse(ip: string): Buffer {
  const octets = parseIpv4Octets(ip);
  if (!octets) {
    throw new Error(`Invalid test IPv4: ${ip}`);
  }
  const buf = Buffer.alloc(12);
  buf.writeUInt8(NATPMP_VERSION, 0);
  buf.writeUInt8(0x80 | NATPMP_OPCODE_EXTERNAL_ADDRESS, 1);
  buf.writeUInt16BE(0, 2);
  buf.writeUInt32BE(500, 4);
  buf.writeUInt8(octets[0], 8);
  buf.writeUInt8(octets[1], 9);
  buf.writeUInt8(octets[2], 10);
  buf.writeUInt8(octets[3], 11);
  return buf;
}

export function buildNatPmpTcpMapResponse(options: {
  externalPort: number;
  internalPort: number;
  lifetimeSeconds: number;
}): Buffer {
  const buf = Buffer.alloc(16);
  buf.writeUInt8(NATPMP_VERSION, 0);
  buf.writeUInt8(0x80 | NATPMP_OPCODE_MAP_TCP, 1);
  buf.writeUInt16BE(0, 2);
  buf.writeUInt32BE(500, 4);
  buf.writeUInt16BE(options.internalPort, 8);
  buf.writeUInt16BE(options.externalPort, 10);
  buf.writeUInt32BE(options.lifetimeSeconds, 12);
  return buf;
}
