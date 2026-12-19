import { detectDefaultGateway } from '#discovery/remote/gateway';
import { collectGlobalIpv6Addresses } from '#discovery/remote/ip-addresses';
import type { UdpExchange } from '#discovery/remote/pcp-natpmp';
import type { HostPortMapper, RemoteReachability } from '#discovery/remote/reachability';
import {
  type ActiveRouterMapping,
  attemptRouterPortMapping,
  deleteActiveRouterMapping,
  formatPublicAddress,
  type RouterAttemptOutcome,
} from '#discovery/remote/router-client';
import type {
  HttpRequestTransport,
  SsdpSearchTransport,
  UpnpTransports,
} from '#discovery/remote/upnp-igd';
import type { UpnpIgdService } from '#discovery/remote/upnp-xml';
import { debug, errorMessage, OneAfterAnother } from '@prism/shared';
import { randomBytes } from 'node:crypto';
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';

export type {
  HostPortMapper,
  PortMappingProtocol,
  RemoteReachability,
} from '#discovery/remote/reachability';

const log = debug('host:remote-access');

/** Default router port lease duration requested over PCP, NAT-PMP, and UPnP (1 hour). */
const DEFAULT_LEASE_SECONDS = 3600;
/** How often to re-check external IP when a router only grants permanent (0-second) UPnP leases. */
const DEFAULT_PERMANENT_REFRESH_MS = 30 * 60 * 1000;
/** Minimum interval between automatic lease renewals. */
const MIN_RENEWAL_INTERVAL_MS = 1000;

/** Configuration and injectable transports for `RouterPortMapper`. */
export interface RouterPortMapperOptions {
  detectGateway?: () => Promise<string | null>;
  generateNonce?: () => Uint8Array;
  getNetworkInterfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  httpRequest?: HttpRequestTransport;
  /** Local TCP port Prism Host is listening on. */
  internalPort: number;
  /** Requested router port lease lifetime in seconds. Defaults to 3600 (1 hour). */
  leaseSeconds?: number;
  nowMs?: () => number;
  onChange?: (reachability: RemoteReachability, publicAddress: string | null) => void;
  /** Refresh interval in milliseconds when a UPnP router only supports permanent leases. */
  permanentRefreshMs?: number;
  requestTimeoutMs?: number;
  ssdpSearch?: SsdpSearchTransport;
  udpExchange?: UdpExchange;
}

/**
 * Manages automatic router port forwarding (PCP -> NAT-PMP -> UPnP IGD), CGNAT detection, global
 * IPv6 detection, periodic lease renewal, and unmapping on ownership reset or shutdown.
 *
 * Security invariant: never contacts the router to open an outside port while `hasOwner` is false.
 */
export class RouterPortMapper implements HostPortMapper {
  private readonly detectGatewayFn: () => Promise<string | null>;
  private readonly getInterfacesFn: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  private readonly internalPort: number;
  private readonly leaseSeconds: number;
  private readonly nowMs: () => number;
  private readonly onChange:
    | ((reachability: RemoteReachability, publicAddress: string | null) => void)
    | undefined;
  private readonly pcpNonce: Uint8Array;
  private readonly permanentRefreshMs: number;
  private readonly requestTimeoutMs: number | undefined;
  private readonly queue = new OneAfterAnother();
  private readonly udpExchange: UdpExchange | undefined;
  private readonly upnpTransports: UpnpTransports;

  private activeMapping: ActiveRouterMapping | null = null;
  private cachedUpnpService: UpnpIgdService | null = null;
  private currentPublicAddress: string | null = null;
  private currentReachability: RemoteReachability = { kind: 'awaiting-owner' };
  private hasOwner = false;
  private renewalTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(options: RouterPortMapperOptions) {
    this.internalPort = options.internalPort;
    this.leaseSeconds = options.leaseSeconds ?? DEFAULT_LEASE_SECONDS;
    this.permanentRefreshMs = options.permanentRefreshMs ?? DEFAULT_PERMANENT_REFRESH_MS;
    this.nowMs = options.nowMs ?? Date.now;
    this.onChange = options.onChange;
    this.detectGatewayFn = options.detectGateway ?? (() => detectDefaultGateway());
    this.getInterfacesFn = options.getNetworkInterfaces ?? (() => networkInterfaces());
    this.pcpNonce = options.generateNonce
      ? options.generateNonce()
      : new Uint8Array(randomBytes(12));
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.udpExchange = options.udpExchange;
    this.upnpTransports = {
      httpRequest: options.httpRequest,
      httpTimeoutMs: options.requestTimeoutMs,
      ssdpSearch: options.ssdpSearch,
      ssdpTimeoutMs: options.requestTimeoutMs,
    };
  }

  get publicAddress(): string | null {
    return this.currentPublicAddress;
  }

  get reachability(): RemoteReachability {
    return this.currentReachability;
  }

  /** Enables or disables outside router port mapping based on whether the host has an active owner. */
  syncOwnerState(hasOwner: boolean): Promise<void> {
    this.hasOwner = hasOwner;
    return this.queue.run(async () => {
      if (this.stopped) {
        return;
      }
      if (!this.hasOwner) {
        await this.teardownMapping({ kind: 'awaiting-owner' });
        return;
      }
      await this.openOrRefreshMapping();
    });
  }

  /** Stops renewals and removes any open router port mapping cleanly before shutdown. */
  stop(): Promise<void> {
    this.stopped = true;
    this.hasOwner = false;
    this.clearRenewalTimer();
    return this.queue.run(async () => {
      await this.teardownMapping({ kind: 'disabled' });
    });
  }

  private clearRenewalTimer(): void {
    if (this.renewalTimer !== null) {
      clearTimeout(this.renewalTimer);
      this.renewalTimer = null;
    }
  }

  private setState(reachability: RemoteReachability, publicAddress: string | null): void {
    this.currentReachability = reachability;
    this.currentPublicAddress = publicAddress;
    this.onChange?.(reachability, publicAddress);
  }

  private setFallbackReachability(
    globalIpv6: string | null,
    ipv4Status: 'cgnat' | 'private' | 'unavailable',
    fallback: RemoteReachability,
  ): void {
    this.activeMapping = null;
    if (globalIpv6 !== null) {
      this.setState(
        {
          externalAddress: globalIpv6,
          externalPort: this.internalPort,
          ipv4Status,
          kind: 'ipv6-direct',
        },
        globalIpv6,
      );
      return;
    }
    this.setState(fallback, null);
  }

  private deleteOptions() {
    return {
      internalPort: this.internalPort,
      requestTimeoutMs: this.requestTimeoutMs,
      udpExchange: this.udpExchange,
      upnpTransports: this.upnpTransports,
    };
  }

  private async teardownMapping(nextReachability: RemoteReachability): Promise<void> {
    this.clearRenewalTimer();
    const active = this.activeMapping;
    this.activeMapping = null;
    this.cachedUpnpService = null;
    if (active) {
      await deleteActiveRouterMapping(active, this.deleteOptions());
    }
    this.setState(nextReachability, null);
  }

  private async openOrRefreshMapping(): Promise<void> {
    this.clearRenewalTimer();
    const interfaces = this.getInterfacesFn();
    const globalIpv6 = collectGlobalIpv6Addresses(interfaces)[0] ?? null;

    const { outcome, upnpService } = await attemptRouterPortMapping(
      {
        ...this.deleteOptions(),
        activeMapping: this.activeMapping,
        cachedUpnpService: this.cachedUpnpService,
        detectGateway: this.detectGatewayFn,
        leaseSeconds: this.leaseSeconds,
        pcpNonce: this.pcpNonce,
      },
      interfaces,
    );
    this.cachedUpnpService = upnpService;

    // Re-check ownership/shutdown after async router I/O so a concurrent reset or close never
    // leaves a newly opened router mapping behind.
    if (this.stopped || !this.hasOwner) {
      if (outcome.kind === 'mapped') {
        await deleteActiveRouterMapping(outcome.active, this.deleteOptions());
      }
      return;
    }

    this.applyAttemptOutcome(outcome, globalIpv6);
  }

  private applyAttemptOutcome(outcome: RouterAttemptOutcome, globalIpv6: string | null): void {
    switch (outcome.kind) {
      case 'mapped': {
        this.activeMapping = outcome.active;
        const publicAddress = formatPublicAddress(
          outcome.externalAddress,
          outcome.externalPort,
          this.internalPort,
        );
        const leaseExpiresAtMs =
          outcome.lifetimeSeconds > 0 ? this.nowMs() + outcome.lifetimeSeconds * 1000 : null;
        this.setState(
          {
            externalAddress: outcome.externalAddress,
            externalPort: outcome.externalPort,
            ipv6Address: globalIpv6,
            kind: 'mapped',
            leaseExpiresAtMs,
            protocol: outcome.protocol,
          },
          publicAddress,
        );
        this.scheduleRenewal(outcome.lifetimeSeconds);
        log('mapped external %s via %s', publicAddress, outcome.protocol);
        break;
      }
      case 'non-public-ipv4': {
        this.setFallbackReachability(globalIpv6, outcome.reason === 'cgnat' ? 'cgnat' : 'private', {
          kind: 'cgnat',
          reason: outcome.reason,
          reportedAddress: outcome.reportedAddress,
        });
        break;
      }
      case 'unavailable': {
        this.setFallbackReachability(globalIpv6, 'unavailable', {
          kind: 'unavailable',
          reason: outcome.reason,
        });
        break;
      }
      // No default
    }
  }

  private scheduleRenewal(lifetimeSeconds: number): void {
    this.clearRenewalTimer();
    if (this.stopped || !this.hasOwner) {
      return;
    }
    const delayMs =
      lifetimeSeconds > 0
        ? Math.max(MIN_RENEWAL_INTERVAL_MS, Math.floor((lifetimeSeconds * 1000) / 2))
        : this.permanentRefreshMs;

    this.renewalTimer = setTimeout(() => {
      this.renewalTimer = null;
      if (this.stopped || !this.hasOwner) {
        return;
      }
      this.queue
        .run(async () => {
          if (!this.stopped && this.hasOwner) {
            await this.openOrRefreshMapping();
          }
        })
        .catch((error: unknown) => {
          log('port mapping renewal failed: %s', errorMessage(error));
        });
    }, delayMs);
    this.renewalTimer.unref();
  }
}
