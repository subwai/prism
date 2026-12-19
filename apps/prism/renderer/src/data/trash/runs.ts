import type { LibrarySession } from '#data/session/library-session';
import type {
  TrashAPI,
  TrashChoices,
  TrashDestination,
  TrashProgress,
  TrashRunSummary,
  TrashUndoResult,
} from '@prism/shared';

/** How long what a run did shows, with Undo, unless the pointer or focus rests on it. */
const SHOWN_FOR_MS = 20_000;

/** What a run did, as the window shows it, and what undoing it put back, once asked. */
export interface TrashRunShown {
  result: TrashRunSummary;
  /** How many entries the plan moved to the Trash, as the sheet counted them. */
  entries: number;
  undone: TrashUndoResult | null;
}

/** A run the sheet asked for. */
export interface TrashRunRequest {
  /** The view whose plan runs. */
  viewId: string;
  /** The view's version the plan was made at; a newer one means the folder changed. */
  version: number;
  choices: TrashChoices;
  destination: TrashDestination;
  /** How many entries the plan moves, as the sheet counted them. */
  entries: number;
}

export interface TrashRunsState {
  /** How far the run under way has got, once the worker says. */
  progress: TrashProgress | null;
  shown: TrashRunShown | null;
  /** The last run, which Undo or ⌘Z can still put back after it no longer shows. */
  undoable: TrashRunShown | null;
}

/**
 * Runs to the Trash of a folder's session: how far one under way has got, and for a few seconds
 * after, what it did, which Undo puts back; then what Undo put back, the same way. What shows
 * holds still while the pointer or focus rests on it, so Undo stays in reach, and the last run
 * can be undone after it goes, as ⌘Z does.
 */
export class TrashRuns {
  private state: TrashRunsState = { progress: null, shown: null, undoable: null };
  private readonly listeners = new Set<() => void>();
  private hiding: ReturnType<typeof setTimeout> | undefined;
  private held = false;

  constructor(private readonly api: TrashAPI) {}

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = () => this.state;

  private set(state: TrashRunsState) {
    this.state = state;
    for (const listener of this.listeners) {
      listener();
    }
  }

  /** Shows `shown` for a while, as long as nothing holds it. */
  private show(shown: TrashRunShown | null, undoable = this.state.undoable) {
    clearTimeout(this.hiding);
    this.set({ progress: null, shown, undoable });
    if (shown && !this.held) {
      this.hiding = setTimeout(() => this.dismiss(), SHOWN_FOR_MS);
    }
  }

  /**
   * Runs the plan the sheet asked for. What it did shows, unless it could not start, as when the
   * folder changed since. The sheet says why instead.
   */
  async run({ viewId, version, choices, destination, entries }: TrashRunRequest) {
    clearTimeout(this.hiding);
    this.set({ ...this.state, progress: null, shown: null });
    const stopListening = this.api.onTrashProgress((progress) =>
      this.set({ ...this.state, progress }),
    );
    const result = await this.api
      .trashView(viewId, version, choices, destination)
      .finally(stopListening);
    if (result.kind === 'failed') {
      this.set({ ...this.state, progress: null });
    } else {
      const ran = { entries, result, undone: null };
      this.show(ran, result.runId === null ? null : ran);
    }
    return result;
  }

  /**
   * Puts back what the last run moved, then shows what came back, whether it still shows or not.
   */
  async undo(runId: string) {
    const ran = this.state.undoable;
    const undone = await this.api.undoTrash(runId);
    if (ran?.result.runId === runId) {
      this.show({ ...ran, undone }, null);
    }
    return undone;
  }

  /** Keeps what shows from going while `held`, and lets it go a while after. */
  hold(held: boolean) {
    this.held = held;
    if (held) {
      clearTimeout(this.hiding);
    } else if (this.state.shown) {
      this.show(this.state.shown);
    }
  }

  dismiss() {
    clearTimeout(this.hiding);
    this.set({ ...this.state, shown: null });
  }
}

const runsOf = new WeakMap<LibrarySession, TrashRuns>();

/** The runs to the Trash of a folder's session, which end with it. */
export function trashRunsOf(library: LibrarySession): TrashRuns {
  let runs = runsOf.get(library);
  if (!runs) {
    runs = new TrashRuns(library.trash);
    runsOf.set(library, runs);
  }
  return runs;
}
