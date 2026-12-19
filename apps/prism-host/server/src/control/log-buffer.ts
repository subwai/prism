import type { HostLogCategory, HostLogEntry, HostLogLevel } from '#control/types';

/** Default fixed cap on retained live log entries so memory stays bounded regardless of uptime. */
export const DEFAULT_LOG_BUFFER_CAPACITY = 500;

/** Options for creating a `HostLogBuffer`. */
export interface HostLogBufferOptions {
  /** Maximum number of recent entries retained in memory (default 500). */
  capacity?: number;
  /** Injectable wall clock for deterministic tests. */
  nowMs?: () => number;
}

/**
 * Fixed-capacity circular buffer of recent structured host log entries with live listener
 * subscriptions. Oldest entries are overwritten in O(1) once full so memory never grows with
 * library size or process uptime.
 */
export class HostLogBuffer {
  readonly #capacity: number;
  readonly #nowMs: () => number;
  readonly #slots: (HostLogEntry | undefined)[];
  readonly #listeners = new Set<(entry: HostLogEntry) => void>();

  #head = 0;
  #count = 0;
  #nextId = 1;

  constructor(options: HostLogBufferOptions = {}) {
    const capacity = options.capacity ?? DEFAULT_LOG_BUFFER_CAPACITY;
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`Log buffer capacity must be a positive integer (got ${capacity}).`);
    }
    this.#capacity = capacity;
    this.#nowMs = options.nowMs ?? Date.now;
    this.#slots = Array.from<HostLogEntry | undefined>({ length: capacity });
  }

  /** Maximum number of entries this ring buffer retains. */
  get capacity(): number {
    return this.#capacity;
  }

  /** Number of entries currently stored in the ring buffer. */
  get size(): number {
    return this.#count;
  }

  /** Appends one structured entry, evicting the oldest if at capacity, and notifies subscribers. */
  append(options: {
    category: HostLogCategory;
    level?: HostLogLevel;
    message: string;
  }): HostLogEntry {
    const id = this.#nextId;
    this.#nextId += 1;

    const entry: HostLogEntry = {
      category: options.category,
      id,
      level: options.level ?? 'info',
      message: options.message,
      timeMs: this.#nowMs(),
    };

    if (this.#count < this.#capacity) {
      const writeIndex = (this.#head + this.#count) % this.#capacity;
      this.#slots[writeIndex] = entry;
      this.#count += 1;
    } else {
      this.#slots[this.#head] = entry;
      this.#head = (this.#head + 1) % this.#capacity;
    }

    for (const listener of this.#listeners) {
      try {
        listener(entry);
      } catch {
        // A failing log subscriber must never disrupt host operations.
      }
    }

    return entry;
  }

  /** Appends an `'info'` log entry. */
  info(category: HostLogCategory, message: string): HostLogEntry {
    return this.append({ category, level: 'info', message });
  }

  /** Appends a `'warn'` log entry. */
  warn(category: HostLogCategory, message: string): HostLogEntry {
    return this.append({ category, level: 'warn', message });
  }

  /** Appends an `'error'` log entry. */
  error(category: HostLogCategory, message: string): HostLogEntry {
    return this.append({ category, level: 'error', message });
  }

  /** Returns all retained entries ordered oldest-to-newest. */
  entries(): HostLogEntry[] {
    const result: HostLogEntry[] = [];
    for (let offset = 0; offset < this.#count; offset += 1) {
      const slot = this.#slots[(this.#head + offset) % this.#capacity];
      if (slot) {
        result.push(slot);
      }
    }
    return result;
  }

  /** Subscribes to newly appended entries; returns an unsubscribe callback. */
  subscribe(listener: (entry: HostLogEntry) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}
