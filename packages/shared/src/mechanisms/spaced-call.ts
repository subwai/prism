/**
 * Calls `run` as soon as it is asked for, and then at most once every `intervalMs`: whatever is
 * asked for in between makes one call at the end of the interval. A burst of changes is shown at
 * once and then kept up with, without a message for each. Some call this a "throttle", with a
 * leading and a trailing edge. `DelayedCall` is the one that waits before the first call too.
 */
export class SpacedCall {
  /** Runs from each call until the next one may happen. */
  #timer: ReturnType<typeof setTimeout> | undefined;
  #isAsked = false;

  constructor(
    private readonly run: () => void,
    private readonly intervalMs: number,
  ) {}

  /** Asks for the call. Asks made before the next one may happen join it. */
  request(): void {
    if (this.#timer === undefined) {
      this.callNow();
    } else {
      this.#isAsked = true;
    }
  }

  /** Makes the call without waiting, along with any asked for. The next one is spaced from it. */
  callNow(): void {
    this.cancel();
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#isAsked) {
        this.callNow();
      }
    }, this.intervalMs);
    this.run();
  }

  /** Drops the call asked for, if it has not happened yet. The next one happens at once. */
  cancel(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#isAsked = false;
  }
}
