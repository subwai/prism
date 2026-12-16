/**
 * Background work that runs again whenever it is asked, one run at a time: asking while a run is
 * under way runs it once more after that. Each run gets a signal, which aborts when the run is
 * interrupted, paused or closed. While paused, nothing runs, and a run that was interrupted by the
 * pause runs again once it ends.
 */
export class RepeatingRun {
  readonly #work: (signal: AbortSignal) => Promise<void>;
  readonly #onError: (error: unknown) => void;
  #running: Promise<void> | undefined;
  #controller: AbortController | null = null;
  #isAsked = false;
  #isPaused = false;
  #isClosed = false;

  /** `onError` hears of a run that failed, other than by being aborted. */
  constructor(work: (signal: AbortSignal) => Promise<void>, onError: (error: unknown) => void) {
    this.#work = work;
    this.#onError = onError;
  }

  /** Runs the work soon, or once more after the run under way. */
  ask(): void {
    if (this.#isClosed) {
      return;
    }
    this.#isAsked = true;
    this.#start();
  }

  /** Aborts the run under way, which runs again from the start. */
  interrupt(): void {
    if (this.#controller) {
      this.#isAsked = true;
      this.#controller.abort();
    }
  }

  /** Stops the run under way while paused, and runs it again once not, if it was asked. */
  setPaused(paused: boolean): void {
    this.#isPaused = paused;
    if (paused) {
      this.interrupt();
    } else if (this.#isAsked) {
      this.#start();
    }
  }

  /** Aborts the run under way, and runs no more. */
  close(): void {
    this.#isClosed = true;
    this.#controller?.abort();
  }

  /** The runs under way, until none is asked; for tests. */
  get underWay(): Promise<void> | undefined {
    return this.#running;
  }

  #canRun(): boolean {
    return this.#isAsked && !this.#isPaused && !this.#isClosed;
  }

  #start(): void {
    if (!this.#canRun()) {
      return;
    }
    this.#running ??= this.#runWhileAsked().finally(() => {
      this.#running = undefined;
      // Asked between the last run and now, while this still counted as under way.
      this.#start();
    });
  }

  async #runWhileAsked(): Promise<void> {
    while (this.#canRun()) {
      this.#isAsked = false;
      const controller = new AbortController();
      this.#controller = controller;
      try {
        await this.#work(controller.signal);
      } catch (error) {
        if (!controller.signal.aborted) {
          this.#onError(error);
        }
      } finally {
        this.#controller = null;
      }
    }
  }
}
