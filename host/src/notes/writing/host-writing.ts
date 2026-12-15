import type { HostDatabase } from '#database/open';
import {
  deleteWritingPause,
  findWritingPause,
  insertWritingPause,
} from '#repositories/writing-pause';
import { debug, Listeners } from '@prism/shared';
import type { WritingState } from '@prism/sync';

const log = debug('host:writing');

/**
 * Whether a primary host writes into its library. It stops on its own when it sees a photo
 * rewritten whole in place (see `whole-rewrite.ts`), until an owner turns it back on once the
 * Macs that edit over the share run a current build. The pause is kept in `host.db`, so a restart
 * doesn't end it. While paused, notes are still kept, and wait.
 */
export class HostWriting {
  readonly #db: HostDatabase;
  readonly #listeners = new Listeners<WritingState>();

  constructor(db: HostDatabase) {
    this.#db = db;
  }

  /** Whether the host writes now, or since when, and why, it doesn't. */
  get state(): WritingState {
    const pause = findWritingPause(this.#db);
    return pause
      ? { kind: 'paused', path: pause.path, sinceMs: pause.sinceMs }
      : { kind: 'writing' };
  }

  get isPaused(): boolean {
    return this.state.kind === 'paused';
  }

  /** Stops writing, having seen the photo at `path` rewritten whole. */
  pause(pause: { path: string; nowMs: number }): void {
    if (this.isPaused) {
      return;
    }
    log('saw %s rewritten whole in place; writing paused', pause.path);
    insertWritingPause(this.#db, { path: pause.path, sinceMs: pause.nowMs });
    this.#listeners.tell(this.state);
  }

  /** Turns writing back on, as an owner asks. */
  resume(): void {
    deleteWritingPause(this.#db);
    this.#listeners.tell(this.state);
  }

  /** Hears each change of the state; returns a function that stops listening. */
  onChange(listener: (state: WritingState) => void): () => void {
    return this.#listeners.add(listener);
  }
}
