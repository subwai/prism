import type { DeviceRole } from '@prism/shared';
import type { PairedDevice, SyncServerRequest, SyncServerResponse } from '@prism/sync';

const DEVICE_ACTION_PATTERN =
  /^\/api\/v1\/devices\/(?<deviceId>[^/]+)\/(?<action>name|role|revoke)$/u;

/** Renames, re-roles or revokes one of a fake host's paired devices, if `request` asks for it. */
export async function handleDeviceRoute(
  host: { authorizedFingerprints: Set<string>; devices: Map<string, PairedDevice> },
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<boolean> {
  const match = DEVICE_ACTION_PATTERN.exec(request.path);
  if (!match?.groups?.deviceId || !match.groups.action) {
    return false;
  }
  const deviceId = decodeURIComponent(match.groups.deviceId);
  const existing = host.devices.get(deviceId);
  if (!existing) {
    response.sendError(404, 'Device not found.');
    return true;
  }
  const action = match.groups.action as 'name' | 'role' | 'revoke';
  let updated: PairedDevice | null = null;
  if (action === 'revoke' && request.method === 'POST') {
    host.authorizedFingerprints.delete(existing.publicKeyFingerprint);
    updated = { ...existing, revokedAtMs: Date.now() };
  } else if (action === 'name' && request.method === 'PUT') {
    updated = { ...existing, name: ((await request.readJson()) as { name: string }).name };
  } else if (action === 'role' && request.method === 'PUT') {
    updated = { ...existing, role: ((await request.readJson()) as { role: DeviceRole }).role };
  }
  if (!updated) {
    response.sendError(405, 'Method not allowed.');
    return true;
  }
  host.devices.set(deviceId, updated);
  response.sendJson(200, { device: updated });
  return true;
}
