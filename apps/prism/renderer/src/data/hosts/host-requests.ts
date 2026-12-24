import { formatHostActionError } from '#data/hosts/host-formatting';
import {
  type HostStatusResult,
  type LocalDeviceInfo,
  mainProcessErrorMessage,
  type MirrorStatus,
  type PairedDeviceInfo,
} from '@prism/shared';

/** What a host answered, or why it couldn't. */
export type HostAnswer<Value> =
  | { kind: 'loaded'; value: Value }
  | { kind: 'failed'; error: string };

/** Waits for what a host was asked, returning errors as data. */
function readAnswer<Value>(request: Promise<Value>): Promise<HostAnswer<Value>> {
  return request.then(
    (value): HostAnswer<Value> => ({ kind: 'loaded', value }),
    (error: unknown): HostAnswer<Value> => ({
      error: formatHostActionError(error),
      kind: 'failed',
    }),
  );
}

/**
 * Fetches live status for `hostId`. Main already turns a host's failures into results; this
 * also turns a failed call itself into one.
 */
export function loadHostStatus(hostId: string): Promise<HostStatusResult> {
  return globalThis.app.hosts.getStatus(hostId).catch((error: unknown): HostStatusResult => ({
    error: mainProcessErrorMessage(error),
    kind: 'failed',
  }));
}

/** Lists devices paired with `hostId`. */
export function loadPairedDevices(hostId: string): Promise<HostAnswer<PairedDeviceInfo[]>> {
  return readAnswer(globalThis.app.hosts.listDevices(hostId));
}

/** Reads this computer's local device identity, returning `null` if unavailable. */
export function loadLocalDevice(): Promise<LocalDeviceInfo | null> {
  return globalThis.app.hosts.localDevice().catch(() => null);
}

/** Reads how the mirror `hostId` is doing. */
export function loadMirrorStatus(hostId: string): Promise<HostAnswer<MirrorStatus>> {
  return readAnswer(globalThis.app.hosts.mirrorStatus(hostId));
}
