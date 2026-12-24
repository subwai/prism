import { DockIcon, type DockIconApp } from '#dock-icon';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Stands in for Electron's `app`, and records what was asked of it in order. */
class FakeApp implements DockIconApp {
  readonly calls: string[] = [];
  #active = false;
  #hidden = false;
  #onResignActive: (() => void) | null = null;

  readonly dock = {
    hide: (): void => {
      this.calls.push('hide Dock icon');
    },
    show: (): Promise<void> => {
      this.calls.push('show Dock icon');
      return Promise.resolve();
    },
  };

  hide = (): void => {
    this.calls.push('hide app');
    this.#hidden = true;
  };

  show = (): void => {
    this.calls.push('show app');
    this.#hidden = false;
  };

  isActive = (): boolean => this.#active;
  isHidden = (): boolean => this.#hidden;

  on = (_event: 'did-resign-active', listener: () => void): void => {
    this.#onResignActive = listener;
  };

  becomeActive(): void {
    this.#active = true;
  }

  switchToAnotherApp(): void {
    this.#active = false;
    this.#onResignActive?.();
  }
}

describe('Dock icon', () => {
  let app: FakeApp;
  let dockIcon: DockIcon;

  beforeEach(() => {
    vi.useFakeTimers();
    app = new FakeApp();
    dockIcon = new DockIcon(app);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function openWindow(): void {
    dockIcon.showForWindow();
    app.becomeActive();
  }

  it('leaves the Dock only after macOS has switched to another app', () => {
    openWindow();
    vi.advanceTimersByTime(5000);

    dockIcon.hideAfterWindowClosed();
    expect(app.calls).toEqual(['show Dock icon', 'hide app']);

    app.switchToAnotherApp();
    expect(app.calls).toEqual(['show Dock icon', 'hide app', 'hide Dock icon']);
  });

  it('leaves the Dock at once when another app is already active', () => {
    openWindow();
    vi.advanceTimersByTime(5000);
    app.switchToAnotherApp();

    dockIcon.hideAfterWindowClosed();
    expect(app.calls).toEqual(['show Dock icon', 'hide Dock icon']);
  });

  it('stays in the Dock while the window is open behind another app', () => {
    openWindow();
    vi.advanceTimersByTime(5000);

    app.switchToAnotherApp();
    expect(app.calls).toEqual(['show Dock icon']);
  });

  it('waits until Electron accepts the request when the window closes right after opening', () => {
    openWindow();
    vi.advanceTimersByTime(200);
    dockIcon.hideAfterWindowClosed();
    app.switchToAnotherApp();

    vi.advanceTimersByTime(800);
    expect(app.calls).not.toContain('hide Dock icon');

    vi.advanceTimersByTime(200);
    expect(app.calls).toEqual(['show Dock icon', 'hide app', 'hide Dock icon']);
  });

  it('stays in the Dock, with the app shown again, when the window reopens during the wait', () => {
    openWindow();
    dockIcon.hideAfterWindowClosed();
    app.switchToAnotherApp();
    openWindow();
    app.switchToAnotherApp();

    vi.advanceTimersByTime(5000);
    expect(app.calls).toEqual(['show Dock icon', 'hide app', 'show app']);
  });
});
