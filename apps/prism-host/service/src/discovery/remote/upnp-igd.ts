import {
  buildSoapEnvelope,
  buildSsdpSearchPacket,
  parseIgdControlService,
  parseSoapErrorCode,
  parseSoapExternalIp,
  parseSsdpLocation,
  SSDP_MULTICAST_ADDRESS,
  SSDP_PORT,
  SSDP_SEARCH_TARGETS,
  type UpnpIgdService,
} from '#discovery/remote/upnp-xml';
import { createSocket } from 'node:dgram';
import { request as httpRequestNode } from 'node:http';
import { request as httpsRequestNode } from 'node:https';

/** UPnP error code 725 means the router only allows permanent (`NewLeaseDuration=0`) port mappings. */
const UPNP_ERROR_ONLY_PERMANENT_LEASES = 725;
const MAX_XML_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_SSDP_TIMEOUT_MS = 1500;
const DEFAULT_HTTP_TIMEOUT_MS = 3000;

/** Injectable SSDP multicast search transport for deterministic unit tests. */
export type SsdpSearchTransport = (
  packets: readonly Uint8Array[],
  timeoutMs: number,
) => Promise<readonly string[]>;

/** Injectable HTTP request transport for UPnP XML description and SOAP actions. */
export type HttpRequestTransport = (options: {
  body?: string;
  headers?: Record<string, string>;
  method: 'GET' | 'POST';
  timeoutMs: number;
  url: string;
}) => Promise<{ body: string; status: number }>;

export interface UpnpTransports {
  httpRequest?: HttpRequestTransport;
  httpTimeoutMs?: number;
  ssdpSearch?: SsdpSearchTransport;
  ssdpTimeoutMs?: number;
}

/** Sends SSDP M-SEARCH multicast datagrams over UDP and collects responses until `timeoutMs`. */
function sendSsdpSearch(
  packets: readonly Uint8Array[],
  timeoutMs: number,
): Promise<readonly string[]> {
  return new Promise<readonly string[]>((resolve) => {
    const socket = createSocket({ reuseAddr: true, type: 'udp4' });
    const responses: string[] = [];
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      try {
        socket.close();
      } catch {
        // Ignore already-closed socket errors.
      }
      resolve(responses);
    };

    timer = setTimeout(finish, timeoutMs);
    timer.unref();

    socket.on('error', finish);
    socket.on('message', (message) => {
      responses.push(message.toString('utf8'));
    });

    socket.bind(0, () => {
      socket.unref();
      for (const packet of packets) {
        socket.send(packet, SSDP_PORT, SSDP_MULTICAST_ADDRESS, () => {
          // Ignore individual send failures; timeout collects any replies received.
        });
      }
    });
  });
}

/** Sends one bounded HTTP(S) request to a local router for UPnP XML or SOAP. */
function sendRouterHttpRequest(options: {
  body?: string;
  headers?: Record<string, string>;
  method: 'GET' | 'POST';
  timeoutMs: number;
  url: string;
}): Promise<{ body: string; status: number }> {
  return new Promise<{ body: string; status: number }>((resolve, reject) => {
    const parsed = new URL(options.url);
    const requestFn = parsed.protocol === 'https:' ? httpsRequestNode : httpRequestNode;
    const bodyBuffer = options.body === undefined ? undefined : Buffer.from(options.body, 'utf8');
    const headers: Record<string, string> = { ...options.headers };
    if (bodyBuffer) {
      headers['Content-Length'] = String(bodyBuffer.byteLength);
    }

    const req = requestFn(
      parsed,
      { headers, method: options.method, timeout: options.timeoutMs },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.byteLength;
          if (totalBytes > MAX_XML_RESPONSE_BYTES) {
            req.destroy(new Error('UPnP router response exceeded maximum allowed size.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({ body: Buffer.concat(chunks).toString('utf8'), status: res.statusCode ?? 0 });
        });
        res.on('error', reject);
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('UPnP router HTTP request timed out.'));
    });
    req.on('error', reject);
    if (bodyBuffer) {
      req.write(bodyBuffer);
    }
    req.end();
  });
}

function callSoapAction(
  service: UpnpIgdService,
  action: string,
  args: Record<string, string | number>,
  transports: UpnpTransports,
): Promise<{ body: string; status: number }> {
  const httpRequest = transports.httpRequest ?? sendRouterHttpRequest;
  return httpRequest({
    body: buildSoapEnvelope(service.serviceType, action, args),
    headers: {
      'Content-Type': 'text/xml; charset="utf-8"',
      SOAPAction: `"${service.serviceType}#${action}"`,
    },
    method: 'POST',
    timeoutMs: transports.httpTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS,
    url: service.controlUrl,
  });
}

/** Discovers the first responsive UPnP Internet Gateway Device (IGD) service on the LAN. */
export async function discoverUpnpGateway(
  transports: UpnpTransports = {},
): Promise<UpnpIgdService | null> {
  const ssdpSearch = transports.ssdpSearch ?? sendSsdpSearch;
  const httpRequest = transports.httpRequest ?? sendRouterHttpRequest;
  const packets = SSDP_SEARCH_TARGETS.map((target) => buildSsdpSearchPacket(target));
  const rawResponses = await ssdpSearch(
    packets,
    transports.ssdpTimeoutMs ?? DEFAULT_SSDP_TIMEOUT_MS,
  );

  const locations = new Set<string>();
  for (const response of rawResponses) {
    const location = parseSsdpLocation(response);
    if (location) {
      locations.add(location);
    }
  }

  for (const location of locations) {
    try {
      const description = await httpRequest({
        method: 'GET',
        timeoutMs: transports.httpTimeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS,
        url: location,
      });
      if (description.status >= 200 && description.status < 300) {
        const service = parseIgdControlService(description.body, location);
        if (service) {
          return service;
        }
      }
    } catch {
      // Try the next SSDP location if one router URL failed.
    }
  }
  return null;
}

/** Queries the router's external IPv4 address via UPnP `GetExternalIPAddress`. */
export async function getUpnpExternalIp(
  service: UpnpIgdService,
  transports: UpnpTransports = {},
): Promise<string | null> {
  try {
    const response = await callSoapAction(service, 'GetExternalIPAddress', {}, transports);
    if (response.status < 200 || response.status >= 300) {
      return null;
    }
    return parseSoapExternalIp(response.body);
  } catch {
    return null;
  }
}

/**
 * Adds or renews a TCP port mapping on a UPnP IGD router. If the router only supports permanent
 * leases (UPnP error code 725), retries once with `NewLeaseDuration=0`.
 */
export async function addUpnpPortMapping(
  service: UpnpIgdService,
  options: {
    description?: string;
    externalPort: number;
    internalClient: string;
    internalPort: number;
    leaseDurationSeconds: number;
  },
  transports: UpnpTransports = {},
): Promise<{ externalPort: number; leaseDurationSeconds: number } | null> {
  const submit = (leaseDurationSeconds: number) =>
    callSoapAction(
      service,
      'AddPortMapping',
      {
        NewEnabled: 1,
        NewExternalPort: options.externalPort,
        NewInternalClient: options.internalClient,
        NewInternalPort: options.internalPort,
        NewLeaseDuration: leaseDurationSeconds,
        NewPortMappingDescription: options.description ?? 'Prism Host',
        NewProtocol: 'TCP',
        NewRemoteHost: '',
      },
      transports,
    );

  try {
    const first = await submit(options.leaseDurationSeconds);
    if (first.status >= 200 && first.status < 300) {
      return {
        externalPort: options.externalPort,
        leaseDurationSeconds: options.leaseDurationSeconds,
      };
    }
    if (
      options.leaseDurationSeconds > 0 &&
      parseSoapErrorCode(first.body) === UPNP_ERROR_ONLY_PERMANENT_LEASES
    ) {
      const permanent = await submit(0);
      if (permanent.status >= 200 && permanent.status < 300) {
        return { externalPort: options.externalPort, leaseDurationSeconds: 0 };
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Removes a previously added TCP port mapping on a UPnP IGD router. */
export async function deleteUpnpPortMapping(
  service: UpnpIgdService,
  externalPort: number,
  transports: UpnpTransports = {},
): Promise<void> {
  try {
    await callSoapAction(
      service,
      'DeletePortMapping',
      { NewExternalPort: externalPort, NewProtocol: 'TCP', NewRemoteHost: '' },
      transports,
    );
  } catch {
    // Best-effort cleanup on shutdown or ownership reset.
  }
}
