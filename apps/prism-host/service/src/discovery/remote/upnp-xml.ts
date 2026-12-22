import { isLocalRouterUrl } from '#discovery/remote/ip-addresses';

/** Standard IPv4 multicast address and UDP port for UPnP SSDP discovery. */
export const SSDP_MULTICAST_ADDRESS = '239.255.255.250';
export const SSDP_PORT = 1900;

/** UPnP IGD service types supporting `AddPortMapping`, `DeletePortMapping`, and `GetExternalIPAddress`. */
const IGD_SERVICE_TYPES = [
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANPPPConnection:1',
] as const;

export const SSDP_SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
] as const;

/** Resolved UPnP IGD control endpoint found in a router's XML device description. */
export interface UpnpIgdService {
  controlUrl: string;
  serviceType: string;
}

/** Builds an SSDP `M-SEARCH` multicast discovery datagram for one UPnP search target. */
export function buildSsdpSearchPacket(searchTarget: string, mxSeconds = 2): Buffer {
  const lines = [
    'M-SEARCH * HTTP/1.1',
    `HOST: ${SSDP_MULTICAST_ADDRESS}:${SSDP_PORT}`,
    'MAN: "ssdp:discover"',
    `MX: ${mxSeconds}`,
    `ST: ${searchTarget}`,
    '',
    '',
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8');
}

/** Extracts and validates the local router `LOCATION:` URL from an SSDP response message. */
export function parseSsdpLocation(responseText: string): string | null {
  for (const line of responseText.split(/\r?\n/u)) {
    const match = /^location\s*:\s*(?<url>.+)$/iu.exec(line.trim());
    const candidate = match?.groups?.url?.trim();
    if (candidate) {
      return isLocalRouterUrl(candidate) ? candidate : null;
    }
  }
  return null;
}

function readXmlTagText(xml: string, tagName: string): string | null {
  const pattern = new RegExp(
    `<(?:[a-zA-Z0-9_-]+:)?${tagName}\\b[^>]*>(?<content>[\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${tagName}>`,
    'iu',
  );
  const content = pattern.exec(xml)?.groups?.content?.trim();
  return content && content.length > 0 ? content : null;
}

function escapeXmlValue(value: string | number): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/**
 * Parses a UPnP IGD XML description document and returns the highest-priority WAN port-mapping
 * service's resolved control URL, or `null` if none is present or the URL is not local.
 */
export function parseIgdControlService(xml: string, locationUrl: string): UpnpIgdService | null {
  const urlBase = readXmlTagText(xml, 'URLBase') ?? locationUrl;
  const serviceMatches = xml.matchAll(/<service\b[^>]*>(?<block>[\s\S]*?)<\/service>/giu);
  const foundByType = new Map<string, string>();

  for (const match of serviceMatches) {
    const block = match.groups?.block ?? '';
    const serviceType = readXmlTagText(block, 'serviceType');
    const controlUrlRaw = readXmlTagText(block, 'controlURL');
    if (!serviceType || !controlUrlRaw) {
      continue;
    }
    try {
      const resolved = new URL(controlUrlRaw, urlBase).toString();
      if (isLocalRouterUrl(resolved)) {
        foundByType.set(serviceType, resolved);
      }
    } catch {
      // Skip malformed control URLs.
    }
  }

  for (const preferred of IGD_SERVICE_TYPES) {
    const controlUrl = foundByType.get(preferred);
    if (controlUrl) {
      return { controlUrl, serviceType: preferred };
    }
  }
  return null;
}

/** Builds a SOAP 1.1 XML envelope for a UPnP IGD control action. */
export function buildSoapEnvelope(
  serviceType: string,
  action: string,
  args: Record<string, string | number>,
): string {
  const argXml = Object.entries(args)
    .map(([key, value]) => `<${key}>${escapeXmlValue(value)}</${key}>`)
    .join('');
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
    's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
    '<s:Body>' +
    `<u:${action} xmlns:u="${escapeXmlValue(serviceType)}">${argXml}</u:${action}>` +
    '</s:Body>' +
    '</s:Envelope>'
  );
}

/** Extracts `<NewExternalIPAddress>` from a UPnP `GetExternalIPAddressResponse` SOAP body. */
export function parseSoapExternalIp(xml: string): string | null {
  return readXmlTagText(xml, 'NewExternalIPAddress');
}

/** Extracts the numeric UPnP `<errorCode>` from a SOAP Fault body, or `null` if absent. */
export function parseSoapErrorCode(xml: string): number | null {
  const raw = readXmlTagText(xml, 'errorCode');
  return raw && /^\d+$/u.test(raw) ? Number(raw) : null;
}
