import { revokeAllOwners } from '#auth/devices';
import { type HostCliConfig, loadHostConfig } from '#config';
import { closeHostDatabase, HOST_DB_FILE_NAME, openHostDatabase } from '#database/open';
import { type PrismHost, startPrismHost } from '#server/host-server';
import { HOST_PRISM_VERSION } from '#version';
import { errorMessage } from '@prism/shared';
import { realpathSync } from 'node:fs';
import path from 'node:path';

export { loadHostConfig, type HostCliConfig } from '#config';
export { readControlFile } from '#control/control-file';
export { DEFAULT_LOG_BUFFER_CAPACITY, HostLogBuffer } from '#control/log-buffer';
export {
  CONTROL_FILE_NAME,
  controlDeviceNamePath,
  controlDeviceRevokePath,
  controlDeviceRolePath,
  type ControlFileInfo,
  ControlFileSchema,
  type ControlPairingWindow,
  type ControlResetOwnershipResponse,
  type ControlSettingsUpdateResponse,
  type ControlShutdownResponse,
  HOST_CONTROL_PATHS,
  type HostControlEvent,
  type HostControlStatus,
  type HostLogCategory,
  type HostLogEntry,
  type HostLogLevel,
} from '#control/types';
export {
  type HostPortMapper,
  type PortMappingProtocol,
  type RemoteReachability,
  RouterPortMapper,
  type RouterPortMapperOptions,
} from '#discovery/remote/port-mapper';
export {
  ClosePairingWindowResponseSchema,
  deviceNamePath,
  DeviceResponseSchema,
  deviceRevokePath,
  deviceRolePath,
  HOST_MANAGEMENT_PATHS,
  LibraryRootResponseSchema,
  ListDevicesResponseSchema,
  MirrorStatusSchema,
  OpenPairingWindowRequestSchema,
  OpenPairingWindowResponseSchema,
  RenameDeviceRequestSchema,
  SetLibraryRootRequestSchema,
  UpdateDeviceRoleRequestSchema,
} from '#server/api-schemas';
export { PrismHost, type PrismHostOptions, startPrismHost } from '#server/host-server';
export {
  DEFAULT_KEEP_AWAKE_MODE,
  HOST_SETTINGS_FILE_NAME,
  type HostSettings,
  type KeepAwakeMode,
  KeepAwakeModeSchema,
  type PersistedHostSettings,
  PersistedHostSettingsSchema,
  readHostSettings,
  updateHostSettings,
  writeHostSettings,
} from '#settings';

function printSetupCode(code: string, expiresAtMs: number): void {
  const expiresAtIso = new Date(expiresAtMs).toISOString();
  process.stdout.write(
    `\nPrism Host setup code (owner): ${code}\n` +
      `Enter this one-time code in the Prism desktop app before ${expiresAtIso}.\n\n`,
  );
}

/**
 * Revokes every owner device, for when all of them are lost. The host must be stopped: the next
 * start has no owner, so it opens a setup window and shows a new code.
 */
function resetOwnership(dataDir: string): void {
  const db = openHostDatabase(path.join(dataDir, HOST_DB_FILE_NAME));
  try {
    const revokedOwnerCount = revokeAllOwners(db);
    process.stdout.write(
      `Revoked ${revokedOwnerCount} owner device(s). Start Prism Host again for a new setup code.\n`,
    );
  } finally {
    closeHostDatabase(db);
  }
}

async function serve(config: HostCliConfig): Promise<void> {
  let host: PrismHost | null = null;
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    process.stdout.write(`Received ${signal}; shutting down Prism Host...\n`);
    await host?.close();
  };

  const onSignal = (signal: string): void => {
    shutdown(signal).catch((error: unknown) => {
      process.stderr.write(`Prism Host shutdown error: ${errorMessage(error)}\n`);
      process.exitCode = 1;
    });
  };

  process.once('SIGINT', () => {
    onSignal('SIGINT');
  });
  process.once('SIGTERM', () => {
    onSignal('SIGTERM');
  });

  host = await startPrismHost({
    allowedBrowseRoots: config.allowedBrowseRoots,
    announce: config.announce,
    controlDir: config.controlDir,
    controlServer: config.controlServer,
    dataDir: config.dataDir,
    host: config.host,
    keepAwake: config.keepAwake,
    makeAllThumbnails: config.makeAllThumbnails,
    name: config.name,
    onSetupCode: ({ code, expiresAtMs }) => {
      printSetupCode(code, expiresAtMs);
    },
    onShutdownRequest: () => shutdown('control-api'),
    port: config.port,
    remoteAccess: config.remoteAccess,
  });

  process.stdout.write(
    `Prism Host ${HOST_PRISM_VERSION} "${host.identity.name}" listening at ${host.origin} (fingerprint ${host.identity.spkiFingerprint}).\n`,
  );
}

async function runHostCli(): Promise<void> {
  const config = loadHostConfig();
  switch (config.command) {
    case 'print-version': {
      process.stdout.write(`${HOST_PRISM_VERSION}\n`);
      break;
    }
    case 'reset-ownership': {
      resetOwnership(config.dataDir);
      break;
    }
    case 'serve': {
      await serve(config);
      break;
    }
    // No default
  }
}

function isDirectCliExecution(): boolean {
  const [, entryArg] = process.argv;
  if (!entryArg) {
    return false;
  }
  try {
    return realpathSync(import.meta.filename) === realpathSync(path.resolve(entryArg));
  } catch {
    return false;
  }
}

if (isDirectCliExecution()) {
  runHostCli().catch((error: unknown) => {
    process.stderr.write(`Prism Host failed to start: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  });
}
