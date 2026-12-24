import { listHostPairedDevices, resetHostOwnership } from '#auth/devices';
import { ControlEventBroadcaster } from '#control/control-events';
import type { ControlRouteContext } from '#control/control-route-context';
import { handleControlRequest } from '#control/control-routes';
import { HostLogBuffer } from '#control/log-buffer';
import type { HostControlStatus } from '#control/types';
import { createFakeRouteHarness } from '#server/__tests__/fake-route';
import { idleHostActivity } from '#server/routes/status';
import type { DeviceRole } from '@prism/shared';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';

export interface FakeControlCallResult {
  json: unknown;
  status: number;
  text: string;
}

/** Minimal `HostControlStatus` snapshot for direct unit tests of control routes and events. */
export function makeFakeControlStatus(
  overrides: Partial<HostControlStatus> = {},
): HostControlStatus {
  return {
    activity: idleHostActivity(0, 1_700_000_000_000),
    address: { host: '127.0.0.1', port: 8443 },
    devices: [],
    diskSpace: null,
    fingerprint: `sha256:${'a'.repeat(64)}`,
    hostId: 'host-test',
    isKeepingAwake: false,
    lanAddresses: ['192.168.1.10'],
    lanMacAddress: null,
    libraryId: null,
    libraryOnline: false,
    libraryRootPath: null,
    name: 'Test Host',
    pairingWindow: null,
    pid: process.pid,
    prismVersion: '0.0.0-test',
    publicAddress: null,
    remoteReachability: { kind: 'disabled' },
    restartRequired: false,
    role: 'read-only',
    settings: {
      announce: false,
      keepAwake: 'active',
      makeAllThumbnails: false,
      name: 'Test Host',
      port: 8443,
      remoteAccess: false,
    },
    startedAtMs: 1_700_000_000_000,
    storedThumbnails: null,
    ...overrides,
  };
}

/**
 * Creates an in-memory `ControlRouteContext` with zero servers. It adds what only the control
 * server's routes use to the context that the network's routes are tested with.
 */
export function createFakeControlHarness(
  overrides: Partial<ControlRouteContext> & { name?: string } = {},
) {
  const nowMs = overrides.nowMs ?? (() => 1_700_000_000_000);
  const logBuffer = new HostLogBuffer({ nowMs });
  const { name, ...contextOverrides } = overrides;
  const routes = createFakeRouteHarness({ logBuffer, name, nowMs });
  const { db, identity } = routes;
  const { pairingState } = routes.context;
  let shutdownCount = 0;
  const getStatus = (): HostControlStatus => {
    const host = routes.context.getHostIdentity();
    return makeFakeControlStatus({
      devices: listHostPairedDevices(db),
      fingerprint: host.spkiFingerprint,
      hostId: host.hostId,
      name: host.name,
      role: host.role,
    });
  };
  const controlEvents = new ControlEventBroadcaster({
    getStatus,
    heartbeatIntervalMs: 0,
    logBuffer,
    nowMs,
  });

  const context: ControlRouteContext = {
    ...routes.context,
    controlEvents,
    getFreshStatus: () => Promise.resolve(getStatus()),
    logBuffer,
    requestShutdown: () => {
      shutdownCount += 1;
    },
    resetOwnership: (ttlMs) => {
      const { revokedOwnerCount, window } = resetHostOwnership(db, pairingState, {
        nowMs: nowMs(),
        ttlMs,
      });
      return { code: window.formattedCode, expiresAtMs: window.expiresAtMs, revokedOwnerCount };
    },
    updateSettings: (patch) =>
      Promise.resolve({
        restartRequired: false,
        settings: { ...getStatus().settings, ...patch },
      }),
    ...contextOverrides,
  };

  return {
    call: (options: { body?: string | object; method: string; path: string }) =>
      callControlRoute(context, options),
    close: () => {
      controlEvents.close();
      routes.close();
    },
    context,
    db,
    identity,
    logBuffer,
    pairDevice: (deviceId: string, role: DeviceRole, deviceName = deviceId) =>
      routes.pairDevice({ deviceId, name: deviceName, role }),
    pairingState,
    shutdownCount: () => shutdownCount,
  };
}

/** Invokes `handleControlRequest` directly in-process with mock HTTP request/response streams. */
async function callControlRoute(
  context: ControlRouteContext,
  options: { body?: string | object; method: string; path: string },
): Promise<FakeControlCallResult> {
  let payload: string | null = null;
  if (options.body !== undefined) {
    payload = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
  }
  const req = Readable.from(
    payload === null ? [] : [Buffer.from(payload, 'utf8')],
  ) as unknown as IncomingMessage;
  req.method = options.method;
  req.url = options.path;
  req.headers = payload === null ? {} : { 'content-type': 'application/json' };

  const chunks: Buffer[] = [];
  const listeners = new Map<string, (() => void)[]>();
  const emit = (event: string) => {
    for (const listener of listeners.get(event) ?? []) {
      listener();
    }
    listeners.delete(event);
  };
  let status = 200;
  let ended = false;
  let headersSent = false;
  const mockRes = {
    destroyed: false,
    end: (chunk?: string | Buffer) => {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
      }
      ended = true;
      emit('finish');
      emit('close');
      return mockRes;
    },
    flushHeaders: () => {
      headersSent = true;
    },
    get headersSent() {
      return headersSent;
    },
    once: (event: string, listener: () => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return mockRes;
    },
    setHeader: () => mockRes,
    statusCode: 200,
    get writableEnded() {
      return ended;
    },
    write: (chunk: string | Buffer) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
      return true;
    },
    writeHead: (code: number) => {
      status = code;
      mockRes.statusCode = code;
      headersSent = true;
      return mockRes;
    },
  };
  await handleControlRequest(context, req, mockRes as unknown as ServerResponse);
  const text = Buffer.concat(chunks).toString('utf8');
  return { json: text.length > 0 ? safeParseJson(text) : null, status, text };
}

function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
