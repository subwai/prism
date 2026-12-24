export { truncateDnsLabel } from '#discovery/dns-names';
export {
  decodeDnsQuery,
  decodeDnsResponse,
  type DnsRecord,
  encodeDnsResponse,
  encodePtrQuery,
  PRISM_MDNS_SERVICE_TYPE,
} from '#discovery/dns-sd-codec';
export { MdnsHostBrowser } from '#discovery/mdns-browser';
export { createMdnsSocket, MDNS_PORT, MdnsMulticast } from '#discovery/mdns-multicast';
