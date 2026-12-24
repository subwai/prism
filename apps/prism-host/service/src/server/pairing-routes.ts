import { finishHostPairing, startHostPairing } from '#auth/pairing';
import { isPairingWindowOpen } from '#auth/pairing-window';
import { collectLocalNetworkAddresses } from '#discovery/local-network';
import type { HostRouteContext } from '#server/routes';
import { buildHostCapabilities } from '#server/status-routes';
import {
  HOST_API_VERSION,
  PairingFinishRequestSchema,
  PairingStartRequestSchema,
  PRISM_HEADERS,
  type SyncServerRequest,
  type SyncServerResponse,
} from '@prism/sync';

// Pairing a device, the only routes a device may use before it is paired.

const API_VERSION_HEADERS = { [PRISM_HEADERS.apiVersion]: String(HOST_API_VERSION) };

/** `POST /api/v1/pairing/start`: begins pairing the device that knows the window's code. */
export async function handlePairingStartRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const body = await request.readJson(PairingStartRequestSchema);
  const wasOpen = isPairingWindowOpen(context.pairingState, context.nowMs());
  const outcome = startHostPairing({
    db: context.db,
    hostIdentity: context.getHostIdentity(),
    nowMs: context.nowMs(),
    peerFingerprint: request.peerFingerprint,
    request: body,
    state: context.pairingState,
  });
  if (wasOpen && !isPairingWindowOpen(context.pairingState, context.nowMs())) {
    context.onHostStateChanged();
  }
  if (outcome.kind !== 'ok') {
    response.sendError(outcome.status, outcome.message);
    return;
  }
  response.sendJson(200, outcome.response, API_VERSION_HEADERS);
}

/** `POST /api/v1/pairing/finish`: checks the device's proof of the code, and keeps the device. */
export async function handlePairingFinishRoute(
  context: HostRouteContext,
  request: SyncServerRequest,
  response: SyncServerResponse,
): Promise<void> {
  const body = await request.readJson(PairingFinishRequestSchema);
  const identity = context.getHostIdentity();
  const outcome = finishHostPairing({
    capabilities: buildHostCapabilities(
      identity,
      context.prismVersion,
      context.getLibraryRuntime(),
    ),
    db: context.db,
    hostIdentity: identity,
    lanMacAddress: context.getLanMacAddress
      ? context.getLanMacAddress()
      : collectLocalNetworkAddresses().lanMacAddress,
    nowMs: context.nowMs(),
    peerFingerprint: request.peerFingerprint,
    request: body,
    state: context.pairingState,
  });
  if (outcome.kind !== 'ok') {
    if (!isPairingWindowOpen(context.pairingState, context.nowMs())) {
      context.onHostStateChanged();
    }
    context.logBuffer?.warn('auth', `Pairing attempt failed: ${outcome.message}`);
    response.sendError(outcome.status, outcome.message);
    return;
  }
  context.logBuffer?.info('auth', `Paired ${outcome.device.role} device "${outcome.device.name}".`);
  context.onHostStateChanged();
  response.sendJson(200, outcome.response, API_VERSION_HEADERS);
}
