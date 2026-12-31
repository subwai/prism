/**
 * Keyboard shortcuts as VS Code writes them: rules binding a key to a command, optionally only
 * `when` a condition holds. The defaults come first and a user's `keybindings.json` after; for
 * any key press, the last rule that matches wins.
 */

import { type Chord, parseKey, sameChord } from '#keys';
import { type Condition, type Context, parseWhen } from '#when';

/** Every command a key can run, with what it does, for the settings file's notes. */
export const COMMANDS = {
  actualSize: 'Switch the photo between fit and actual size',
  back: 'Go back',
  contextMenu: 'Open the right-click menu of the selected photo, video or folder',
  find: 'Search the current folder',
  forward: 'Go forward',
  fullScreen: 'Show the photo, video or reader full screen, or leave full screen',
  hardReload: 'Reload the window, ignoring its cache',
  info: 'Show or hide the Info panel, with everything the photo or video file holds',
  keep: 'Keep the selected rows of the plan to move to the Trash',
  mute: 'Mute or unmute the video',
  next: 'Show the next photo or video',
  only: 'Keep the selected folders of the plan to move to the Trash, moving only their matches',
  openFolder: 'Open another folder',
  pauseBackgroundWork: 'Pause background work, or resume it',
  playPause: 'Play or pause the video',
  preview: 'Open or close the preview of the selected item',
  previewCover: "Open or close a preview of the selected folder's cover photo or video",
  previous: 'Show the previous photo or video',
  rate1: 'Rate the selected photo, video or folder 1 star, or take away its 1-star rating',
  rate2: 'Rate the selected photo, video or folder 2 stars, or take away its 2-star rating',
  rate3: 'Rate the selected photo, video or folder 3 stars, or take away its 3-star rating',
  rate4: 'Rate the selected photo, video or folder 4 stars, or take away its 4-star rating',
  rate5: 'Rate the selected photo, video or folder 5 stars, or take away its 5-star rating',
  refresh: 'Read the current folder again',
  rename: 'Rename the selected photo, video or folder',
  rescue:
    'Rescue the selected rows of the plan to move to the Trash, moving them out of their folder',
  seekBackward: 'Skip the video back 5 seconds',
  seekForward: 'Skip the video forward 5 seconds',
  selectAll: 'Select every row the plan to move to the Trash shows',
  showOnTV: 'Show the photos of the current view on a Samsung Frame TV',
  slideshow: 'Start or stop the slideshow',
  toggleBeforeAfter: 'Switch the photo between its Lightroom edits and the unedited original',
  toggleDepth:
    "Switch between the current folder's own photos and videos, and every one inside it, however deep",
  toggleFolderHidden: 'Hide or unhide the selected or current folder',
  toggleHiddenFolders: 'Unlock or lock hidden folders',
  togglePageFit: 'Switch how reader pages fit the window: screen, width or height',
  toggleView: 'Switch to the next view: the grid, the filmstrip or the reader',
  trash: 'Trash the selected rows of the plan to move to the Trash',
  undo: 'Put back what the last move to the Trash moved',
  unrate: 'Take away the rating of the selected photo, video or folder',
  up: 'Go to the enclosing folder',
} as const;

export type Command = keyof typeof COMMANDS;

/** What `when` can test. Focus contexts hold while focus is inside that part of the window. */
export const CONTEXTS = {
  fullScreen: 'Something is shown full screen',
  listFocus: 'Focus is in the grid or filmstrip',
  planFocus: 'Focus is in the plan to move matches to the Trash',
  previewFocus: 'Focus is in a preview sheet',
  readerShown: 'The reader is showing',
  textInputFocus: 'Focus is in a text field',
  treeFocus: 'Focus is in the folder sidebar',
  videoShown: 'The viewer shows a video',
  viewerFocus: 'Focus is in the photo viewer or the reader',
  viewerShown: 'A photo viewer is showing',
  watching: 'The video shown has been played, paused, clicked, seeked or scrubbed',
} as const;

/** A rule as written in `keybindings.json`. A command starting with `-` removes rules. */
export interface Keybinding {
  key: string;
  command: string;
  when?: string;
}

interface Rule {
  binding: Keybinding & { command: Command };
  chord: Chord;
  when: Condition;
}

export interface Keymap {
  rules: Rule[];
  /** Rules that could not be used, described for the person who wrote them. */
  errors: string[];
}

function isCommand(name: string): name is Command {
  return Object.hasOwn(COMMANDS, name);
}

/**
 * The rule at `index` in a list, checked, or a description of what is wrong with it. The
 * description counts rules from 1, as a person reading the file would.
 */
function checkRule(binding: unknown, index: number): Keybinding | string {
  const where = `Rule ${index + 1}`;
  if (typeof binding !== 'object' || binding === null) {
    return `${where} is not an object`;
  }
  const { key, command, when } = binding as Record<string, unknown>;
  if (typeof command !== 'string' || !isCommand(command.replace(/^-/u, ''))) {
    return `${where}: unknown command ${JSON.stringify(command)}`;
  }
  // Only a removal may leave out the key, to remove every rule for its command.
  const keyless = key === undefined && command.startsWith('-');
  if (!keyless && (typeof key !== 'string' || !parseKey(key))) {
    return `${where}: ${JSON.stringify(key)} is not a key`;
  }
  if (when !== undefined) {
    if (typeof when !== 'string') {
      return `${where}: "when" must be text`;
    }
    try {
      parseWhen(when);
    } catch (error) {
      return `${where}: "when" ${(error as Error).message}`;
    }
  }
  return {
    command,
    key: typeof key === 'string' ? key : '',
    ...(when === undefined ? {} : { when }),
  };
}

/** The usable rules in `list`, and a description of each one that is not. */
function checkRules(list: unknown[]) {
  const bindings: Keybinding[] = [];
  const errors: string[] = [];
  for (const [index, entry] of list.entries()) {
    const binding = checkRule(entry, index);
    if (typeof binding === 'string') {
      errors.push(binding);
    } else {
      bindings.push(binding);
    }
  }
  return { bindings, errors };
}

/** The rules of the user's `keybindings.json`. */
function userRules(list: unknown) {
  if (!Array.isArray(list)) {
    return { bindings: [], errors: ['The file must hold a list of rules, in [ and ]'] };
  }
  return checkRules(list);
}

/**
 * The rules of `default-keybindings.jsonc`, on `platform`. They are written for macOS, so
 * elsewhere `cmd` becomes `ctrl`. Their errors say "Default rule", as the user didn't write them.
 */
function defaultRules(list: unknown, platform: string) {
  if (!Array.isArray(list)) {
    return { bindings: [], errors: ['The defaults must hold a list of rules, in [ and ]'] };
  }
  const { bindings, errors } = checkRules(list);
  if (platform !== 'darwin') {
    // `checkRule` made each binding afresh, so changing it in place touches no one else's.
    for (const binding of bindings) {
      binding.key = binding.key.replace(/\bcmd\+/u, 'ctrl+');
    }
  }
  return {
    bindings,
    errors: errors.map((error) => `Default ${error.charAt(0).toLowerCase()}${error.slice(1)}`),
  };
}

/**
 * `rules` without those `removal` takes away: its command's rules, narrowed to its key and its
 * condition if it gives them. `removal`'s command starts with `-`.
 */
function removeRules(rules: Rule[], removal: Keybinding): Rule[] {
  const command = removal.command.slice(1);
  const chord = removal.key ? parseKey(removal.key) : null;
  return rules.filter(
    (rule) =>
      rule.binding.command !== command ||
      (chord !== null && !sameChord(rule.chord, chord)) ||
      (removal.when !== undefined && rule.binding.when !== removal.when),
  );
}

/**
 * `defaults`, the parsed `default-keybindings.jsonc`, followed by `user`, the parsed
 * `keybindings.json`, on `platform`. Rules that cannot be used are left out and described in
 * `errors`; the rest still apply.
 */
export function createKeymap(platform: string, defaults: unknown, user: unknown = []): Keymap {
  const fromDefaults = defaultRules(defaults, platform);
  const fromUser = userRules(user);
  let rules: Rule[] = [];
  for (const binding of [...fromDefaults.bindings, ...fromUser.bindings]) {
    if (binding.command.startsWith('-')) {
      rules = removeRules(rules, binding);
    } else {
      rules.push(compile(binding));
    }
  }
  return { errors: [...fromDefaults.errors, ...fromUser.errors], rules };
}

function compile(binding: Keybinding): Rule {
  const chord = parseKey(binding.key);
  if (!chord || !isCommand(binding.command)) {
    throw new Error(`Not a usable rule: ${JSON.stringify(binding)}`);
  }
  const when = binding.when ? parseWhen(binding.when) : () => true;
  return { binding: { ...binding, command: binding.command }, chord, when };
}

/** The command `chord` runs in `context`: the last rule for it that holds. */
export function resolveKey(keymap: Keymap, chord: Chord, context: Context): Command | null {
  for (let index = keymap.rules.length - 1; index >= 0; index -= 1) {
    const rule = keymap.rules[index];
    if (rule && sameChord(rule.chord, chord) && rule.when(context)) {
      return rule.binding.command;
    }
  }
  return null;
}

/** The key shown for `command` in menus and tooltips: its last rule's. */
export function keyFor(keymap: Keymap, command: Command): Chord | null {
  return keymap.rules.findLast((rule) => rule.binding.command === command)?.chord ?? null;
}
