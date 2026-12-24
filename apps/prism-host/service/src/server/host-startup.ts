import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import { createPairingState } from '#auth/pairing-window';
import { DEFAULT_HOST_BIND } from '#config';
import { HostLogBuffer } from '#control/log-buffer';
import { closeHostDatabase, HOST_DB_FILE_NAME, openHostDatabase } from '#database/open';
import type { HostAdvertiser } from '#discovery/mdns-advertiser';
import type { HostPortMapper, RemoteReachability } from '#discovery/remote/port-mapper';
import { HostEventBroadcaster } from '#library/event-broadcaster';
import type { HostLibraryRuntime } from '#library/host-library';
import { resolveInitialHostSettings } from '#server/host-live-settings';
import {
  createDiscoveryServices,
  createHostRouteContext,
  listenHostHttp2Server,
  openInitialSetupWindowIfNeeded,
  type PrismHostOptions,
} from '#server/host-server-helpers';
import { KeepAwakeController } from '#server/keep-awake';
import {
  openStartupLibraryRuntime,
  type PrismHostDependencies,
  stopServerResources,
} from '#server/library-lifecycle';
import { logRemoteReachabilityChange } from '#server/log-remote-reachability';
import { idleHostActivity } from '#server/status-routes';
import type { Http2SyncServer } from '@prism/sync';
import path from 'node:path';

/** Live callbacks `PrismHost` exposes to startup wiring once constructed. */
export interface StartupHostAdapter {
  configureLibraryRuntime: (updated: LoadedHostIdentity) => Promise<void>;
  emitLibraryActivity: () => void;
  getPortMapper: () => HostPortMapper | null;
  identity: LoadedHostIdentity;
  library: HostLibraryRuntime | null;
  notifyControlStatus: (options?: { immediate?: boolean }) => void;
  openLibraryForNewRole: () => void;
  publicAddress: string | null;
  recordDeviceSeen: (deviceId: string) => void;
  refreshAfterStateChange: () => void;
  setIdentity: (identity: LoadedHostIdentity) => void;
}

/**
 * Opens `host.db`, live event broadcaster, identity, startup library runtime, HTTP/2 mTLS server,
 * and optional discovery services, cleaning up all partial resources if any step throws.
 */
export async function openHostStartupDependencies(
  options: PrismHostOptions,
  getHost: () => StartupHostAdapter | null,
): Promise<{
  deps: PrismHostDependencies;
  onRemoteAccessChange: (reachability: RemoteReachability, publicAddress: string | null) => void;
}> {
  const nowMs = options.nowMs ?? Date.now;
  const startedAtMs = nowMs();
  const db = openHostDatabase(path.join(options.dataDir, HOST_DB_FILE_NAME));
  const pairingState = createPairingState();
  const logBuffer = new HostLogBuffer({ nowMs });

  let server: Http2SyncServer | null = null;
  let advertiser: HostAdvertiser | null = null;
  let portMapper: HostPortMapper | null = null;
  let libraryRuntime: HostLibraryRuntime | null = null;
  let keepAwake: KeepAwakeController | null = null;

  const onRemoteAccessChange = (
    reachability: RemoteReachability,
    publicAddress: string | null,
  ): void => {
    logRemoteReachabilityChange(logBuffer, reachability, publicAddress);
    getHost()?.notifyControlStatus({ immediate: true });
  };

  const events = new HostEventBroadcaster({
    catalogChangeThrottleMs: options.catalogChangeThrottleMs,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    nowMs,
    onActivity: (activity) => {
      keepAwake?.updateActivity(activity);
      getHost()?.notifyControlStatus();
    },
    onClientCountChanged: (connectedClients) => {
      const host = getHost();
      const activity = host?.library
        ? host.library.currentActivity()
        : idleHostActivity(connectedClients, nowMs());
      keepAwake?.updateActivity(activity);
      host?.emitLibraryActivity();
      host?.notifyControlStatus({ immediate: true });
    },
    onLibraryStatus: ({ online }) => {
      if (online) {
        logBuffer.info('library', 'Library folder is online.');
      } else {
        logBuffer.warn('library', 'Library folder is offline.');
      }
      getHost()?.notifyControlStatus({ immediate: true });
    },
  });

  try {
    const loadedIdentity = loadOrCreateHostIdentity(db, { name: options.name });
    const initialSetupCode = openInitialSetupWindowIfNeeded(db, pairingState, options, nowMs);
    if (initialSetupCode !== null) {
      logBuffer.info('auth', 'Opened initial owner setup window.');
    }

    const startup = await openStartupLibraryRuntime({
      db,
      events,
      identity: loadedIdentity,
      logBuffer,
      nowMs,
      onBecamePrimary: () => getHost()?.openLibraryForNewRole(),
      options,
    });
    const { identity } = startup;
    libraryRuntime = startup.runtime;

    const routeContext = createHostRouteContext({
      db,
      events,
      getHost,
      getPortMapper: () => getHost()?.getPortMapper() ?? portMapper,
      initialIdentity: identity,
      initialLibrary: libraryRuntime,
      logBuffer,
      nowMs,
      options,
      pairingState,
    });

    server = await listenHostHttp2Server({
      bindHost: options.host ?? DEFAULT_HOST_BIND,
      identity,
      port: options.port ?? 8443,
      routeContext,
    });

    ({ advertiser, portMapper } = createDiscoveryServices({
      identity,
      nowMs,
      onRemoteAccessChange,
      options,
      pairingState,
      port: server.address.port,
    }));

    const settings = resolveInitialHostSettings({
      boundPort: server.address.port,
      dataDir: options.dataDir,
      identityName: identity.name,
      options,
    });
    libraryRuntime?.thumbnails.setMakeAll(settings.makeAllThumbnails);
    const initialActivity = libraryRuntime
      ? libraryRuntime.currentActivity()
      : idleHostActivity(events.connectedClients, nowMs());
    keepAwake = new KeepAwakeController({
      acquireGuard: options.acquireSleepGuard,
      initialActivity,
      logBuffer,
      mode: settings.keepAwake,
      onChange: (keepingAwake) => {
        logBuffer.info(
          'server',
          keepingAwake ? 'Preventing idle system sleep.' : 'Released idle sleep prevention.',
        );
        getHost()?.notifyControlStatus({ immediate: true });
      },
    });

    return {
      deps: {
        advertiser,
        controlEvents: null,
        controlServer: null,
        db,
        events,
        identity,
        initialSetupCode,
        keepAwake,
        libraryRuntime,
        logBuffer,
        nowMs,
        options,
        pairingState,
        portMapper,
        server,
        settings,
        startedAtMs,
      },
      onRemoteAccessChange,
    };
  } catch (error) {
    await stopServerResources({
      advertiser,
      events,
      keepAwake,
      libraryRuntime,
      portMapper,
      server,
    });
    closeHostDatabase(db);
    throw error;
  }
}
