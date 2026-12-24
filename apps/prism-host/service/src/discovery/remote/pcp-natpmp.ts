import {
  decodeNatPmpExternalAddressResponse,
  decodeNatPmpTcpMapResponse,
  decodePcpMapResponse,
  encodeNatPmpExternalAddressRequest,
  encodeNatPmpTcpMapRequest,
  encodePcpMapRequest,
  PCP_NATPMP_PORT,
} from '#discovery/remote/pcp-wire';
import { createSocket } from 'node:dgram';

const DEFAULT_UDP_TIMEOUT_MS = 1000;

/** Parameters for one UDP request/response exchange with a router. */
interface UdpExchangeOptions {
  host: string;
  packet: Uint8Array;
  port: number;
  timeoutMs: number;
}

/** Injectable UDP request/response transport so tests never touch a real router. */
export type UdpExchange = (options: UdpExchangeOptions) => Promise<Uint8Array | null>;

/** Successful port mapping result returned by PCP or NAT-PMP. */
export interface GatewayPortMapping {
  externalIp: string;
  externalPort: number;
  internalPort: number;
  lifetimeSeconds: number;
  protocol: 'pcp' | 'nat-pmp';
}

/** Sends one UDP datagram to `host:port` and resolves with the first reply from `host`, or `null` on timeout. */
function sendUdpExchange(options: UdpExchangeOptions): Promise<Uint8Array | null> {
  return new Promise<Uint8Array | null>((resolve) => {
    const socket = createSocket('udp4');
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (response: Uint8Array | null): void => {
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
        // Socket may already be closed after an error.
      }
      resolve(response);
    };

    timer = setTimeout(() => {
      finish(null);
    }, options.timeoutMs);
    timer.unref();

    socket.on('error', () => {
      finish(null);
    });
    socket.on('message', (message, rinfo) => {
      if (rinfo.address === options.host) {
        finish(new Uint8Array(message));
      }
    });

    socket.bind(0, () => {
      socket.unref();
      socket.send(options.packet, options.port, options.host, (error) => {
        if (error) {
          finish(null);
        }
      });
    });
  });
}

/** Which router to ask, and how. */
interface RouterOptions {
  gatewayIp: string;
  timeoutMs?: number;
  udpExchange?: UdpExchange;
}

/** Sends `packet` to the port routers answer both PCP and NAT-PMP on; `null` if no reply came. */
function askRouter(
  { gatewayIp, timeoutMs = DEFAULT_UDP_TIMEOUT_MS, udpExchange = sendUdpExchange }: RouterOptions,
  packet: Uint8Array,
): Promise<Uint8Array | null> {
  return udpExchange({ host: gatewayIp, packet, port: PCP_NATPMP_PORT, timeoutMs });
}

/** Attempts to open or renew a TCP port mapping using PCP (RFC 6887). */
export async function requestPcpMapping(
  options: RouterOptions & {
    clientIpv4: string;
    internalPort: number;
    lifetimeSeconds: number;
    nonce: Uint8Array;
    suggestedExternalIp?: string;
    suggestedExternalPort: number;
  },
): Promise<
  | { kind: 'mapped'; mapping: GatewayPortMapping }
  | { kind: 'unsupported-version' }
  | { kind: 'unavailable'; reason: string }
> {
  const raw = await askRouter(options, encodePcpMapRequest(options));
  if (!raw) {
    return { kind: 'unavailable', reason: 'Router did not reply to PCP request.' };
  }

  const decoded = decodePcpMapResponse(raw, options.nonce);
  if (!decoded) {
    return { kind: 'unavailable', reason: 'Router returned an invalid PCP response.' };
  }
  if (decoded.kind === 'unsupported-version') {
    return { kind: 'unsupported-version' };
  }
  if (decoded.kind === 'error') {
    return { kind: 'unavailable', reason: decoded.message };
  }
  if (!decoded.externalIp || decoded.externalPort === 0) {
    return { kind: 'unavailable', reason: 'PCP response did not include an external address.' };
  }

  return {
    kind: 'mapped',
    mapping: {
      externalIp: decoded.externalIp,
      externalPort: decoded.externalPort,
      internalPort: decoded.internalPort,
      lifetimeSeconds: decoded.lifetimeSeconds,
      protocol: 'pcp',
    },
  };
}

/** Removes an active PCP TCP port mapping by sending a lifetime=0 MAP request with the same nonce. */
export async function deletePcpMapping(
  options: RouterOptions & { clientIpv4: string; internalPort: number; nonce: Uint8Array },
): Promise<void> {
  const packet = encodePcpMapRequest({
    clientIpv4: options.clientIpv4,
    internalPort: options.internalPort,
    lifetimeSeconds: 0,
    nonce: options.nonce,
    suggestedExternalPort: 0,
  });
  await askRouter(options, packet);
}

/** Attempts to query the external IPv4 address and map a TCP port using NAT-PMP (RFC 6886). */
export async function requestNatPmpMapping(
  options: RouterOptions & {
    internalPort: number;
    lifetimeSeconds: number;
    suggestedExternalPort: number;
  },
): Promise<
  { kind: 'mapped'; mapping: GatewayPortMapping } | { kind: 'unavailable'; reason: string }
> {
  const rawAddress = await askRouter(options, encodeNatPmpExternalAddressRequest());
  if (!rawAddress) {
    return {
      kind: 'unavailable',
      reason: 'Router did not reply to NAT-PMP external address request.',
    };
  }
  const addressResponse = decodeNatPmpExternalAddressResponse(rawAddress);
  if (!addressResponse || addressResponse.kind !== 'ok') {
    return { kind: 'unavailable', reason: 'Router rejected NAT-PMP external address request.' };
  }

  const rawMap = await askRouter(options, encodeNatPmpTcpMapRequest(options));
  if (!rawMap) {
    return { kind: 'unavailable', reason: 'Router did not reply to NAT-PMP mapping request.' };
  }
  const mapResponse = decodeNatPmpTcpMapResponse(rawMap);
  if (!mapResponse || mapResponse.kind !== 'ok' || mapResponse.externalPort === 0) {
    return { kind: 'unavailable', reason: 'Router rejected NAT-PMP TCP port mapping.' };
  }

  return {
    kind: 'mapped',
    mapping: {
      externalIp: addressResponse.externalIp,
      externalPort: mapResponse.externalPort,
      internalPort: mapResponse.internalPort,
      lifetimeSeconds: mapResponse.lifetimeSeconds,
      protocol: 'nat-pmp',
    },
  };
}

/** Removes an active NAT-PMP TCP port mapping by sending externalPort=0 and lifetime=0. */
export async function deleteNatPmpMapping(
  options: RouterOptions & { internalPort: number },
): Promise<void> {
  const { internalPort } = options;
  await askRouter(
    options,
    encodeNatPmpTcpMapRequest({ internalPort, lifetimeSeconds: 0, suggestedExternalPort: 0 }),
  );
}
