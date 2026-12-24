import type { LibraryPhotos } from '#frame-tv/library-photos';
import {
  type AllowedTV,
  NO_SLIDESHOW,
  type SavedSlideshow,
  type Show,
} from '#frame-tv/saved-slideshow';
import { type ArtMode, FrameTVError } from '@prism/frame-tv';
import {
  errorMessage,
  type FrameTVPlace,
  type FrameTVStatus,
  MINUTE_MS,
  type PhotoEntry,
  RepeatingRun,
} from '@prism/shared';

/** How soon to try again after a photo couldn't be shown, such as while the TV is watched. */
const RETRY_MS = 5 * MINUTE_MS;
/**
 * How often to look whether the next photo is due. One timer for the whole wait would stand still
 * while the computer sleeps, and a photo a day would never come on a laptop.
 */
const CHECK_MS = MINUTE_MS / 2;
/** How many photos back it avoids showing again. */
const MAX_RECENT = 200;

const LIBRARY_CLOSED = 'Open this library in Prism to go on with the slideshow.';
const TV_IN_USE = 'The TV isn’t in art mode. Photos go on changing once it is.';
const NO_PHOTOS = 'There are no photos to show here.';

/** What the slideshow needs of a connection to the TV. */
export type TVConnection = Pick<
  ArtMode,
  'addPicture' | 'close' | 'deletePictures' | 'isShowing' | 'showPicture'
>;

export interface SlideshowDeps {
  /** Has the TV ask its owner to allow Prism, and returns the token it gives. */
  askPermission: (address: string) => Promise<string>;
  /** Connects to a TV that is on. */
  connect: (tv: AllowedTV) => Promise<TVConnection>;
  onStatusChange: (status: FrameTVStatus) => void;
  /** The library's photos, or `null` while it isn't open. */
  photosOf: (libraryKey: string) => LibraryPhotos | null;
  save: (saved: SavedSlideshow) => Promise<void>;
}

/** How trying to show the next photo went. */
type Turn = { kind: 'shown'; photo: PhotoEntry } | { kind: 'not-shown'; problem: string };

/**
 * Shows a library's photos on a Frame TV, one at a time. Each stays for the interval chosen, and
 * then the next is sent and the one before deleted, so the TV never fills up. It never interrupts
 * someone watching the TV.
 */
export class FrameTVSlideshow {
  #saved: SavedSlideshow = NO_SLIDESHOW;
  #shownPhoto: string | null = null;
  #problem: string | null = null;
  #recentIds = new Set<string>();
  #nextAtMs = 0;
  #checking: ReturnType<typeof setInterval> | undefined;
  readonly #turns = new RepeatingRun(
    (signal) => this.#takeTurn(signal),
    (error) => process.emitWarning(`The TV slideshow failed: ${errorMessage(error)}`),
  );

  constructor(private readonly deps: SlideshowDeps) {}

  /** Goes on with the slideshow Prism quit with, giving the library a while to open first. */
  resume(saved: SavedSlideshow): void {
    this.#saved = saved;
    if (saved.show) {
      this.#nextAtMs = Date.now() + RETRY_MS;
      this.#startChecking();
    }
    this.#tellStatus();
  }

  /**
   * Starts showing photos, the first at once. Rejects if the TV can't be reached or its owner
   * doesn't allow Prism, and then what was shown before goes on.
   */
  async start(place: FrameTVPlace, show: Show): Promise<void> {
    const token = await this.#tokenFor(place);
    const { tv, uploadedIds } = this.#saved;
    this.#shownPhoto = null;
    this.#problem = null;
    this.#recentIds.clear();
    await this.#save({
      show,
      tv: { ...place, token },
      // TVs number their pictures alike, so deleting by another TV's IDs would delete its owner's
      // own. Only the same TV takes the same token; another may have its address by now.
      uploadedIds: tv?.address === place.address && tv.token === token ? uploadedIds : [],
    });
    this.#startChecking();
    this.#turns.interrupt();
    this.#turns.ask();
  }

  /** Stops changing the photo. The last one stays on the TV. */
  async stop(): Promise<void> {
    clearInterval(this.#checking);
    this.#checking = undefined;
    const saved = this.#save({ ...this.#saved, show: null });
    this.#turns.interrupt();
    await saved;
  }

  get status(): FrameTVStatus {
    const { show, tv } = this.#saved;
    const place = tv && { address: tv.address, name: tv.name };
    if (!show || !place) {
      return { kind: 'off', lastTV: place };
    }
    return {
      folderName: show.folderName,
      intervalMinutes: show.intervalMinutes,
      kind: 'on',
      problem: this.#problem,
      shownPhoto: this.#shownPhoto,
      tv: place,
    };
  }

  /** The turn under way, until none is; for tests. */
  get underWay(): Promise<void> | undefined {
    return this.#turns.underWay;
  }

  /** A token the TV takes: the one it gave before, or a new one if it has none or forgot it. */
  async #tokenFor(place: FrameTVPlace): Promise<string> {
    const { tv } = this.#saved;
    if (tv?.address === place.address) {
      try {
        const connection = await this.deps.connect(tv);
        connection.close();
        return tv.token;
      } catch (error) {
        if (!(error instanceof FrameTVError && error.kind === 'not-allowed')) {
          throw error;
        }
      }
    }
    return this.deps.askPermission(place.address);
  }

  #startChecking(): void {
    clearInterval(this.#checking);
    this.#checking = setInterval(() => {
      if (Date.now() >= this.#nextAtMs) {
        this.#turns.ask();
      }
    }, CHECK_MS);
  }

  async #takeTurn(signal: AbortSignal): Promise<void> {
    const { show, tv } = this.#saved;
    if (!show || !tv) {
      return;
    }
    const turn = await this.#showNextPhoto(tv, show, signal).catch((error: unknown): Turn => ({
      kind: 'not-shown',
      problem: errorMessage(error),
    }));
    // Stopped, or started again with other photos, which take a turn of their own.
    signal.throwIfAborted();
    switch (turn.kind) {
      case 'shown': {
        this.#shownPhoto = turn.photo.name;
        this.#problem = null;
        this.#rememberRecent(turn.photo.id);
        this.#nextAtMs = Date.now() + show.intervalMinutes * MINUTE_MS;
        break;
      }
      case 'not-shown': {
        this.#problem = turn.problem;
        this.#nextAtMs = Date.now() + RETRY_MS;
        break;
      }
      // No default
    }
    this.#tellStatus();
  }

  async #showNextPhoto(tv: AllowedTV, show: Show, signal: AbortSignal): Promise<Turn> {
    const photos = this.deps.photosOf(show.libraryKey);
    if (!photos) {
      return { kind: 'not-shown', problem: LIBRARY_CLOSED };
    }
    const connection = await this.deps.connect(tv);
    try {
      // Asked before anything is read, so a TV being watched costs the drive nothing.
      if (!(await connection.isShowing())) {
        return { kind: 'not-shown', problem: TV_IN_USE };
      }
      const photo = await photos.pick(show.spec, this.#recentIds);
      if (!photo) {
        return { kind: 'not-shown', problem: NO_PHOTOS };
      }
      const picture = await photos.readPicture(photo.id);
      signal.throwIfAborted();
      await this.#replacePicture(connection, picture, tv);
      return { kind: 'shown', photo };
    } finally {
      connection.close();
    }
  }

  /** Shows `picture` on the TV, and then deletes those Prism showed before. */
  async #replacePicture(
    connection: TVConnection,
    picture: Uint8Array,
    tv: AllowedTV,
  ): Promise<void> {
    const before = this.#saved.uploadedIds;
    const added = await connection.addPicture(picture);
    // Saved at once, so a picture is deleted later even if Prism quits now.
    await this.#saveUploaded(tv, [...before, added]);
    await connection.showPicture(added);
    if (before.length > 0) {
      await connection.deletePictures(before);
      await this.#saveUploaded(tv, [added]);
    }
  }

  /** Notes which pictures are on `tv`, unless another TV was chosen while they were sent. */
  async #saveUploaded(tv: AllowedTV, uploadedIds: string[]): Promise<void> {
    if (this.#saved.tv?.token === tv.token) {
      await this.#save({ ...this.#saved, uploadedIds });
    }
  }

  #rememberRecent(photoId: string): void {
    this.#recentIds.add(photoId);
    if (this.#recentIds.size > MAX_RECENT) {
      this.#recentIds = new Set([...this.#recentIds].slice(1));
    }
  }

  async #save(saved: SavedSlideshow): Promise<void> {
    this.#saved = saved;
    this.#tellStatus();
    await this.deps.save(saved);
  }

  #tellStatus(): void {
    this.deps.onStatusChange(this.status);
  }
}
