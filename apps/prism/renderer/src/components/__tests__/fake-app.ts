import { fakeFrameTV } from '#components/__tests__/fake-frame-tv';
import { fakeFullScreen } from '#components/__tests__/fake-full-screen';
import { fakeHandOver } from '#components/__tests__/fake-hand-over';
import { fakeHidden } from '#components/__tests__/fake-hidden';
import { fakeHosts } from '#components/__tests__/fake-hosts';
import { fakeOutbox } from '#components/__tests__/fake-outbox';
import { fakePinnedOriginals } from '#components/__tests__/fake-pinned-originals';
import { fakeUpdates } from '#components/__tests__/fake-updates';
import { readKeybindings } from '@prism/keybindings';
import defaultKeybindings from '@prism/keybindings/default-keybindings.jsonc?raw';
import type { AppAPI, KeybindingsState } from '@prism/shared';

/** Unsubscribes from what the fake app never sends. */
function unsubscribe() {
  // Nothing to stop.
}

const defaults = readKeybindings(defaultKeybindings).rules;
let keybindings: KeybindingsState = { defaults, error: null, user: [] };
// Shared across fake apps because the keymap follows the first app it loads with.
const keybindingListeners = new Set<(state: KeybindingsState) => void>();

/** Tells the window `keybindings.json` changed, as the main process does when it is saved. */
export function saveKeybindings(user: unknown, error: string | null = null) {
  keybindings = { defaults, error, user: error === null ? user : keybindings.user };
  for (const listener of keybindingListeners) {
    listener(keybindings);
  }
}

/**
 * What the preload script gives the window on `platform`, with the photos answered by `photos`,
 * moving to the Trash by `trash`, and the outbox and pinned folders of a library on a host by
 * `outbox` and `pinnedOriginals`.
 */
export function fakeApp({
  photos,
  trash,
  platform = 'darwin',
  frameTV = fakeFrameTV(),
  handOver = fakeHandOver(),
  hidden = fakeHidden(),
  hosts = fakeHosts(),
  outbox = fakeOutbox(),
  pinnedOriginals = fakePinnedOriginals(),
}: Pick<AppAPI, 'photos' | 'trash'> &
  Partial<
    Pick<
      AppAPI,
      'frameTV' | 'handOver' | 'hidden' | 'hosts' | 'outbox' | 'pinnedOriginals' | 'platform'
    >
  >): AppAPI {
  return {
    appearance: {
      getAccentColor: () => Promise.resolve(null),
      onAccentColorChange: () => unsubscribe,
    },
    debug: '',
    development: true,
    frameTV,
    fullScreen: fakeFullScreen(),
    handOver,
    hidden,
    hosts,
    keybindings: {
      get: () => Promise.resolve(keybindings),
      onChange: (listener) => {
        keybindingListeners.add(listener);
        return () => keybindingListeners.delete(listener);
      },
      open: () => Promise.resolve(),
    },
    menu: { popUp: () => Promise.resolve() },
    onCommand: () => unsubscribe,
    outbox,
    photos,
    pinnedOriginals,
    platform,
    trash,
    updates: fakeUpdates(),
  };
}
