import { classifyIpv4Address, selectLocalIpv4Address } from '#discovery/remote/ip-addresses';
import {
  deleteNatPmpMapping,
  deletePcpMapping,
  type GatewayPortMapping,
  requestNatPmpMapping,
  requestPcpMapping,
  type UdpExchange,
} from '#discovery/remote/pcp-natpmp';
import type { PortMappingProtocol } from '#discovery/remote/reachability';
import {
  addUpnpPortMapping,
  deleteUpnpPortMapping,
  discoverUpnpGateway,
  getUpnpExternalIp,
  type UpnpTransports,
} from '#discovery/remote/upnp-igd';
import type { UpnpIgdService } from '#discovery/remote/upnp-xml';
import { debug, errorMessage } from '@prism/shared';
import type { NetworkInterfaceInfo } from 'node:os';

const log = debug('host:remote-access');

/** Active router mapping state needed to renew or unmap cleanly on shutdown or ownership reset. */
export type ActiveRouterMapping =
  | { clientIpv4: string; externalPort: number; gatewayIp: string; kind: 'pcp'; nonce: Uint8Array }
  | { externalPort: number; gatewayIp: string; kind: 'nat-pmp' }
  | { externalPort: number; kind: 'upnp'; service: UpnpIgdService };

/** Result of one PCP -> NAT-PMP -> UPnP IGD mapping attempt against the local router. */
export type RouterAttemptOutcome =
  | {
      active: ActiveRouterMapping;
      externalAddress: string;
      externalPort: number;
      kind: 'mapped';
      lifetimeSeconds: number;
      protocol: PortMappingProtocol;
    }
  | { kind: 'non-public-ipv4'; reason: 'cgnat' | 'private-wan'; reportedAddress: string }
  | { kind: 'unavailable'; reason: string };

export interface RouterProtocolContext {
  activeMapping: ActiveRouterMapping | null;
  cachedUpnpService: UpnpIgdService | null;
  detectGateway: () => Promise<string | null>;
  internalPort: number;
  leaseSeconds: number;
  pcpNonce: Uint8Array;
  requestTimeoutMs?: number;
  udpExchange?: UdpExchange;
  upnpTransports: UpnpTransports;
}

/** Formats an external IP and port into the `publicAddress` string reported by `GET /api/v1/status`. */
export function formatPublicAddress(
  externalAddress: string,
  externalPort: number,
  internalPort: number,
): string {
  if (externalPort === internalPort) {
    return externalAddress;
  }
  return externalAddress.includes(':')
    ? `[${externalAddress}]:${externalPort}`
    : `${externalAddress}:${externalPort}`;
}

/** Removes an active router port mapping cleanly, ignoring network errors during shutdown. */
export async function deleteActiveRouterMapping(
  mapping: ActiveRouterMapping,
  options: {
    internalPort: number;
    requestTimeoutMs?: number;
    udpExchange?: UdpExchange;
    upnpTransports: UpnpTransports;
  },
): Promise<void> {
  const common = {
    internalPort: options.internalPort,
    timeoutMs: options.requestTimeoutMs,
    udpExchange: options.udpExchange,
  };
  try {
    switch (mapping.kind) {
      case 'pcp': {
        await deletePcpMapping({
          ...common,
          clientIpv4: mapping.clientIpv4,
          gatewayIp: mapping.gatewayIp,
          nonce: mapping.nonce,
        });
        break;
      }
      case 'nat-pmp': {
        await deleteNatPmpMapping({ ...common, gatewayIp: mapping.gatewayIp });
        break;
      }
      case 'upnp': {
        await deleteUpnpPortMapping(mapping.service, mapping.externalPort, options.upnpTransports);
        break;
      }
      // No default
    }
  } catch (error) {
    log('failed to remove %s port mapping: %s', mapping.kind, errorMessage(error));
  }
}

function nonPublicIpv4Outcome(
  externalIp: string,
  ipv4Kind: 'cgnat' | 'private' | 'invalid',
): RouterAttemptOutcome | null {
  return ipv4Kind === 'invalid'
    ? null
    : {
        kind: 'non-public-ipv4',
        reason: ipv4Kind === 'cgnat' ? 'cgnat' : 'private-wan',
        reportedAddress: externalIp,
      };
}

async function evaluateGatewayMapping(
  mapping: GatewayPortMapping,
  active: ActiveRouterMapping,
  context: RouterProtocolContext,
): Promise<RouterAttemptOutcome | null> {
  const ipv4Kind = classifyIpv4Address(mapping.externalIp);
  if (ipv4Kind !== 'public') {
    await deleteActiveRouterMapping(active, context);
    return nonPublicIpv4Outcome(mapping.externalIp, ipv4Kind);
  }
  return {
    active,
    externalAddress: mapping.externalIp,
    externalPort: mapping.externalPort,
    kind: 'mapped',
    lifetimeSeconds: mapping.lifetimeSeconds,
    protocol: mapping.protocol,
  };
}

async function tryPcp(
  context: RouterProtocolContext,
  gatewayIp: string,
  localIpv4: string,
): Promise<RouterAttemptOutcome | null> {
  const suggestedExternalPort =
    context.activeMapping?.kind === 'pcp'
      ? context.activeMapping.externalPort
      : context.internalPort;
  const response = await requestPcpMapping({
    clientIpv4: localIpv4,
    gatewayIp,
    internalPort: context.internalPort,
    lifetimeSeconds: context.leaseSeconds,
    nonce: context.pcpNonce,
    suggestedExternalPort,
    timeoutMs: context.requestTimeoutMs,
    udpExchange: context.udpExchange,
  });
  if (response.kind !== 'mapped') {
    return null;
  }
  const active: ActiveRouterMapping = {
    clientIpv4: localIpv4,
    externalPort: response.mapping.externalPort,
    gatewayIp,
    kind: 'pcp',
    nonce: context.pcpNonce,
  };
  return evaluateGatewayMapping(response.mapping, active, context);
}

async function tryNatPmp(
  context: RouterProtocolContext,
  gatewayIp: string,
): Promise<RouterAttemptOutcome | null> {
  const suggestedExternalPort =
    context.activeMapping?.kind === 'nat-pmp'
      ? context.activeMapping.externalPort
      : context.internalPort;
  const response = await requestNatPmpMapping({
    gatewayIp,
    internalPort: context.internalPort,
    lifetimeSeconds: context.leaseSeconds,
    suggestedExternalPort,
    timeoutMs: context.requestTimeoutMs,
    udpExchange: context.udpExchange,
  });
  if (response.kind !== 'mapped') {
    return null;
  }
  return evaluateGatewayMapping(
    response.mapping,
    { externalPort: response.mapping.externalPort, gatewayIp, kind: 'nat-pmp' },
    context,
  );
}

async function resolveUpnpExternalIp(
  context: RouterProtocolContext,
): Promise<{ externalIp: string; service: UpnpIgdService } | null> {
  let service = context.cachedUpnpService ?? (await discoverUpnpGateway(context.upnpTransports));
  if (!service) {
    return null;
  }
  let externalIp = await getUpnpExternalIp(service, context.upnpTransports);
  if (!externalIp && context.cachedUpnpService) {
    service = await discoverUpnpGateway(context.upnpTransports);
    externalIp = service ? await getUpnpExternalIp(service, context.upnpTransports) : null;
  }
  return service && externalIp ? { externalIp, service } : null;
}

async function tryUpnp(
  context: RouterProtocolContext,
  localIpv4: string,
): Promise<{ outcome: RouterAttemptOutcome | null; service: UpnpIgdService | null }> {
  const resolved = await resolveUpnpExternalIp(context);
  if (!resolved) {
    return { outcome: null, service: null };
  }
  const { externalIp, service } = resolved;
  const ipv4Kind = classifyIpv4Address(externalIp);
  if (ipv4Kind !== 'public') {
    return {
      outcome: nonPublicIpv4Outcome(externalIp, ipv4Kind),
      service: ipv4Kind === 'invalid' ? null : service,
    };
  }
  const mapped = await addUpnpPortMapping(
    service,
    {
      externalPort: context.internalPort,
      internalClient: localIpv4,
      internalPort: context.internalPort,
      leaseDurationSeconds: context.leaseSeconds,
    },
    context.upnpTransports,
  );
  if (!mapped) {
    return { outcome: null, service: null };
  }
  return {
    outcome: {
      active: { externalPort: mapped.externalPort, kind: 'upnp', service },
      externalAddress: externalIp,
      externalPort: mapped.externalPort,
      kind: 'mapped',
      lifetimeSeconds: mapped.leaseDurationSeconds,
      protocol: 'upnp',
    },
    service,
  };
}

/** Tries PCP, NAT-PMP, and UPnP IGD in order and returns the outcome plus any cached UPnP service. */
export async function attemptRouterPortMapping(
  context: RouterProtocolContext,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
): Promise<{ outcome: RouterAttemptOutcome; upnpService: UpnpIgdService | null }> {
  const gatewayIp = await context.detectGateway();
  const localIpv4 = selectLocalIpv4Address(gatewayIp, interfaces);
  if (gatewayIp) {
    const gatewayOutcome =
      (localIpv4 ? await tryPcp(context, gatewayIp, localIpv4) : null) ??
      (await tryNatPmp(context, gatewayIp));
    if (gatewayOutcome) {
      return { outcome: gatewayOutcome, upnpService: context.cachedUpnpService };
    }
  }
  if (localIpv4) {
    const upnp = await tryUpnp(context, localIpv4);
    if (upnp.outcome) {
      return { outcome: upnp.outcome, upnpService: upnp.service };
    }
  }
  return {
    outcome: {
      kind: 'unavailable',
      reason: 'Router did not respond to PCP, NAT-PMP, or UPnP IGD.',
    },
    upnpService: null,
  };
}
