import type { FakeHost } from '#hosts/__tests__/fake-host-server';
import { HOST_MANAGEMENT_PATHS } from '#hosts/host-api';
import {
  OPERATION_API_PATHS,
  type PrimaryRecordRequest,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

/** Answers what moving, replacing and following the primary ask of a host, if `request` does. */
export async function handlePrimaryMoveRoute(
  host: FakeHost,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<boolean> {
  switch (`${request.method} ${request.path}`) {
    case `GET ${HOST_MANAGEMENT_PATHS.libraryMirror}`: {
      response.sendJson(200, host.mirrorStatus);
      return true;
    }
    case `GET ${OPERATION_API_PATHS.primaryRecords}`: {
      response.sendJson(200, { records: host.primaryRecords });
      return true;
    }
    case `POST ${HOST_MANAGEMENT_PATHS.libraryPrimary}`: {
      const { record } = (await request.readJson()) as PrimaryRecordRequest;
      host.primaryRecords.push(record);
      host.hostRole = 'primary';
      response.sendJson(200, { hostRole: 'primary' });
      return true;
    }
    case `POST ${HOST_MANAGEMENT_PATHS.libraryPrimaryMove}`: {
      const { record } = (await request.readJson()) as PrimaryRecordRequest;
      host.primaryRecords.push(record);
      host.hostRole = 'read-only';
      response.sendJson(200, { hostRole: 'read-only' });
      return true;
    }
    case `POST ${HOST_MANAGEMENT_PATHS.libraryMirrorPrimary}`: {
      host.followRequest = (await request.readJson()) as Record<string, unknown>;
      host.hostRole = 'mirror';
      response.sendJson(200, { hostRole: 'mirror' });
      return true;
    }
    case `PUT ${HOST_MANAGEMENT_PATHS.libraryMirrorPrimaryAddress}`: {
      if (!isOwner(host, request)) {
        response.sendError(403, 'Only an owner can do this.');
        return true;
      }
      const body = (await request.readJson()) as { primaryOrigins: string[] };
      host.newPrimaryOrigins = body.primaryOrigins;
      response.sendJson(200, {});
      return true;
    }
    default: {
      return false;
    }
  }
}

function isOwner(host: FakeHost, { peerFingerprint }: SyncServerRequest): boolean {
  return [...host.devices.values()].some(
    ({ publicKeyFingerprint, role }) =>
      publicKeyFingerprint === peerFingerprint && role === 'owner',
  );
}
