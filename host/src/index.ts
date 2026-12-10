import { loadHostConfig } from '#config';
import { type PrismHost, startPrismHost } from '#server/host-server';
import { errorMessage } from '@prism/shared';
import { realpathSync } from 'node:fs';
import path from 'node:path';

export { loadHostConfig, type HostCliConfig } from '#config';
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
  OpenPairingWindowRequestSchema,
  OpenPairingWindowResponseSchema,
  RenameDeviceRequestSchema,
  SetLibraryRootRequestSchema,
  UpdateDeviceRoleRequestSchema,
} from '#server/api-schemas';
export { PrismHost, type PrismHostOptions, startPrismHost } from '#server/host-server';

function printSetupCode(code: string, expiresAtMs: number): void {
  const expiresAtIso = new Date(expiresAtMs).toISOString();
  process.stdout.write(
    `\nPrism Host setup code (owner): ${code}\n` +
      `Enter this one-time code in the Prism desktop app before ${expiresAtIso}.\n\n`,
  );
}

async function runHostCli(): Promise<void> {
  const config = loadHostConfig();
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
    dataDir: config.dataDir,
    host: config.host,
    name: config.name,
    onSetupCode: ({ code, expiresAtMs }) => {
      printSetupCode(code, expiresAtMs);
    },
    port: config.port,
    remoteAccess: config.remoteAccess,
  });

  process.stdout.write(
    `Prism Host "${host.identity.name}" listening at ${host.origin} (fingerprint ${host.identity.spkiFingerprint}).\n`,
  );

  if (config.resetOwnership) {
    const reset = host.resetOwnership();
    process.stdout.write(`Ownership reset (revoked ${reset.revokedOwnerCount} owner device(s)).\n`);
    printSetupCode(reset.code, reset.expiresAtMs);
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
