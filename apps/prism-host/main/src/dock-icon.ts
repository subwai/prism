/**
 * Electron ignores a request to hide the Dock icon within a second of showing it, because macOS
 * can otherwise leave a second icon behind. The extra 100 ms allows for its clock starting a
 * little after ours.
 */
const SHORTEST_TIME_IN_DOCK_MS = 1100;

/** The parts of Electron's `app` that the Dock icon needs, so a test can pass a fake. */
export interface DockIconApp {
  dock?: { hide: () => void; show: () => Promise<void> };
  hide: () => void;
  isActive: () => boolean;
  isHidden: () => boolean;
  on: (event: 'did-resign-active', listener: () => void) => unknown;
  show: () => void;
}

/**
 * Shows Prism Host in the macOS Dock only while its window is open.
 *
 * Taking the icon out of the Dock also takes away the app's menus. If Prism Host is still the
 * active app then, the menu bar is briefly left without menus and visibly jumps. So when the window
 * closes, macOS first switches back to the previous app, and only then does the icon go.
 */
export class DockIcon {
  readonly #app: DockIconApp;
  #isShown = false;
  #isWindowOpen = false;
  #shownAtMs = 0;

  constructor(app: DockIconApp) {
    this.#app = app;
    app.on('did-resign-active', this.#hideIfUnused);
  }

  /** Call just before the window opens. */
  showForWindow(): void {
    this.#isWindowOpen = true;
    if (!this.#isShown) {
      this.#isShown = true;
      this.#shownAtMs = Date.now();
      this.#app.dock?.show().catch(() => null);
    }
    // Closing the last window hid the app, and a hidden app's new windows stay hidden too.
    if (this.#app.isHidden()) {
      this.#app.show();
    }
  }

  /** Call once the window has closed. */
  hideAfterWindowClosed(): void {
    this.#isWindowOpen = false;
    if (this.#app.isActive()) {
      // Switches to the previous app. The icon goes once macOS reports that it has.
      this.#app.hide();
    } else {
      this.#hideIfUnused();
    }
  }

  readonly #hideIfUnused = (): void => {
    if (!this.#isShown || this.#isWindowOpen || this.#app.isActive()) {
      return;
    }
    const waitMs = this.#shownAtMs + SHORTEST_TIME_IN_DOCK_MS - Date.now();
    if (waitMs > 0) {
      setTimeout(this.#hideIfUnused, waitMs);
      return;
    }
    this.#isShown = false;
    this.#app.dock?.hide();
  };
}
