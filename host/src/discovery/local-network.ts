import { normalizeMacAddress } from '@prism/sync';
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';

const VIRTUAL_ADAPTER_PATTERN =
  /^(?:lo\d*|utun\d*|tun\d*|tap\d*|wg\d*|docker\d*|br-|veth|virbr|vmnet|vboxnet|bridge\d*|awdl\d*|llw\d*|anpi\d*|ap\d*|tailscale)|vethernet|hyper-v|\bwsl\b|virtualbox|vmware|wireguard|nordlynx|zerotier|hamachi|openvpn|npcap|loopback|teredo|isatap|bluetooth/iu;
const WIRED_ETHERNET_PATTERN = /^(?:eth\d|enp\d|eno\d|ens\d|em\d|en0$)|ethernet/iu;
const WIRELESS_PATTERN = /wi-?fi|wlan|wireless/iu;

/** Local LAN IPv4/IPv6 addresses and primary LAN hardware MAC address of this machine. */
export interface LocalNetworkAddresses {
  /** Active non-internal IPv4 addresses (virtual adapters excluded when real LAN NICs exist). */
  ipv4Addresses: string[];
  /** Active non-internal IPv6 addresses. */
  ipv6Addresses: string[];
  /** Normalized lowercase MAC address (`xx:xx:xx:xx:xx:xx`) of the primary active IPv4 LAN NIC, or `null`. */
  lanMacAddress: string | null;
}

interface Ipv4Candidate {
  address: string;
  isPrivateLan: boolean;
  isWiredEthernet: boolean;
  macAddress: string | null;
}

function isVirtualAdapterName(name: string): boolean {
  return VIRTUAL_ADAPTER_PATTERN.test(name.trim());
}

function isLinkLocalIpv4(address: string): boolean {
  return address.startsWith('169.254.');
}

function isPrivateLanIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  const [first = -1, second = -1] = parts;
  if (parts.length !== 4) {
    return false;
  }
  return (
    first === 10 ||
    (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31)
  );
}

function isWiredEthernetName(name: string): boolean {
  const trimmed = name.trim();
  return WIRED_ETHERNET_PATTERN.test(trimmed) && !WIRELESS_PATTERN.test(trimmed);
}

function selectPrimaryLanMac(candidates: readonly Ipv4Candidate[]): string | null {
  const withValidMac = candidates.filter(
    (candidate): candidate is Ipv4Candidate & { macAddress: string } =>
      candidate.macAddress !== null,
  );
  if (withValidMac.length === 0) {
    return null;
  }

  // Prefer wired Ethernet on a private LAN (Wake-on-LAN normally requires wired Ethernet).
  const preferred =
    withValidMac.find((candidate) => candidate.isWiredEthernet && candidate.isPrivateLan) ??
    withValidMac.find((candidate) => candidate.isWiredEthernet) ??
    withValidMac.find((candidate) => candidate.isPrivateLan) ??
    withValidMac[0];
  return preferred?.macAddress ?? null;
}

/**
 * Collects non-internal IPv4/IPv6 addresses and the primary LAN MAC address from active network
 * interfaces, filtering out virtual adapters (WSL, Hyper-V, Docker, VPNs) and invalid MACs.
 */
export function collectLocalNetworkAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): LocalNetworkAddresses {
  const allIpv4: string[] = [];
  const physicalCandidates: Ipv4Candidate[] = [];
  const ipv6Addresses: string[] = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) {
      continue;
    }
    const isVirtual = isVirtualAdapterName(name);
    const isWiredEthernet = !isVirtual && isWiredEthernetName(name);

    for (const entry of entries) {
      if (entry.internal) {
        continue;
      }
      if (entry.family === 'IPv4') {
        if (!allIpv4.includes(entry.address)) {
          allIpv4.push(entry.address);
        }
        if (!isVirtual && !isLinkLocalIpv4(entry.address)) {
          physicalCandidates.push({
            address: entry.address,
            isPrivateLan: isPrivateLanIpv4(entry.address),
            isWiredEthernet,
            macAddress: normalizeMacAddress(entry.mac),
          });
        }
      } else if (entry.family === 'IPv6' && !ipv6Addresses.includes(entry.address)) {
        ipv6Addresses.push(entry.address);
      }
    }
  }

  const physicalIpv4 = [...new Set(physicalCandidates.map((candidate) => candidate.address))];
  const ipv4Addresses = physicalIpv4.length > 0 ? physicalIpv4 : allIpv4;
  const lanMacAddress = selectPrimaryLanMac(physicalCandidates);

  return { ipv4Addresses, ipv6Addresses, lanMacAddress };
}
