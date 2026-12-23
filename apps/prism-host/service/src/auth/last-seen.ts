import type { HostDatabase } from '#database/open';
import { touchPairedDeviceLastSeen } from '#repositories/paired-devices';

/** How often a device's last-seen time is written, as a device can send many requests a second. */
const WRITE_INTERVAL_MS = 60_000;

/** Keeps when each paired device was last seen, for the owner's device list. */
export class LastSeenTimes {
  readonly #db: HostDatabase;
  readonly #nowMs: () => number;
  readonly #writtenAtMs = new Map<string, number>();

  constructor(options: { db: HostDatabase; nowMs: () => number }) {
    this.#db = options.db;
    this.#nowMs = options.nowMs;
  }

  record(deviceId: string): void {
    const now = this.#nowMs();
    const lastWritten = this.#writtenAtMs.get(deviceId);
    if (lastWritten !== undefined && now - lastWritten < WRITE_INTERVAL_MS) {
      return;
    }
    this.#writtenAtMs.set(deviceId, now);
    touchPairedDeviceLastSeen(this.#db, deviceId, now);
  }
}
