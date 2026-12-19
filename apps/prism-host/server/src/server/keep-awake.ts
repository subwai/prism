import type { HostLogBuffer } from '#control/log-buffer';
import type { KeepAwakeMode } from '#settings';
import { preventSystemSleep, type SystemSleepGuard } from '@prism/fs-native';
import { debug, errorMessage } from '@prism/shared';
import type { HostActivity } from '@prism/sync';

const log = debug('host:keep-awake');

/** Default OS power-assertion label shown in Windows `powercfg /requests` and macOS `pmset -g`. */
const DEFAULT_KEEP_AWAKE_REASON = 'Prism Host';

/** Options for creating a `KeepAwakeController`. */
export interface KeepAwakeControllerOptions {
  /** Acquires an OS sleep-prevention guard; defaults to `preventSystemSleep` from `@prism/fs-native`. */
  acquireGuard?: (reason: string) => SystemSleepGuard;
  /** Initial activity snapshot (defaults to idle until the first update arrives). */
  initialActivity?: HostActivity;
  /** Optional structured log buffer for recording OS assertion warnings. */
  logBuffer?: HostLogBuffer;
  /** Sleep-prevention mode (`'off'`, `'active'`, or `'always'`). */
  mode: KeepAwakeMode;
  /** Called only when `isKeepingAwake` transitions between `false` and `true`. */
  onChange?: (isKeepingAwake: boolean) => void;
  /** Reason string attached to the OS sleep-prevention request. */
  reason?: string;
}

/**
 * Returns `true` when the host has active work that should keep the machine awake in `'active'`
 * mode: serving connected clients, building a catalog snapshot, running scheduler jobs, or
 * (while the library folder is online) walking folders, reading unread photo details, or packing
 * remaining thumbnails.
 */
export function isHostActivityBusy(activity: HostActivity): boolean {
  if (activity.connectedClients > 0 || activity.snapshotBuilding) {
    return true;
  }

  for (const counts of Object.values(activity.jobs)) {
    if (counts.running > 0 || (!activity.offline && counts.waiting > 0)) {
      return true;
    }
  }

  if (activity.offline) {
    return false;
  }

  if (activity.walk !== null) {
    return true;
  }

  const hasUnreadDetails =
    activity.details !== null && activity.details.read < activity.details.photos;
  if (hasUnreadDetails) {
    return true;
  }

  // Once every photo's details are read, any remaining gap between `packedThumbnails.built` and
  // `total` is permanently unreadable files or skipped videos, not active thumbnail packing.
  if (
    activity.details === null &&
    activity.packedThumbnails !== null &&
    activity.packedThumbnails.built < activity.packedThumbnails.total
  ) {
    return true;
  }

  return false;
}

/**
 * Acquires and releases a single OS idle-sleep prevention guard according to the host's
 * `keepAwake` policy (`'off'`, `'active'`, or `'always'`) and live activity snapshots.
 *
 * Uses zero polling timers: it only reconciles on mode changes, activity updates, and shutdown,
 * and logs a warning without crashing if the operating system refuses a sleep-prevention request.
 */
export class KeepAwakeController {
  readonly #acquireGuard: (reason: string) => SystemSleepGuard;
  readonly #logBuffer: HostLogBuffer | undefined;
  readonly #onChange: ((isKeepingAwake: boolean) => void) | undefined;
  readonly #reason: string;

  #mode: KeepAwakeMode;
  #isBusy: boolean;
  #guard: SystemSleepGuard | null = null;
  #acquisitionFailed = false;
  #closed = false;

  constructor(options: KeepAwakeControllerOptions) {
    this.#acquireGuard = options.acquireGuard ?? preventSystemSleep;
    this.#logBuffer = options.logBuffer;
    this.#onChange = options.onChange;
    this.#reason = options.reason ?? DEFAULT_KEEP_AWAKE_REASON;
    this.#mode = options.mode;
    this.#isBusy = options.initialActivity ? isHostActivityBusy(options.initialActivity) : false;

    this.#reconcile();
  }

  /** Whether an active OS sleep-prevention request is currently held. */
  get isKeepingAwake(): boolean {
    return this.#guard?.isActive === true;
  }

  /** Current sleep-prevention policy (`'off'`, `'active'`, or `'always'`). */
  get mode(): KeepAwakeMode {
    return this.#mode;
  }

  /** Updates the sleep-prevention policy immediately without restarting the host. */
  setMode(mode: KeepAwakeMode): void {
    if (this.#closed || mode === this.#mode) {
      return;
    }
    this.#mode = mode;
    this.#acquisitionFailed = false;
    this.#reconcile();
  }

  /** Feeds the latest `HostActivity` snapshot so `'active'` mode acquires or releases on time. */
  updateActivity(activity: HostActivity): void {
    if (this.#closed) {
      return;
    }
    this.#isBusy = isHostActivityBusy(activity);
    this.#reconcile();
  }

  /** Releases any active OS sleep guard and prevents any future acquisition. */
  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#releaseGuard();
  }

  #shouldHoldGuard(): boolean {
    if (this.#closed) {
      return false;
    }
    switch (this.#mode) {
      case 'off': {
        return false;
      }
      case 'always': {
        return true;
      }
      case 'active': {
        return this.#isBusy;
      }
      // No default
    }
  }

  #reconcile(): void {
    if (!this.#shouldHoldGuard()) {
      this.#acquisitionFailed = false;
      this.#releaseGuard();
      return;
    }

    if (this.#guard !== null || this.#acquisitionFailed) {
      return;
    }

    const wasKeepingAwake = this.isKeepingAwake;
    try {
      this.#guard = this.#acquireGuard(this.#reason);
    } catch (error) {
      this.#acquisitionFailed = true;
      const detail = errorMessage(error);
      log('failed to acquire OS sleep guard: %s', detail);
      this.#logBuffer?.warn('server', `Could not prevent idle system sleep: ${detail}`);
      return;
    }

    if (this.isKeepingAwake !== wasKeepingAwake) {
      this.#notifyChange(this.isKeepingAwake);
    }
  }

  #releaseGuard(): void {
    const activeGuard = this.#guard;
    if (activeGuard === null) {
      return;
    }
    const wasKeepingAwake = activeGuard.isActive;
    this.#guard = null;
    try {
      activeGuard.release();
    } catch (error) {
      const detail = errorMessage(error);
      log('failed to release OS sleep guard: %s', detail);
      this.#logBuffer?.warn('server', `Could not release idle sleep prevention: ${detail}`);
    }
    if (wasKeepingAwake) {
      this.#notifyChange(false);
    }
  }

  #notifyChange(isKeepingAwake: boolean): void {
    if (!this.#onChange) {
      return;
    }
    try {
      this.#onChange(isKeepingAwake);
    } catch (error) {
      log('keep-awake change listener threw: %s', errorMessage(error));
    }
  }
}
