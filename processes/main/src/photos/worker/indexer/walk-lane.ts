import { depthOf } from '#photos/worker/library/entry-ids';

/**
 * The folders a walk takes in turn, shallowest first, each once. Folders added later, as the
 * walk finds them, go after those already in it. Some call this a work queue.
 */
export class WalkLane {
  readonly #ids: string[];
  #next = 0;
  #skipped = 0;

  constructor(ids: Iterable<string>) {
    this.#ids = [...ids].toSorted((left, right) => depthOf(left) - depthOf(right));
  }

  /** How many folders the lane holds, those taken or passed over included. */
  get size(): number {
    return this.#ids.length;
  }

  /** How many folders the lane passed over because they were no longer wanted. */
  get skipped(): number {
    return this.#skipped;
  }

  /** Adds `ids` after the folders already in the lane, shallowest first. */
  add(ids: string[]): void {
    this.#ids.push(...ids.toSorted((left, right) => depthOf(left) - depthOf(right)));
  }

  /**
   * The next folder `isWanted` still wants, or `null` once none is left. Those it no longer wants,
   * as another read got to them first, are passed over and counted.
   */
  takeNext(isWanted: (folderId: string) => boolean): string | null {
    while (this.#next < this.#ids.length) {
      const id = this.#ids[this.#next] as string;
      this.#next += 1;
      if (isWanted(id)) {
        return id;
      }
      this.#skipped += 1;
    }
    return null;
  }
}
