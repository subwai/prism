import {
  detectDefaultGateway,
  parseLinuxProcNetRoute,
  parseMacRouteOutput,
  parseWindowsRouteOutput,
} from '#discovery/remote/gateway';
import {
  classifyIpv4Address,
  collectGlobalIpv6Addresses,
  extractAddressFromPcpBytes,
  formatIpv6Bytes,
  ipv4ToMappedIpv6Bytes,
  isGlobalUnicastIpv6,
  isLocalRouterUrl,
  selectLocalIpv4Address,
} from '#discovery/remote/ip-addresses';
import { parseIpv6Bytes } from '@prism/shared';
import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';

function makeInterface(
  overrides: Partial<NetworkInterfaceInfo> & { address: string; family: 'IPv4' | 'IPv6' },
): NetworkInterfaceInfo {
  if (overrides.family === 'IPv4') {
    return {
      address: overrides.address,
      cidr: overrides.cidr ?? `${overrides.address}/24`,
      family: 'IPv4',
      internal: overrides.internal ?? false,
      mac: overrides.mac ?? '00:11:22:33:44:55',
      netmask: overrides.netmask ?? '255.255.255.0',
    };
  }
  return {
    address: overrides.address,
    cidr: overrides.cidr ?? `${overrides.address}/64`,
    family: 'IPv6',
    internal: overrides.internal ?? false,
    mac: overrides.mac ?? '00:11:22:33:44:55',
    netmask: overrides.netmask ?? 'ffff:ffff:ffff:ffff::',
    scopeid: 0,
  };
}

describe('IP address classification, global IPv6 detection, and gateway parsing', () => {
  it('classifies public, CGNAT, private, and invalid IPv4 addresses', () => {
    expect(classifyIpv4Address('203.0.113.10')).toBe('public');
    expect(classifyIpv4Address('198.51.100.25')).toBe('public');
    expect(classifyIpv4Address('100.63.255.255')).toBe('public');
    expect(classifyIpv4Address('100.128.0.1')).toBe('public');

    // RFC 6598 CGNAT range 100.64.0.0/10
    expect(classifyIpv4Address('100.64.0.1')).toBe('cgnat');
    expect(classifyIpv4Address('100.100.42.9')).toBe('cgnat');
    expect(classifyIpv4Address('100.127.255.254')).toBe('cgnat');

    // RFC 1918 private and special-purpose ranges
    expect(classifyIpv4Address('10.0.0.1')).toBe('private');
    expect(classifyIpv4Address('172.16.0.1')).toBe('private');
    expect(classifyIpv4Address('172.31.255.254')).toBe('private');
    expect(classifyIpv4Address('192.168.1.1')).toBe('private');
    expect(classifyIpv4Address('127.0.0.1')).toBe('private');
    expect(classifyIpv4Address('169.254.10.20')).toBe('private');
    expect(classifyIpv4Address('0.0.0.0')).toBe('private');
    expect(classifyIpv4Address('224.0.0.251')).toBe('private');

    expect(classifyIpv4Address('172.32.0.1')).toBe('public');
    expect(classifyIpv4Address('999.1.1.1')).toBe('invalid');
    expect(classifyIpv4Address('01.2.3.4')).toBe('invalid');
    expect(classifyIpv4Address('not-an-ip')).toBe('invalid');
  });

  it('parses and formats IPv6 literals, PCP IPv4-mapped bytes, and global IPv6 interfaces', () => {
    const parsed = parseIpv6Bytes('2001:0db8:0000:0000:0000:0000:0000:0001');
    expect(parsed).not.toBeNull();
    if (!parsed) {
      return;
    }
    expect(formatIpv6Bytes(parsed)).toBe('2001:db8::1');

    const mapped = ipv4ToMappedIpv6Bytes('203.0.113.42');
    expect(mapped).not.toBeNull();
    if (!mapped) {
      return;
    }
    expect(extractAddressFromPcpBytes(mapped)).toBe('203.0.113.42');
    expect(extractAddressFromPcpBytes(new Uint8Array(16))).toBeNull();
    expect(extractAddressFromPcpBytes(parsed)).toBe('2001:db8::1');

    expect(isGlobalUnicastIpv6('2001:db8::1')).toBe(true);
    expect(isGlobalUnicastIpv6('2606:4700:4700::1111')).toBe(true);
    expect(isGlobalUnicastIpv6('fe80::1')).toBe(false);
    expect(isGlobalUnicastIpv6('fe80::1%en0')).toBe(false);
    expect(isGlobalUnicastIpv6('fc00::1')).toBe(false);
    expect(isGlobalUnicastIpv6('fd12:3456:789a::1')).toBe(false);
    expect(isGlobalUnicastIpv6('::1')).toBe(false);
    expect(isGlobalUnicastIpv6('ff02::1')).toBe(false);
    expect(isGlobalUnicastIpv6('::ffff:203.0.113.10')).toBe(false);

    const globals = collectGlobalIpv6Addresses({
      en0: [
        makeInterface({ address: 'fe80::1234', family: 'IPv6' }),
        makeInterface({ address: 'fd00::55', family: 'IPv6' }),
        makeInterface({ address: '2001:0db8:0000::0042', family: 'IPv6' }),
        makeInterface({ address: '2001:db8::42', family: 'IPv6' }),
      ],
      lo0: [makeInterface({ address: '2001:db8::99', family: 'IPv6', internal: true })],
    });
    expect(globals).toEqual(['2001:db8::42']);
  });

  it('selects the LAN IPv4 address matching the gateway subnet and restricts SSDP URLs to local routers', () => {
    const localIp = selectLocalIpv4Address('192.168.50.1', {
      en0: [makeInterface({ address: '10.0.0.15', family: 'IPv4', netmask: '255.255.255.0' })],
      en1: [makeInterface({ address: '192.168.50.20', family: 'IPv4', netmask: '255.255.255.0' })],
    });
    expect(localIp).toBe('192.168.50.20');

    expect(isLocalRouterUrl('http://192.168.1.1:5000/rootDesc.xml')).toBe(true);
    expect(isLocalRouterUrl('http://10.0.0.1:49152/igd.xml')).toBe(true);
    expect(isLocalRouterUrl('http://172.16.0.1:5000/igd.xml')).toBe(true);
    expect(isLocalRouterUrl('http://100.64.0.1:5000/igd.xml')).toBe(true);
    expect(isLocalRouterUrl('http://[fe80::1]:5000/igd.xml')).toBe(true);
    expect(isLocalRouterUrl('http://[fd00::1]:5000/igd.xml')).toBe(true);
    // Reject loopback, cloud metadata link-local IPv4, unspecified, multicast, public, and non-HTTP.
    expect(isLocalRouterUrl('http://127.0.0.1:5000/igd.xml')).toBe(false);
    expect(isLocalRouterUrl('http://[::1]:5000/igd.xml')).toBe(false);
    expect(isLocalRouterUrl('http://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(isLocalRouterUrl('http://0.0.0.0:5000/igd.xml')).toBe(false);
    expect(isLocalRouterUrl('http://224.0.0.251:5000/igd.xml')).toBe(false);
    expect(isLocalRouterUrl('http://203.0.113.10/evil.xml')).toBe(false);
    expect(isLocalRouterUrl('file:///etc/passwd')).toBe(false);
  });

  it('parses Linux, macOS, and Windows default gateway tables cleanly', async () => {
    const linuxTable = [
      'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask',
      'eth0\t00000000\t0101A8C0\t0003\t0\t0\t100\t00000000',
      'eth0\t0001A8C0\t00000000\t0001\t0\t0\t100\t00FFFFFF',
    ].join('\n');
    expect(parseLinuxProcNetRoute(linuxTable, 'LE')).toBe('192.168.1.1');
    expect(parseLinuxProcNetRoute(linuxTable, 'BE')).toBe('1.1.168.192');

    const macOutput = [
      '   route to: default',
      'destination: default',
      '       mask: default',
      '    gateway: 192.168.50.1',
      '  interface: en0',
    ].join('\n');
    expect(parseMacRouteOutput(macOutput)).toBe('192.168.50.1');

    const windowsOutput = [
      'IPv4 Route Table',
      '===========================================================================',
      'Active Routes:',
      'Network Destination        Netmask          Gateway       Interface  Metric',
      '          0.0.0.0          0.0.0.0      10.0.0.1      10.0.0.42     25',
    ].join('\r\n');
    expect(parseWindowsRouteOutput(windowsOutput)).toBe('10.0.0.1');

    expect(
      await detectDefaultGateway({
        platform: 'linux',
        readTextFile: () => Promise.resolve(linuxTable),
      }),
    ).toBe('192.168.1.1');
    expect(
      await detectDefaultGateway({
        execCommand: () => Promise.resolve(macOutput),
        platform: 'darwin',
      }),
    ).toBe('192.168.50.1');
    expect(
      await detectDefaultGateway({
        execCommand: () => Promise.resolve(windowsOutput),
        platform: 'win32',
      }),
    ).toBe('10.0.0.1');
    expect(
      await detectDefaultGateway({
        execCommand: () => Promise.reject(new Error('route unavailable')),
        platform: 'darwin',
      }),
    ).toBeNull();
  });
});
