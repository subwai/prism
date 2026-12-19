import { collectLocalNetworkAddresses } from '#discovery/local-network';
import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';

function makeIpv4(
  address: string,
  mac: string,
  options: { internal?: boolean; netmask?: string } = {},
): NetworkInterfaceInfo {
  return {
    address,
    cidr: `${address}/24`,
    family: 'IPv4',
    internal: options.internal ?? false,
    mac,
    netmask: options.netmask ?? '255.255.255.0',
  };
}

function makeIpv6(
  address: string,
  mac: string,
  options: { internal?: boolean } = {},
): NetworkInterfaceInfo {
  return {
    address,
    cidr: `${address}/64`,
    family: 'IPv6',
    internal: options.internal ?? false,
    mac,
    netmask: 'ffff:ffff:ffff:ffff::',
    scopeid: 0,
  };
}

describe('collectLocalNetworkAddresses', () => {
  it('filters out virtual adapters, internal interfaces, and link-local IPv4 while preferring wired Ethernet MAC', () => {
    const result = collectLocalNetworkAddresses({
      Ethernet: [
        makeIpv4('192.168.1.42', 'A8-A1-59-11-22-33'),
        makeIpv6('fe80::1', 'a8:a1:59:11:22:33'),
      ],
      Loopback: [makeIpv4('127.0.0.1', '00:00:00:00:00:00', { internal: true })],
      Tailscale: [makeIpv4('100.64.1.5', '02:00:00:00:00:01')],
      'Wi-Fi': [makeIpv4('192.168.1.50', '11:22:33:44:55:66')],
      docker0: [makeIpv4('172.17.0.1', '02:42:ac:11:00:01')],
      'vEthernet (WSL)': [makeIpv4('172.24.0.1', '00:15:5d:aa:bb:cc')],
    });

    expect(result.ipv4Addresses).toEqual(['192.168.1.42', '192.168.1.50']);
    expect(result.ipv6Addresses).toEqual(['fe80::1']);
    expect(result.lanMacAddress).toBe('a8:a1:59:11:22:33');
  });

  it('ignores zero MACs, broadcast MACs, and malformed MACs and falls back to the next valid physical interface', () => {
    const result = collectLocalNetworkAddresses({
      Ethernet: [makeIpv4('192.168.1.42', '00:00:00:00:00:00')],
      'Ethernet 2': [makeIpv4('192.168.1.43', 'ff:ff:ff:ff:ff:ff')],
      'Ethernet 3': [makeIpv4('169.254.12.34', 'aa:bb:cc:dd:ee:01')],
      'Wi-Fi': [makeIpv4('192.168.1.50', 'AA:BB:CC:DD:EE:FF')],
    });

    expect(result.ipv4Addresses).toEqual(['192.168.1.42', '192.168.1.43', '192.168.1.50']);
    expect(result.lanMacAddress).toBe('aa:bb:cc:dd:ee:ff');
  });

  it('returns null lanMacAddress when only virtual or invalid-MAC interfaces exist', () => {
    const result = collectLocalNetworkAddresses({
      docker0: [makeIpv4('172.17.0.1', '02:42:ac:11:00:01')],
      utun0: [makeIpv4('10.8.0.2', '00:00:00:00:00:00')],
      'vEthernet (Default Switch)': [makeIpv4('172.29.16.1', '00:15:5d:12:34:56')],
    });

    // IPv4 addresses still fall back to available non-internal interfaces for mDNS,
    // while lanMacAddress stays null because virtual adapters cannot be woken via WoL.
    expect(result.ipv4Addresses).toEqual(['172.17.0.1', '10.8.0.2', '172.29.16.1']);
    expect(result.lanMacAddress).toBeNull();
  });
});
