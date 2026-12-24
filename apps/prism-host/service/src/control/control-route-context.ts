import type { ControlEventBroadcaster } from '#control/control-events';
import type { HostLogBuffer } from '#control/log-buffer';
import type {
  ControlResetOwnershipResponse,
  ControlSettingsUpdateResponse,
  HostControlStatus,
} from '#control/types';
import type { HostRouteContext, OwnerRequest, OwnerResponse } from '#server/routes/router';
import type { PersistedHostSettings } from '#settings';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** What the control server's routes work with: what the network's do, and the host's own window's. */
export interface ControlRouteContext extends HostRouteContext {
  controlEvents: ControlEventBroadcaster;
  getFreshStatus: () => Promise<HostControlStatus>;
  logBuffer: HostLogBuffer;
  requestShutdown: () => void;
  resetOwnership: (ttlMs?: number) => ControlResetOwnershipResponse;
  updateSettings: (patch: PersistedHostSettings) => Promise<ControlSettingsUpdateResponse>;
}

/** A request to the control server, read as the routes it shares with the network read theirs. */
export interface ControlRequest extends OwnerRequest {
  raw: IncomingMessage;
}

export interface ControlResponse extends OwnerResponse {
  raw: ServerResponse;
}
