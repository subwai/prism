import { hasLibraryCopyNote } from '#disk/library-copy-note';
import type { Share } from '#disk/share/share';
import { JoinableRun, Listeners } from '@prism/shared';

/**
 * Whether Prism Host keeps the library's folder only as a copy, by the note it leaves there. It
 * looks after each of the share's own checks, every few seconds, so a window that is already open
 * hears when another host becomes the primary. Nothing waits for the answer, and while the folder
 * can't be reached the last one stands.
 */
export class LibraryCopyCheck {
  #isCopy = false;
  readonly #listeners = new Listeners<boolean>();

  constructor(root: string, share: Share) {
    const look = new JoinableRun(async () => {
      const isCopy = await hasLibraryCopyNote(root);
      if (isCopy !== this.#isCopy) {
        this.#isCopy = isCopy;
        this.#listeners.tell(isCopy);
      }
    });
    share.onFolderChecked(() => {
      if (share.state === 'online') {
        look.run().catch(() => null);
      }
    });
  }

  get isCopy(): boolean {
    return this.#isCopy;
  }

  /** Calls `listener` with each new answer. */
  onChange(listener: (isCopy: boolean) => void): () => void {
    return this.#listeners.add(listener);
  }
}
