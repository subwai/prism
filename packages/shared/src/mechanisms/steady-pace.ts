/**
 * Spaces out turns so that at most `perSecond` of them start in any second: each turn waits until
 * `1000 / perSecond` milliseconds have passed since the one before it started. The first turn,
 * and any turn after a quiet spell, starts at once, so one call on its own never waits. Some call
 * this a "rate limiter" or "pacing".
 */
export class SteadyPace {
  /** When the next turn may start, in `Date.now()` milliseconds. */
  #nextTurnAt = 0;
  readonly #gapMs: number;

  constructor(perSecond: number) {
    if (!(perSecond > 0)) {
      throw new RangeError('A pace needs more than zero turns a second.');
    }
    this.#gapMs = 1000 / perSecond;
  }

  /** Resolves when it is this caller's turn. Callers waiting at once take turns in order. */
  async waitForTurn(): Promise<void> {
    const now = Date.now();
    const turnAt = Math.max(now, this.#nextTurnAt);
    this.#nextTurnAt = turnAt + this.#gapMs;
    if (turnAt > now) {
      await new Promise((resolve) => {
        setTimeout(resolve, turnAt - now);
      });
    }
  }
}
