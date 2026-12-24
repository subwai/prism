import type { HostAppState, UpdateState } from '@prism/host-ipc';
import { MINUTE_MS } from '@prism/shared';

/** How long Prism Host must have no connected clients before auto-restarting into a ready update. */
export const IDLE_AUTO_RESTART_DELAY_MS = MINUTE_MS;

/**
 * Returns whether `state` has no connected users or in-flight work (pairing or snapshot building)
 * that an automatic update restart would interrupt.
 */
export function isHostIdleForUpdateRestart(state: HostAppState, nowMs = Date.now()): boolean {
  switch (state.connection.kind) {
    case 'starting': {
      return false;
    }
    case 'stopped':
    case 'error': {
      return true;
    }
    case 'connected': {
      const { activity, pairingWindow } = state.connection.status;
      if (activity.connectedClients > 0 || activity.snapshotBuilding) {
        return false;
      }
      if (pairingWindow !== null && pairingWindow.expiresAtMs > nowMs) {
        return false;
      }
      return true;
    }
    // No default
  }
}

/** Options for `IdleAutoRestart`, injectable for unit tests. */
export interface IdleAutoRestartOptions {
  /**
   * Returns whether an unattended restart can install without blocking on an interactive prompt
   * (always true on macOS; on Windows, true only when already elevated so UAC doesn't kill the tray).
   */
  canAutoRestartUnattended: () => boolean | Promise<boolean>;
  /** Grace period with zero connected clients before triggering restart. */
  delayMs?: number;
  /** Initial supervisor state snapshot. */
  initialState: HostAppState;
  /** Wall-clock helper injected for unit tests. */
  now?: () => number;
  /** Called once the update is ready and the host has stayed idle for `delayMs`. */
  onTrigger: () => void;
}

/**
 * Automatically triggers a downloaded update restart once no users are connected for `delayMs`,
 * cancelling whenever a client connects, pairing or snapshot work starts, or the user clicks Later.
 */
export class IdleAutoRestart {
  readonly #canAutoRestartUnattended: () => boolean | Promise<boolean>;
  readonly #delayMs: number;
  readonly #now: () => number;
  readonly #onTrigger: () => void;

  #deferred = false;
  #disposed = false;
  #lastState: HostAppState;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #triggered = false;
  #updateReady = false;

  constructor(options: IdleAutoRestartOptions) {
    this.#canAutoRestartUnattended = options.canAutoRestartUnattended;
    this.#delayMs = options.delayMs ?? IDLE_AUTO_RESTART_DELAY_MS;
    this.#now = options.now ?? Date.now;
    this.#onTrigger = options.onTrigger;
    this.#lastState = options.initialState;
  }

  setUpdateState(state: UpdateState): void {
    this.#updateReady = state === 'ready';
    this.#evaluate();
  }

  setHostState(state: HostAppState): void {
    this.#lastState = state;
    this.#evaluate();
  }

  /** Suppresses automatic idle restart for the rest of this launch (e.g. user clicked Later). */
  defer(): void {
    this.#deferred = true;
    this.#cancelTimer();
  }

  dispose(): void {
    this.#disposed = true;
    this.#cancelTimer();
  }

  #isEligibleNow(): boolean {
    return (
      !this.#disposed &&
      !this.#triggered &&
      !this.#deferred &&
      this.#updateReady &&
      isHostIdleForUpdateRestart(this.#lastState, this.#now())
    );
  }

  #evaluate(): void {
    if (!this.#isEligibleNow()) {
      this.#cancelTimer();
      return;
    }
    if (this.#timer !== null) {
      return;
    }
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#attemptTrigger().catch(() => null);
    }, this.#delayMs);
  }

  async #attemptTrigger(): Promise<void> {
    if (!this.#isEligibleNow()) {
      return;
    }
    const allowed = await this.#canAutoRestartUnattended();
    if (!allowed || !this.#isEligibleNow()) {
      return;
    }
    this.#triggered = true;
    this.#onTrigger();
  }

  #cancelTimer(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}
