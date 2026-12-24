import { Listeners } from '#mechanisms/listeners';

/**
 * Holds the latest of a value that something else changes, such as one the main process keeps,
 * and follows it only while someone listens: the first listener starts it, and the last to leave
 * stops it. Others call this a ref-counted external store. A component reads it with React's
 * `useSyncExternalStore`, as `subscribe` and `current` have the shapes that takes.
 */
export class FollowedValue<Value> {
  /** What it holds before anyone has listened. */
  readonly initial: Value;
  readonly #follow: (value: FollowedValue<Value>) => () => void;
  readonly #listeners = new Listeners();
  #current: Value;
  /** Counts what was shown, so an answer asked for earlier doesn't replace something newer. */
  #timesShown = 0;
  #stopFollowing: (() => void) | undefined;

  /**
   * `follow` starts following, by calling `show` with each new value, and returns what stops it.
   * It runs again whenever someone listens after no one did. What was held until then is still
   * there, so `follow` shows `initial` first where an old value would mislead.
   */
  constructor(initial: Value, follow: (value: FollowedValue<Value>) => () => void) {
    this.initial = initial;
    this.#current = initial;
    this.#follow = follow;
  }

  /** The latest value. */
  get current(): Value {
    return this.#current;
  }

  /** Makes `next` the latest value and tells the listeners. */
  readonly show = (next: Value): void => {
    this.#timesShown += 1;
    this.#current = next;
    this.#listeners.tell();
  };

  /**
   * Shows what `asked` answers, unless something newer was shown or everyone left meanwhile. For
   * asking what the value is now, beside listening for its changes. A failed answer shows nothing.
   */
  showUnlessNewer(asked: Promise<Value>): void {
    const timesShown = this.#timesShown;
    asked
      .then((answer) => {
        if (this.#stopFollowing && this.#timesShown === timesShown) {
          this.show(answer);
        }
      })
      .catch(() => null);
  }

  /** Calls `listener` whenever the value changes, until the function it returns is called. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#stopFollowing ??= this.#follow(this);
    const remove = this.#listeners.add(listener);
    return () => {
      remove();
      if (this.#listeners.size === 0) {
        this.#stopFollowing?.();
        this.#stopFollowing = undefined;
      }
    };
  };
}
