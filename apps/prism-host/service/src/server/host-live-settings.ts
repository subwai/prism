import { type LoadedHostIdentity, loadOrCreateHostIdentity } from '#auth/identity';
import type { ControlSettingsUpdateResponse } from '#control/types';
import { MdnsAdvertiser } from '#discovery/mdns-advertiser';
import { type RemoteReachability, RouterPortMapper } from '#discovery/remote/port-mapper';
import type { HostLibraryRuntime } from '#library/host-library';
import { updateHostName } from '#repositories/host-identity';
import { buildHostServiceRecord, type PrismHostOptions } from '#server/host-server-helpers';
import type { PrismHostDependencies } from '#server/library-lifecycle';
import {
  DEFAULT_KEEP_AWAKE_MODE,
  type HostSettings,
  type PersistedHostSettings,
  readHostSettings,
  updateHostSettings,
} from '#settings';

/** Computes the initial effective settings snapshot for a newly started `PrismHost`. */
export function resolveInitialHostSettings(params: {
  boundPort: number;
  dataDir: string;
  identityName: string;
  options: PrismHostOptions;
}): HostSettings {
  const persisted = readHostSettings(params.dataDir);
  const configuredPort =
    params.options.port === undefined || params.options.port === 0
      ? params.boundPort
      : params.options.port;
  return {
    announce: params.options.announce !== false,
    keepAwake: params.options.keepAwake ?? persisted.keepAwake ?? DEFAULT_KEEP_AWAKE_MODE,
    makeAllThumbnails: params.options.makeAllThumbnails ?? persisted.makeAllThumbnails ?? false,
    name: params.identityName,
    port: configuredPort,
    remoteAccess: params.options.remoteAccess === true,
  };
}

/** Callbacks from `PrismHost` used when updating live settings. */
export interface LiveSettingsCallbacks {
  getIdentity: () => LoadedHostIdentity;
  getLibrary: () => HostLibraryRuntime | null;
  isClosed: () => boolean;
  onRemoteAccessChange: (reachability: RemoteReachability, publicAddress: string | null) => void;
  refreshAfterStateChange: () => void;
  setIdentity: (identity: LoadedHostIdentity) => void;
  waitForRemoteAccessSync: () => Promise<void>;
}

/**
 * Validates and persists a partial settings update to `host-settings.json`, applies live-safe
 * changes (`name`, `announce`, `remoteAccess`, `keepAwake`, `makeAllThumbnails`), and reports
 * whether a port change requires a restart.
 */
export async function applyLiveHostSettings(
  deps: PrismHostDependencies,
  callbacks: LiveSettingsCallbacks,
  patch: PersistedHostSettings,
): Promise<ControlSettingsUpdateResponse> {
  if (callbacks.isClosed()) {
    return currentSettingsResponse(deps);
  }
  const saved = updateHostSettings(deps.options.dataDir, patch);
  const changedFields = applySynchronousSettings(deps, callbacks, patch, saved);

  if (patch.announce !== undefined && patch.announce !== deps.settings.announce) {
    deps.settings.announce = patch.announce;
    changedFields.push('announce');
    await syncLiveAdvertiser(deps, callbacks, patch.announce);
    if (callbacks.isClosed()) {
      return currentSettingsResponse(deps);
    }
  }

  if (patch.remoteAccess !== undefined && patch.remoteAccess !== deps.settings.remoteAccess) {
    deps.settings.remoteAccess = patch.remoteAccess;
    changedFields.push('remoteAccess');
    await syncLivePortMapper(deps, callbacks, patch.remoteAccess);
    if (callbacks.isClosed()) {
      return currentSettingsResponse(deps);
    }
  }

  if (changedFields.length > 0) {
    deps.logBuffer.info('server', `Updated host settings (${changedFields.join(', ')}).`);
  }
  callbacks.refreshAfterStateChange();
  if (patch.remoteAccess === true && !callbacks.isClosed()) {
    await callbacks.waitForRemoteAccessSync();
  }

  return currentSettingsResponse(deps);
}

/** Applies persisted settings that update in-memory state and `host.db` without async I/O. */
function applySynchronousSettings(
  deps: PrismHostDependencies,
  callbacks: LiveSettingsCallbacks,
  patch: PersistedHostSettings,
  saved: PersistedHostSettings,
): string[] {
  const changedFields: string[] = [];

  if (patch.name !== undefined && saved.name !== undefined && saved.name !== deps.settings.name) {
    updateHostName(deps.db, saved.name);
    const reloaded = loadOrCreateHostIdentity(deps.db);
    callbacks.setIdentity(reloaded);
    deps.settings.name = reloaded.name;
    changedFields.push('name');
  }

  if (patch.port !== undefined && saved.port !== undefined && saved.port !== deps.settings.port) {
    deps.settings.port = saved.port;
    changedFields.push('port');
  }

  if (
    patch.keepAwake !== undefined &&
    saved.keepAwake !== undefined &&
    saved.keepAwake !== deps.settings.keepAwake
  ) {
    deps.settings.keepAwake = saved.keepAwake;
    deps.keepAwake.setMode(saved.keepAwake);
    changedFields.push('keepAwake');
  }

  if (
    patch.makeAllThumbnails !== undefined &&
    patch.makeAllThumbnails !== deps.settings.makeAllThumbnails
  ) {
    deps.settings.makeAllThumbnails = patch.makeAllThumbnails;
    callbacks.getLibrary()?.thumbnails.setMakeAll(patch.makeAllThumbnails);
    changedFields.push('makeAllThumbnails');
  }

  return changedFields;
}

function currentSettingsResponse(deps: PrismHostDependencies): ControlSettingsUpdateResponse {
  return {
    restartRequired: deps.settings.port !== deps.server.address.port,
    settings: { ...deps.settings },
  };
}

async function syncLiveAdvertiser(
  deps: PrismHostDependencies,
  callbacks: LiveSettingsCallbacks,
  enabled: boolean,
): Promise<void> {
  if (enabled) {
    if (deps.advertiser || callbacks.isClosed()) {
      return;
    }
    const advertiser =
      deps.options.advertiser ??
      new MdnsAdvertiser(
        buildHostServiceRecord(
          callbacks.getIdentity(),
          deps.server.address.port,
          deps.pairingState,
          deps.nowMs(),
        ),
        { nowMs: deps.nowMs },
      );
    await advertiser.start();
    if (callbacks.isClosed()) {
      await advertiser.stop().catch(() => null);
      return;
    }
    deps.advertiser = advertiser;
    deps.logBuffer.info('discovery', 'Started local-network mDNS announcing.');
    return;
  }

  if (deps.advertiser) {
    const previous = deps.advertiser;
    deps.advertiser = null;
    await previous.stop().catch(() => null);
    deps.logBuffer.info('discovery', 'Stopped local-network mDNS announcing.');
  }
}

async function syncLivePortMapper(
  deps: PrismHostDependencies,
  callbacks: LiveSettingsCallbacks,
  enabled: boolean,
): Promise<void> {
  if (enabled) {
    if (deps.portMapper || callbacks.isClosed()) {
      return;
    }
    deps.portMapper =
      deps.options.portMapper ??
      new RouterPortMapper({
        internalPort: deps.server.address.port,
        nowMs: deps.nowMs,
        onChange: callbacks.onRemoteAccessChange,
      });
    deps.logBuffer.info('remote-access', 'Enabled automatic remote access.');
    return;
  }

  if (deps.portMapper) {
    const previous = deps.portMapper;
    deps.portMapper = null;
    await previous.stop().catch(() => null);
    deps.logBuffer.info('remote-access', 'Disabled automatic remote access.');
  }
}
